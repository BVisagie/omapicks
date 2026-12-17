#!/usr/bin/env node
// Prepare re-checks for qualified reviews whose repository changed or migrated after review.
// Fetches cited text and GitHub's file comparison only. Never clones, imports,
// builds, installs or executes plugin code, and never decides a qualification:
// a person (or agent) reads the proposal and accepts or rejects each plugin.
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeCompatibility, normalizeInstallation } from "../build/compatibility.mjs";
import { canonicalManifestPath, compareManifestObjects, evaluateSourceObservation, evidenceHash, isPlainUncitedSafeAsset, isSensitivePath, pinnedSource, repositoryKey, reviewSources } from "../build/evidence.mjs";
import { methodologyFor } from "../build/methodology.mjs";
import { eligibilityReason } from "../build/rank.mjs";
import { displayedPicksForSnapshot, graceHistoryKey, publicationWeeksSince, taskMetadataHash } from "../build/task-fit.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHA = /^[a-f0-9]{40}$/;
const usage = "Usage: node scripts/recheck-reviews.mjs --input inputs.json [--queue review-queue.json] [--limit 30] [--recover] [--output DIR]\n" +
  "       node scripts/recheck-reviews.mjs --apply proposal.json --accept <pluginId>[,<pluginId>...] [--reviewed-at YYYY-MM-DD] [--allow-transfer]";

export function parseArgs(argv) {
  const options = { limit: 30, output: path.join(root, "tmp", "review-recheck"), accept: [], recover: false, allowTransfer: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--recover") { options.recover = true; continue; }
    if (flag === "--allow-transfer") { options.allowTransfer = true; continue; }
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error(usage);
    if (flag === "--input") options.input = path.resolve(value);
    else if (flag === "--queue") options.queue = path.resolve(value);
    else if (flag === "--limit") options.limit = Number(value);
    else if (flag === "--output") options.output = path.resolve(value);
    else if (flag === "--apply") options.apply = path.resolve(value);
    else if (flag === "--accept") options.accept = value.split(",").map((s) => s.trim()).filter(Boolean);
    else if (flag === "--reviewed-at") options.reviewedAt = value;
    else throw new Error(usage);
    i++;
  }
  if (!Number.isInteger(options.limit) || options.limit < 1) throw new Error("--limit must be a positive integer");
  if (!options.input === !options.apply) throw new Error(usage);
  if (options.apply && !options.accept.length) throw new Error("--apply needs --accept with the plugin IDs you re-checked");
  return options;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const repoParts = (repository) => new URL(repository).pathname.replace(/\.git$/, "").split("/").filter(Boolean).slice(0, 2);
const blobUrl = (repository, revision, file) => `https://github.com/${repoParts(repository).join("/")}/blob/${revision}/${file.split("/").map(encodeURIComponent).join("/")}`;

// Passages use the same "<path> lines a-b:\n<text>" format that
// scripts/capture-review-evidence.mjs verifies.
export function splitPassages(evidence) {
  return evidence.split(/\n\n(?=[^\n]+ lines \d+-\d+:\n)/).map((passage) => {
    const match = /^([^\n]+) lines (\d+)-(\d+):\n([\s\S]+)$/.exec(passage);
    if (!match) throw new Error("Invalid passage format");
    return { path: match[1], first: Number(match[2]), last: Number(match[3]), text: match[4] };
  });
}

// Finds the passage's exact lines in the new file. When the block appears more
// than once, the copy nearest its old position wins, so relocation is stable.
export function relocatePassage(passage, body) {
  const lines = body.split(/\r?\n/);
  const wanted = passage.text.split("\n");
  let best = null;
  for (let start = 0; start + wanted.length <= lines.length; start++) {
    if (wanted.every((line, offset) => lines[start + offset] === line)) {
      const distance = Math.abs(start + 1 - passage.first);
      if (!best || distance < best.distance) best = { first: start + 1, last: start + wanted.length, distance };
    }
  }
  return best ? { ...passage, first: best.first, last: best.last } : null;
}

// `bytes` is the raw file, so the recorded hash matches capture-review-evidence.
export function repinSource(source, bytes, repository, revision) {
  const body = bytes.toString("utf8");
  const passages = splitPassages(source.evidence);
  const moved = passages.map((passage) => relocatePassage(passage, body));
  const missing = passages.filter((_, index) => !moved[index]).map((p) => `${p.path} lines ${p.first}-${p.last}`);
  if (missing.length) return { status: "passage-changed", missing };
  return {
    status: "relocated",
    source: {
      ...source, url: blobUrl(repository, revision, source.path), revision, sha256: sha256(bytes),
      evidence: moved.map((p) => `${p.path} lines ${p.first}-${p.last}:\n${p.text}`).join("\n\n"),
    },
  };
}

// Manifest keys other than the version, compared as JSON. A version bump alone
// is routine; a changed entry point, kind or permission is worth reading.
export function manifestChanges(before, after) {
  if (before == null || after == null) return before === after ? [] : ["manifest.json added or removed"];
  return compareManifestObjects(before, after).nonVersionKeys;
}

export function classifyRiskTier({
  files = [],
  manifestPath = "manifest.json",
  manifestDiffKeys = [],
  sensitiveFiles = [],
  passagesUnchanged = false,
  comparisonError = false,
  comparisonTruncated = false,
  migration = null
} = {}) {
  if (migration?.verified) {
    return migration.ownerChanged ? "migration-transfer" : "migration-rename";
  }
  if (comparisonError || comparisonTruncated || !passagesUnchanged || sensitiveFiles.length > 0 || manifestDiffKeys.length > 0) {
    return "sensitive-or-structural";
  }
  const nonManifestImpl = files.filter((f) => f.path !== manifestPath && !isPlainUncitedSafeAsset({ path: f.path, mode: "100644", type: "blob" }));
  if (nonManifestImpl.length === 0) return "non-material";
  return "code-only";
}

async function fetchLimited(url, { token, accept } = {}) {
  const response = await fetch(url, {
    headers: { "user-agent": "OmaPicks-recheck", ...(accept ? { accept } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const chunks = []; let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 4 * 1024 * 1024) throw new Error("Response exceeds 4 MiB");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

const rawFile = (repository, revision, file) =>
  fetchLimited(`https://raw.githubusercontent.com/${repoParts(repository).join("/")}/${revision}/${file.split("/").map(encodeURIComponent).join("/")}`);

async function compareFiles(repository, base, head, token) {
  const body = await fetchLimited(`https://api.github.com/repos/${repoParts(repository).join("/")}/compare/${base}...${head}?per_page=300`,
    { token, accept: "application/vnd.github+json" });
  if (body == null) throw new Error("Comparison not found");
  const result = JSON.parse(body.toString("utf8"));
  return {
    commits: result.total_commits,
    truncated: (result.files?.length ?? 0) >= 300,
    files: (result.files ?? []).map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })),
  };
}

function isRecoverReadyPlugin(plugin) {
  if (!plugin) return false;
  if (plugin.sourceType === "builtin" || plugin.builtIn === true) return false;
  if (["retired", "delisted"].includes(String(plugin.status).toLowerCase())) return false;
  if (plugin.upstreamCheckStatus !== "passed") return false;
  if (normalizeCompatibility(plugin).status !== "ready") return false;
  return true;
}

const HEX_64 = /^[a-f0-9]{64}$/;
const isHex64 = (value) => typeof value === "string" && HEX_64.test(value);

function isAssignmentNonMaterialV2(observation, typeId) {
  if (observation?.schemaVersion !== 2) return false;
  if (!observation.reviewRevision || !observation.currentRevision || observation.reviewRevision === observation.currentRevision) return false;
  if (observation.status === "current") return false;
  if (!Array.isArray(observation.sensitiveChanges) || observation.sensitiveChanges.length > 0) return false;
  const sharedUnchanged = observation.profileCitations?.unchanged === true &&
    (!observation.installationCitation || observation.installationCitation.unchanged === true);
  if (!sharedUnchanged || observation.assignments?.[typeId]?.unchanged !== true) return false;
  return observation.implementationChanged === false || observation.manifestVersionOnly === true;
}

// Publish recommendations runs Mondays at 06:17 UTC (docs/automation.md).
export function nextScheduledPublication(afterDate) {
  const refMs = afterDate instanceof Date ? afterDate.getTime() : Date.parse(afterDate);
  if (!Number.isFinite(refMs)) return null;
  const d = new Date(refMs);
  const daysUntilMonday = (8 - d.getUTCDay()) % 7;
  const candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysUntilMonday, 6, 17, 0, 0);
  return new Date(candidate > refMs ? candidate : candidate + 7 * 86_400_000);
}

function pluginVerificationCoverage(plugin) {
  const explicit = plugin?.verificationCoverage;
  if (explicit != null) return ["snapshot-verified", "update-unverified", "unverified"].includes(explicit) ? explicit : "unverified";
  return plugin?.verificationStatus === "verified" ? "snapshot-verified" : "unverified";
}

// Methodology 1.5.0+ keeps a changed pick on the site for a limited number of weekly
// publications. A pick still on the site leaves at the next scheduled Monday publication
// when grace is used up, when a non-material audit reaches its 90-day ceiling by that
// publication, or when it cannot satisfy the applicable grace/revalidation preconditions.
export function recheckUrgency(entry, { previous, observation, grace, plugin = null, review = null, profile = null, graceHistory = null, now = null, maxAuditDays = 90 }) {
  const type = (previous?.types ?? []).find((t) => t.id === entry.typeId);
  const prevSlots = displayedPicksForSnapshot(previous, 2);
  const extraSlots = Math.max(0, prevSlots - 2);
  const pick = [type?.winner, type?.runnerUp, ...(extraSlots > 0 ? (type?.alternatives ?? []).slice(0, extraSlots) : [])].find((p) => p?.id === entry.pluginId);
  if (!pick) return { published: false, leavesNext: false };
  const latest = Math.max(...[previous.generatedAt, now].map((date) => Date.parse(date)).filter(Number.isFinite));
  const nextPub = Number.isFinite(latest) ? nextScheduledPublication(new Date(latest)) : null;
  const listingChanged = Boolean(plugin && review?.metadataHash) && taskMetadataHash(plugin) !== review.metadataHash;
  const pickSince = pick.taskFit?.evidenceStatus === "recheck-pending" ? pick.taskFit.recheckSince : null;
  const gKey = review && observation?.reviewRevision
    ? graceHistoryKey(entry.pluginId, entry.typeId, observation.reviewRevision, review.contractVersion)
    : null;
  const persistedSince = gKey ? graceHistory?.[gKey]?.firstGraceAt ?? null : null;
  const since = persistedSince && pickSince
    ? (Date.parse(persistedSince) <= Date.parse(pickSince) ? persistedSince : pickSince)
    : (persistedSince ?? pickSince);

  if (observation?.schemaVersion === 2) {
    const m200 = methodologyFor("2.0.0");
    if (plugin && eligibilityReason(plugin, m200) !== null) {
      return { published: true, leavesNext: true };
    }
    if (plugin && observation.installMode != null) {
      const currentMode = plugin.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null;
      if (!currentMode || observation.installMode !== currentMode) {
        return { published: true, leavesNext: true };
      }
    }
    if (plugin && profile) {
      const currentMode = plugin.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null;
      const expectedMode = profile.installationMode ?? (profile.installationSource ? "manual" : "command");
      if (!currentMode || currentMode !== expectedMode) {
        return { published: true, leavesNext: true };
      }
      if (currentMode === "manual") {
        const rev = profile.sources?.[0]?.revision;
        if (!profile.installationSource || !pinnedSource(profile.installationSource, plugin.repo) || !isHex64(profile.installationSource.sha256) || profile.installationSource.revision !== rev) {
          return { published: true, leavesNext: true };
        }
      }
    }
    // Delegate unconditionally to the shared pure evaluator at the next scheduled Monday
    // publication whenever plugin/review/profile are available, mirroring explainTaskFit
    // prerequisites (repository provenance, pinned sources, non-future review/profile dates)
    // so missing fingerprints, future dates, or contradictory observation fields fail closed
    // identically to ranking.
    if (nextPub && plugin && review && profile) {
      const aSources = reviewSources(review);
      const pSources = profile.sources ?? [];
      const reviewMs = Date.parse(review.reviewedAt);
      const profileMs = Date.parse(profile.reviewedAt);
      if (review.decision !== "qualified" || review.role === "integration" ||
          review.provenance !== "repository-evidence" || !aSources.length || !aSources.every((s) => pinnedSource(s, plugin.repo)) ||
          profile.requirementsStatus !== "reviewed" || !pSources.length || !pSources.every((s) => pinnedSource(s, plugin.repo)) ||
          !Number.isFinite(reviewMs) || !Number.isFinite(profileMs) ||
          reviewMs > nextPub.getTime() || profileMs > nextPub.getTime()) {
        return { published: true, leavesNext: true };
      }
      const policy = {
        ...m200.eligibility,
        nonMaterialAuditMaxDays: maxAuditDays,
        recheckGrace: grace ?? null
      };
      const evalNext = evaluateSourceObservation({
        observation: { ...observation, checkedAt: nextPub.toISOString() },
        plugin,
        assignmentSources: aSources,
        profileSources: pSources,
        installationSource: profile.installationSource ?? null,
        typeId: entry.typeId,
        reviewReviewedAt: review.reviewedAt,
        profileReviewedAt: profile.reviewedAt,
        now: nextPub,
        policy,
        previousPick: true,
        graceSince: since ?? nextPub.toISOString(),
        metadataChanged: listingChanged
      });
      return { published: true, leavesNext: !evalNext.eligible };
    }
    const reviewDate = Date.parse(review?.reviewedAt ?? pick.taskFit?.reviewedAt ?? "");
    const profileDate = Date.parse(profile?.reviewedAt ?? pick.taskFit?.profileReviewedAt ?? review?.reviewedAt ?? pick.taskFit?.reviewedAt ?? "");
    if (nextPub && ((Number.isFinite(reviewDate) && reviewDate > nextPub.getTime()) || (Number.isFinite(profileDate) && profileDate > nextPub.getTime()))) {
      return { published: true, leavesNext: true };
    }
    if (isAssignmentNonMaterialV2(observation, entry.typeId)) {
      if (!isHex64(observation.baselineImplementationFingerprint) || !isHex64(observation.currentImplementationFingerprint)) {
        return { published: true, leavesNext: true };
      }
      const DAY_MS = 86_400_000;
      const editorialAgeNextPub = nextPub && Number.isFinite(reviewDate) && Number.isFinite(profileDate)
        ? Math.max((nextPub.getTime() - reviewDate) / DAY_MS, (nextPub.getTime() - profileDate) / DAY_MS)
        : Number.NaN;
      return { published: true, leavesNext: !Number.isFinite(editorialAgeNextPub) || editorialAgeNextPub >= maxAuditDays };
    }
    const v2Sensitive = Array.isArray(observation.sensitiveChanges) && observation.sensitiveChanges.length > 0;
    const v2Passages = observation.profileCitations?.passagesPresent === true && observation.profileCitations?.uniqueMatch === true &&
      (!observation.installationCitation || (observation.installationCitation.passagesPresent === true && observation.installationCitation.uniqueMatch === true)) &&
      observation.assignments?.[entry.typeId]?.passagesPresent === true && observation.assignments?.[entry.typeId]?.uniqueMatch === true;
    const currentInstallMode = plugin ? (plugin.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null) : null;
    const v2PluginReady = !plugin || (
      plugin.upstreamCheckStatus === "passed" &&
      normalizeCompatibility(plugin).status === "ready" &&
      pluginVerificationCoverage(plugin) !== "unverified" &&
      observation.ownerChanged !== true &&
      (observation.installMode == null || observation.installMode === currentInstallMode)
    );
    const graceable = Boolean(grace) && !listingChanged && !v2Sensitive && v2PluginReady &&
      isHex64(observation.baselineImplementationFingerprint) && isHex64(observation.currentImplementationFingerprint) &&
      observation.recheck?.status === "checked" && v2Passages &&
      Array.isArray(observation.recheck.manifestChanges) && observation.recheck.manifestChanges.length === 0;
    const exhausted = graceable && since != null && nextPub != null &&
      publicationWeeksSince(since, nextPub) >= grace.publications;
    return { published: true, leavesNext: !graceable || exhausted };
  }

  const graceable = Boolean(grace) && !listingChanged && observation?.recheck?.status === "checked" &&
    observation?.recheck?.passagesPresent === true &&
    Array.isArray(observation.recheck.manifestChanges) && observation.recheck.manifestChanges.length === 0;
  const lastWeek = graceable && since != null && nextPub != null &&
    publicationWeeksSince(since, nextPub) >= grace.publications;
  return { published: true, leavesNext: !graceable || lastWeek };
}

// Previous picks and podium entrants. Picks that leave at the next publication come
// first, then other picks still on the site, then the rest in queue order.
// With `recover: true`, also recovers all ready stale-source and verified migration-pending
// repository-qualified plugins so recovery passes can process the full compatible backlog.
export function selectRechecks({ catalog, taskReviews, pluginProfiles, evidenceObservations, queue, limit, previous = null, grace = null, now = null, recover = false }) {
  const byId = new Map(catalog.map((plugin) => [plugin.id, plugin]));
  const reviewFor = (entry) => taskReviews.assignments.find((review) => review.pluginId === entry.pluginId && review.typeId === entry.typeId) ?? null;

  const latestRefMs = Math.max(...[previous?.generatedAt, now].map((date) => Date.parse(date)).filter(Number.isFinite));
  const nextPub = Number.isFinite(latestRefMs) ? nextScheduledPublication(new Date(latestRefMs)) : null;
  const hasFutureOrInvalidDate = (review, profile) => {
    if (!review || !profile || !nextPub) return false;
    const reviewMs = Date.parse(review.reviewedAt);
    const profileMs = Date.parse(profile.reviewedAt);
    return !Number.isFinite(reviewMs) || !Number.isFinite(profileMs) ||
      reviewMs > nextPub.getTime() || profileMs > nextPub.getTime();
  };

  const isFutureDatedSameRepo = (plugin, review, profile, observation) => {
    if (!plugin || !review || !profile || !observation) return false;
    if (!["current", "changed", "revalidated-non-material"].includes(observation.status)) return false;
    if (observation.migration != null && observation.migration.verified !== true) return false;
    if (review.decision !== "qualified" || review.provenance !== "repository-evidence") return false;
    if (profile.requirementsStatus !== "reviewed") return false;
    const aSources = reviewSources(review);
    const pSources = profile.sources ?? [];
    if (!aSources.length || !aSources.every((s) => pinnedSource(s, plugin.repo))) return false;
    if (!pSources.length || !pSources.every((s) => pinnedSource(s, plugin.repo))) return false;
    if (profile.installationSource && !pinnedSource(profile.installationSource, plugin.repo)) return false;
    return hasFutureOrInvalidDate(review, profile);
  };

  const candidateEntries = [];
  const seenKeys = new Set();
  for (const entry of queue?.assignments ?? []) {
    const plugin = byId.get(entry.pluginId);
    const review = reviewFor(entry);
    const profile = pluginProfiles?.plugins?.[entry.pluginId];
    const observation = evidenceObservations?.plugins?.[entry.pluginId];
    const isFutureDatedPending = entry.status === "pending-source" &&
      isFutureDatedSameRepo(plugin, review, profile, observation);
    const eligibleStatus = entry.status === "stale-source" || isFutureDatedPending || (recover && ["source-unavailable", "audit-due"].includes(entry.status));
    if (!eligibleStatus) continue;
    if (!recover && !(entry.previousPick || entry.wouldEnterPodium)) continue;
    const key = `${entry.pluginId}/${entry.typeId}`;
    seenKeys.add(key);
    candidateEntries.push(entry);
  }
  const prevSlots = displayedPicksForSnapshot(previous, 2);
  const prevExtra = Math.max(0, prevSlots - 2);
  const previousPickKeys = new Set();
  for (const type of previous?.types ?? []) {
    for (const pick of [type.winner, type.runnerUp, ...(prevExtra > 0 ? (type.alternatives ?? []).slice(0, prevExtra) : [])].filter(Boolean)) {
      previousPickKeys.add(`${pick.id}/${type.id}`);
    }
  }
  const nowMs = [now, previous?.generatedAt, evidenceObservations?.generatedAt]
    .map((date) => Date.parse(date))
    .find(Number.isFinite) ?? Number.NaN;
  const DAY_MS = 86_400_000;
  for (const review of taskReviews.assignments ?? []) {
    if (review.decision !== "qualified" || review.provenance !== "repository-evidence") continue;
    const key = `${review.pluginId}/${review.typeId}`;
    if (seenKeys.has(key)) continue;
    const plugin = byId.get(review.pluginId);
    const obs = evidenceObservations?.plugins?.[review.pluginId];
    const profile = pluginProfiles?.plugins?.[review.pluginId];
    if (!obs || obs.status === "unavailable" || (obs.migration != null && obs.migration.verified !== true)) continue;
    const futureDated = isFutureDatedSameRepo(plugin, review, profile, obs);
    if (obs.status === "current" && !futureDated) continue;
    const assignmentChanged = obs.schemaVersion === 2 && obs.assignments?.[review.typeId]?.unchanged === false;
    const assignmentNonMaterial = isAssignmentNonMaterialV2(obs, review.typeId);
    const editorialAgeDays = Number.isFinite(nowMs)
      ? Math.max(
        (nowMs - Date.parse(review.reviewedAt)) / DAY_MS,
        (nowMs - Date.parse(profile?.reviewedAt ?? review.reviewedAt)) / DAY_MS
      )
      : Number.NaN;
    const isPreviousPick = previousPickKeys.has(key);
    const isNonMaterial = (obs.status === "revalidated-non-material" || assignmentNonMaterial) && obs.reviewRevision !== obs.currentRevision;
    const isExpiredNonMaterial = isNonMaterial && Number.isFinite(editorialAgeDays) && editorialAgeDays >= 90;
    if (!recover) {
      // Even without a precomputed queue, standard selection catches previously displayed
      // picks whose non-material auto-revalidation expired past its 90-day ceiling or whose
      // review/profile date is later than the next scheduled Monday publication.
      if (!isPreviousPick || (!isExpiredNonMaterial && !futureDated)) continue;
      if (!plugin) continue;
      seenKeys.add(key);
      candidateEntries.push({
        pluginId: review.pluginId,
        typeId: review.typeId,
        status: futureDated ? "pending-source" : "stale-source",
        previousPick: true,
        wouldEnterPodium: false,
        prospectiveScore: null
      });
      continue;
    }
    const isDueAudit = isNonMaterial && Number.isFinite(editorialAgeDays) && editorialAgeDays >= 60;
    const assignmentNeedsRecheck = (obs.status === "migration-pending" && obs.migration?.verified === true) || assignmentChanged || (obs.status === "changed" && !assignmentNonMaterial);
    if (!assignmentNeedsRecheck && !isDueAudit && !futureDated) continue;
    if (!isRecoverReadyPlugin(plugin)) continue;
    seenKeys.add(key);
    candidateEntries.push({
      pluginId: review.pluginId,
      typeId: review.typeId,
      status: futureDated && !assignmentNeedsRecheck ? "pending-source" : obs.status === "migration-pending" ? "migration-pending" : isDueAudit && !assignmentNeedsRecheck ? (editorialAgeDays >= 90 ? "stale-source" : "audit-due") : "stale-source",
      previousPick: isPreviousPick,
      wouldEnterPodium: false,
      prospectiveScore: null
    });
  }

  const priority = candidateEntries
    .map((entry, index) => ({
      entry,
      index,
      ...recheckUrgency(entry, {
        previous,
        observation: evidenceObservations?.plugins?.[entry.pluginId],
        grace,
        plugin: byId.get(entry.pluginId) ?? null,
        review: reviewFor(entry),
        profile: pluginProfiles?.plugins?.[entry.pluginId] ?? null,
        graceHistory: queue?.graceHistory ?? null,
        now
      })
    }))
    .sort((a, b) => (b.leavesNext - a.leavesNext) || (b.published - a.published) ||
      (Number(Boolean(b.entry.previousPick)) - Number(Boolean(a.entry.previousPick))) ||
      (Number(Boolean(b.entry.wouldEnterPodium)) - Number(Boolean(a.entry.wouldEnterPodium))) ||
      (a.index - b.index));

  const plugins = new Map();
  for (const { entry, published, leavesNext } of priority) {
    const plugin = byId.get(entry.pluginId);
    const observation = evidenceObservations?.plugins?.[entry.pluginId];
    const profile = pluginProfiles?.plugins?.[entry.pluginId];
    const review = reviewFor(entry);
    if (!observation || observation.status === "unavailable" || (observation.migration != null && observation.migration.verified !== true)) continue;
    const isFutureDated = isFutureDatedSameRepo(plugin, review, profile, observation);
    const isMigration = observation?.status === "migration-pending" && observation?.migration?.verified === true;
    const isChanged = observation?.status === "changed";
    const isAssignmentChanged = observation?.schemaVersion === 2 && observation?.assignments?.[entry.typeId]?.unchanged === false;
    const isNonMaterialAuditOrExpired = ["audit-due", "stale-source"].includes(entry.status) &&
      observation?.reviewRevision !== observation?.currentRevision &&
      (observation?.status === "revalidated-non-material" || isAssignmentNonMaterialV2(observation, entry.typeId));
    if (!plugin || (!isChanged && !isAssignmentChanged && !isNonMaterialAuditOrExpired && !isFutureDated && !(recover && isMigration)) || !SHA.test(observation?.currentRevision ?? "") || profile?.requirementsStatus !== "reviewed") continue;
    if (recover && !isRecoverReadyPlugin(plugin)) continue;
    if (!plugins.has(entry.pluginId)) {
      if (plugins.size >= limit && !published) continue;
      // Every qualified repository review of the plugin moves to the new
      // revision together, because a plugin's citations share one commit.
      const reviews = taskReviews.assignments.filter((review) => review.pluginId === entry.pluginId &&
        review.provenance === "repository-evidence" && reviewSources(review).every((s) => s.revision === observation.reviewRevision));
      plugins.set(entry.pluginId, {
        plugin,
        observation,
        profile,
        reviews,
        groupKey: `${repositoryKey(plugin.repo)}@${observation.reviewRevision}`,
        queued: []
      });
    }
    plugins.get(entry.pluginId).queued.push({
      typeId: entry.typeId,
      previousPick: entry.previousPick,
      wouldEnterPodium: entry.wouldEnterPodium,
      prospectiveScore: entry.prospectiveScore,
      published,
      leavesNext
    });
  }
  return [...plugins.values()];
}

export async function prepareRecheck(group, { token, fetchText = rawFile, compare = compareFiles, compareCache = null } = {}) {
  const { plugin, observation, profile, reviews } = group;
  if (observation?.status === "unavailable" || (observation?.migration != null && observation.migration.verified !== true)) {
    throw new Error(`${plugin.id}: cannot prepare re-check for unavailable or unverified repository migration`);
  }
  const installSources = profile.installationSource ? [profile.installationSource] : [];
  const allExistingSources = [...reviews.flatMap(reviewSources), ...(profile.sources ?? []), ...installSources];
  const anyRepoMismatch = allExistingSources.some((source) => !pinnedSource(source, plugin.repo)) ||
    (profile.repository && repositoryKey(profile.repository) !== repositoryKey(plugin.repo));
  if (anyRepoMismatch && observation?.migration?.verified !== true) {
    throw new Error(`${plugin.id}: cannot prepare re-check across unverified repository change`);
  }
  const [from, to] = [observation.reviewRevision, observation.currentRevision];
  const manifestPath = canonicalManifestPath(plugin);
  const cited = [...new Set(allExistingSources.map((s) => s.path))].sort();
  const bodies = new Map();
  for (const file of cited) bodies.set(file, await fetchText(plugin.repo, to, file));
  const [before, after] = await Promise.all([fetchText(plugin.repo, from, manifestPath), fetchText(plugin.repo, to, manifestPath)]);
  const parse = (bytes) => { try { return bytes == null ? null : JSON.parse(bytes.toString("utf8")); } catch { return { unreadable: true }; } };

  const cacheKey = `${repositoryKey(plugin.repo)}:${from}...${to}`;
  const getCompare = async () => {
    if (compareCache?.has(cacheKey)) return compareCache.get(cacheKey);
    const promise = compare(plugin.repo, from, to, token).catch((error) => ({ error: error.message, files: [] }));
    if (compareCache) compareCache.set(cacheKey, promise);
    return promise;
  };
  const changes = await getCompare();

  const repin = (source) => bodies.get(source.path) == null ? { status: "file-removed", missing: [source.path] } : repinSource(source, bodies.get(source.path), plugin.repo, to);
  const reviewResults = reviews.map((review) => {
    const results = reviewSources(review).map(repin);
    const ok = results.every((r) => r.status === "relocated");
    const sources = ok ? results.map((r) => r.source) : null;
    return {
      // The fingerprint lets --apply refuse a review edited after this proposal.
      typeId: review.typeId, decision: review.decision, ok, originalHash: evidenceHash(review), missing: results.flatMap((r) => r.missing ?? []),
      review: ok ? { ...review, metadataHash: taskMetadataHash(plugin), ...(review.sources ? { sources } : {}), source: sources[0] } : null,
    };
  });
  const profileResults = profile.sources.map(repin);
  const profileOk = profileResults.every((r) => r.status === "relocated");
  const installResult = profile.installationSource ? repin(profile.installationSource) : null;
  const installOk = !installResult || installResult.status === "relocated";
  const manifestDiffKeys = manifestChanges(parse(before), parse(after));
  const sensitiveFiles = [...new Set([
    ...(Array.isArray(observation.sensitiveChanges) ? observation.sensitiveChanges : []),
    ...(changes.files ?? []).filter((f) => isSensitivePath(f.path, { manifestPath })).map((f) => f.path)
  ])].sort();
  const passagesUnchanged = reviewResults.every((r) => r.ok) && profileOk && installOk;
  const migration = observation.migration?.verified ? observation.migration : null;
  const riskTier = classifyRiskTier({
    files: changes.files ?? [],
    manifestPath,
    manifestDiffKeys,
    sensitiveFiles,
    passagesUnchanged,
    comparisonError: Boolean(changes.error),
    comparisonTruncated: Boolean(changes.truncated),
    migration
  });

  return {
    pluginId: plugin.id,
    name: plugin.name,
    repository: plugin.repo,
    groupKey: group.groupKey ?? `${repositoryKey(plugin.repo)}@${from}`,
    manifestPath,
    fromRevision: from,
    toRevision: to,
    queued: group.queued,
    manifestChanges: manifestDiffKeys,
    sensitiveFiles,
    riskTier,
    ...(migration ? { migration } : {}),
    comparison: changes,
    reviews: reviewResults,
    profile: {
      ok: profileOk && installOk,
      originalHash: evidenceHash(profile),
      missing: [...profileResults.flatMap((r) => r.missing ?? []), ...(installResult?.missing ?? [])],
      sources: profileOk ? profileResults.map((r) => r.source) : null,
      ...(installResult ? { installationSource: installOk ? installResult.source : null } : {})
    },
    mechanicalStatus: passagesUnchanged ? "passages-unchanged" : "passages-changed",
  };
}

export function renderMarkdown(proposal) {
  const lines = [`# Review re-checks for ${proposal.generatedAt.slice(0, 10)}`, "",
    "Each plugin below was a recent pick, podium entrant, or compatible recovery target whose repository changed or migrated after its capability review. " +
    "\"Passages unchanged\" only means the cited text still appears at the new commit. It is not a review: read the changes, " +
    "confirm the task still completes, then accept the plugin with `--apply`.", ""];
  const leaving = proposal.plugins.filter((item) => item.queued?.some((q) => q.leavesNext));
  if (leaving.length) {
    lines.push("## Leaves the site at the next publication", "",
      "These picks are on the site now and lose their place at the next weekly publication unless they are re-checked first.", "",
      ...leaving.map((item) => `- ${item.name} (\`${item.pluginId}\`): ${item.queued.filter((q) => q.leavesNext).map((q) => q.typeId).join(", ")}`), "");
  }
  const label = (q) => q.leavesNext ? " (on the site; leaves at the next publication)" : q.published ? " (on the site)" : q.previousPick ? " (previous pick)" : "";
  for (const item of proposal.plugins) {
    if (item.mechanicalStatus === "unavailable") {
      lines.push(`## ${item.name} (\`${item.pluginId}\`)`, "", `- Could not be prepared: ${item.error}. It stays queued; re-check it by hand.`, "");
      continue;
    }
    const files = item.comparison.files ?? [];
    lines.push(`## ${item.name} (\`${item.pluginId}\`)`, "",
      `- Categories: ${item.queued.map((q) => `${q.typeId}${label(q)}`).join(", ")}`,
      `- Repository: ${item.repository}/compare/${item.fromRevision.slice(0, 12)}...${item.toRevision.slice(0, 12)}`,
      ...(item.riskTier ? [`- Risk tier: \`${item.riskTier}\``] : []),
      ...(item.migration ? [`- Repository migration: ${item.migration.fromRepository} -> ${item.migration.toRepository} (${item.migration.ownerChanged ? "cross-owner transfer — requires full trust review" : "same-owner rename"})`] : []),
      `- Cited passages: ${item.mechanicalStatus === "passages-unchanged" ? "unchanged" : `changed (${[...new Set([...item.reviews.flatMap((r) => r.missing), ...item.profile.missing])].join("; ")})`}`,
      `- Manifest changes besides version (${item.manifestPath ?? "manifest.json"}): ${item.manifestChanges.length ? item.manifestChanges.join(", ") : "none"}`,
      ...(item.sensitiveFiles?.length ? [`- Sensitive files changed: ${item.sensitiveFiles.join(", ")}`] : []),
      item.comparison.error ? `- File comparison unavailable: ${item.comparison.error}` :
        `- ${item.comparison.commits} commits, ${files.length}${item.comparison.truncated ? "+" : ""} files: ${files.slice(0, 25).map((f) => `${f.path} (${f.status}, +${f.additions}/-${f.deletions})`).join(", ")}${files.length > 25 ? ", …" : ""}`,
      "");
  }
  return `${lines.join("\n")}\n`;
}

function sourceRepoUrl(source) {
  if (!pinnedSource(source)) return null;
  try {
    const parts = new URL(source.url).pathname.split("/").filter(Boolean);
    return parts.length >= 2 ? `https://github.com/${parts[0]}/${parts[1]}` : null;
  } catch {
    return null;
  }
}

// Writes accepted re-checks into the editorial files. Rejected or unlisted
// plugins stay as they are, so they remain queued.
export function applyRecheck(proposal, accept, reviews, profiles, reviewedAt, { allowTransfer = false } = {}) {
  const wanted = new Set(accept);
  const items = proposal.plugins.filter((item) => wanted.has(item.pluginId));
  const unknown = [...wanted].filter((id) => !items.some((item) => item.pluginId === id));
  if (unknown.length) throw new Error(`Not in this proposal: ${unknown.join(", ")}`);
  const planned = [];
  for (const item of items) {
    if (item.mechanicalStatus !== "passages-unchanged") throw new Error(`${item.pluginId}: cited passages changed; write a new review instead`);
    const profile = profiles.plugins[item.pluginId];
    if (!profile || evidenceHash(profile) !== item.profile?.originalHash) throw new Error(`${item.pluginId}: requirements changed since the proposal`);

    const reviewIndexes = [];
    for (const result of item.reviews ?? []) {
      const index = reviews.assignments.findIndex((r) => r.pluginId === item.pluginId && r.typeId === result.typeId);
      if (index < 0 || evidenceHash(reviews.assignments[index]) !== result.originalHash) throw new Error(`${item.pluginId}/${result.typeId}: review changed since the proposal`);
      reviewIndexes.push({ result, index, existing: reviews.assignments[index] });
    }

    // Derive existing and destination repositories from the actual citation URLs,
    // never trusting proposal item.repository metadata alone.
    const existingSources = [
      ...(profile.sources ?? []),
      ...(profile.installationSource ? [profile.installationSource] : []),
      ...reviewIndexes.flatMap(({ existing }) => reviewSources(existing))
    ];
    const existingRepoEntries = [
      ...(profile.repository ? [profile.repository] : []),
      ...existingSources.map(sourceRepoUrl)
    ];
    if (!existingSources.length || existingRepoEntries.some((repo) => !repo)) {
      throw new Error(`${item.pluginId}: existing citations are missing valid pinned repository URLs`);
    }
    const existingRepoKeys = new Map(existingRepoEntries.map((repo) => [repositoryKey(repo), repo]));
    if (existingRepoKeys.size !== 1) {
      throw new Error(`${item.pluginId}: existing citations disagree on repository`);
    }
    const existingRepo = [...existingRepoKeys.values()][0];

    const proposedProfileSources = item.profile?.sources;
    if (!Array.isArray(proposedProfileSources) || !proposedProfileSources.length) {
      throw new Error(`${item.pluginId}: proposal is missing profile citations`);
    }
    const proposedSources = [
      ...proposedProfileSources,
      ...(item.profile?.installationSource ? [item.profile.installationSource] : []),
      ...reviewIndexes.flatMap(({ result }) => reviewSources(result.review))
    ];
    if (!proposedSources.length || reviewIndexes.some(({ result }) => !result.review || !reviewSources(result.review).length)) {
      throw new Error(`${item.pluginId}: proposal is missing review citations`);
    }
    const proposedRepoUrls = proposedSources.map(sourceRepoUrl);
    if (proposedRepoUrls.some((repo) => !repo)) {
      throw new Error(`${item.pluginId}: proposed citations contain invalid or unpinned repository URLs`);
    }
    const proposedRepoKeys = new Map(proposedRepoUrls.map((repo) => [repositoryKey(repo), repo]));
    if (proposedRepoKeys.size !== 1) {
      throw new Error(`${item.pluginId}: proposed citations disagree on destination repository`);
    }
    const targetRepo = [...proposedRepoKeys.values()][0];
    if (item.repository != null && repositoryKey(item.repository) !== repositoryKey(targetRepo)) {
      throw new Error(`${item.pluginId}: proposal repository disagrees with proposed citation repository`);
    }

    const repoChanged = repositoryKey(existingRepo) !== repositoryKey(targetRepo);
    if (item.migration != null) {
      if (item.migration.verified !== true ||
          repositoryKey(item.migration.fromRepository) !== repositoryKey(existingRepo) ||
          repositoryKey(item.migration.toRepository) !== repositoryKey(targetRepo)) {
        throw new Error(`${item.pluginId}: repository repin requires a verified Stage 4 migration record matching existing and destination repositories`);
      }
    } else if (repoChanged) {
      throw new Error(`${item.pluginId}: repository repin requires a verified Stage 4 migration record`);
    }

    const existingOwner = repoParts(existingRepo)[0]?.toLowerCase();
    const targetOwner = repoParts(targetRepo)[0]?.toLowerCase();
    const ownerChanged = Boolean(item.migration?.ownerChanged === true || (repoChanged && existingOwner !== targetOwner));
    if (ownerChanged && allowTransfer !== true) {
      throw new Error(`${item.pluginId}: cross-owner repository transfer requires explicit trust review (--allow-transfer)`);
    }

    planned.push({ item, profile, targetRepo, reviewIndexes });
  }

  for (const { item, profile, targetRepo, reviewIndexes } of planned) {
    profiles.plugins[item.pluginId] = {
      ...profile,
      ...(profile.repository ? { repository: targetRepo } : {}),
      reviewedAt,
      sources: item.profile.sources,
      ...(item.profile.installationSource ? { installationSource: item.profile.installationSource } : {})
    };
    for (const { result, index } of reviewIndexes) {
      reviews.assignments[index] = { ...result.review, reviewedAt };
    }
  }
  return { reviews, profiles, applied: items.map((item) => item.pluginId) };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.apply) {
    const reviewedAt = options.reviewedAt ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(reviewedAt)) throw new Error("--reviewed-at must be YYYY-MM-DD");
    const proposal = JSON.parse(await readFile(options.apply, "utf8"));
    const reviewsFile = path.join(root, "data", "task-reviews.json");
    const profilesFile = path.join(root, "data", "plugin-profiles.json");
    const result = applyRecheck(proposal, options.accept, JSON.parse(await readFile(reviewsFile, "utf8")), JSON.parse(await readFile(profilesFile, "utf8")), reviewedAt, { allowTransfer: options.allowTransfer });
    await writeFile(reviewsFile, `${JSON.stringify(result.reviews, null, 2)}\n`);
    await writeFile(profilesFile, `${JSON.stringify(result.profiles, null, 2)}\n`);
    console.log(`Re-pinned ${result.applied.length} plugins: ${result.applied.join(", ")}`);
    return;
  }
  const inputs = JSON.parse(await readFile(options.input, "utf8"));
  const queue = options.queue ? JSON.parse(await readFile(options.queue, "utf8")) : inputs.previousReviewQueue;
  const catalog = inputs.catalog?.body?.plugins ?? inputs.catalog?.body ?? [];
  const grace = methodologyFor(inputs.methodologyVersion).eligibility?.recheckGrace ?? null;
  const groups = selectRechecks({
    catalog,
    taskReviews: inputs.taskReviews,
    pluginProfiles: inputs.pluginProfiles,
    evidenceObservations: inputs.evidenceObservations,
    queue,
    limit: options.limit,
    previous: inputs.previous ?? null,
    grace,
    now: inputs.now ?? null,
    recover: options.recover
  });
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const compareCache = new Map();
  const plugins = [];
  for (const group of groups) {
    try { plugins.push(await prepareRecheck(group, { token, compareCache })); }
    catch (error) { plugins.push({ pluginId: group.plugin.id, name: group.plugin.name, repository: group.plugin.repo, error: error.message, queued: group.queued, comparison: { files: [] }, reviews: [], profile: { missing: [] }, manifestChanges: [], sensitiveFiles: [], riskTier: "sensitive-or-structural", mechanicalStatus: "unavailable", fromRevision: group.observation.reviewRevision, toRevision: group.observation.currentRevision }); }
  }
  const proposal = { schemaVersion: 2, generatedAt: inputs.now ?? new Date().toISOString(), codeRevision: inputs.codeRevision ?? null, limit: options.limit, recover: options.recover, plugins };
  await mkdir(options.output, { recursive: true });
  await writeFile(path.join(options.output, "proposal.json"), `${JSON.stringify(proposal, null, 2)}\n`);
  await writeFile(path.join(options.output, "proposal.md"), renderMarkdown(proposal));
  const unchanged = plugins.filter((p) => p.mechanicalStatus === "passages-unchanged").length;
  // Counts only: upstream names stay in the artifact, never in Actions Markdown.
  const leaving = groups.reduce((n, g) => n + g.queued.filter((q) => q.leavesNext).length, 0);
  const line = `Review re-checks: ${plugins.length} plugins (${groups.reduce((n, g) => n + g.queued.length, 0)} queued assignments); ${unchanged} with unchanged cited passages; ${plugins.filter((p) => p.mechanicalStatus === "unavailable").length} could not be compared. ${leaving} ${leaving === 1 ? "pick leaves" : "picks leave"} the site at the next publication unless re-checked.`;
  console.log(`${line} ${path.relative(root, options.output)}/proposal.md`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n### Review re-checks\n\n${line} Read \`recheck/proposal.md\` in the review-evidence artifact.\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
