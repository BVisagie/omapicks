import { createHash } from "node:crypto";
import { normalizeInstallation } from "./compatibility.mjs";
import { evaluateSourceObservation, isValidManifestPath, pinnedSource, repositoryKey, reviewSources, validateProfiles } from "./evidence.mjs";
import { snapshotMethodology } from "./methodology.mjs";

export const TASK_REVIEW_SCHEMA_VERSION = 2;
export const taskMetadataHash = (plugin) => createHash("sha256")
  .update(JSON.stringify({ name: plugin.name ?? "", description: plugin.description ?? "", repo: plugin.repo ?? "" }))
  .digest("hex");
export const taskReviewsHash = (reviews) => createHash("sha256").update(JSON.stringify(reviews)).digest("hex");
export const graceHistoryKey = (pluginId, typeId, reviewRevision, contractVersion) =>
  `${pluginId}/${typeId}/${reviewRevision}/${contractVersion}`;

const DAY_MS = 86_400_000;
const GRACE_HISTORY_RETENTION_DAYS = 180;
const HASH = /^[a-f0-9]{64}$/;
const FULL_SHA = /^[a-f0-9]{40}$/;
const isHex64 = (value) => typeof value === "string" && HASH.test(value);
const isSha40 = (value) => typeof value === "string" && FULL_SHA.test(value);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Reviews are data, not executable rules. Their content and contracts travel with captured inputs.
// UTC Monday of the date's ISO week, so grace counts weekly publications, not hours.
const weekStart = (date) => { const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.getTime(); };
export const publicationWeeksSince = (since, now) => Math.round((weekStart(now) - weekStart(new Date(since))) / (7 * DAY_MS));

// Previous publication's displayed picks eligible for re-check grace.
// 1.5.0 covers winner and runner-up (2 slots); 2.0.0 covers up to displayedPicks slots (3).
export function previousPicksForRecheck(previous, displayedPicks = 2) {
  const picks = new Map();
  const extraSlots = Math.max(0, displayedPicks - 2);
  for (const type of previous?.types ?? []) {
    const displayed = [type.winner, type.runnerUp, ...(extraSlots > 0 ? (type.alternatives ?? []).slice(0, extraSlots) : [])].filter(Boolean);
    for (const pick of displayed) {
      picks.set(`${pick.id}/${type.id}`, pick.taskFit?.evidenceStatus === "recheck-pending" ? pick.taskFit.recheckSince ?? null : null);
    }
  }
  return picks;
}

export function displayedPicksForSnapshot(snapshot, fallback = 2) {
  if (!snapshot) return fallback;
  try {
    return snapshotMethodology(snapshot)?.selection?.displayedPicks ?? 2;
  } catch {
    return fallback;
  }
}

function loadGraceHistory(previousReviewQueue, previous, now, previousDisplayedPicks = 2) {
  const history = new Map();
  const cutoff = now.getTime() - GRACE_HISTORY_RETENTION_DAYS * DAY_MS;
  for (const [key, entry] of Object.entries(previousReviewQueue?.graceHistory ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const first = Date.parse(entry.firstGraceAt);
    const seen = Date.parse(entry.lastSeenAt ?? entry.firstGraceAt);
    if (!Number.isFinite(first) || (Number.isFinite(seen) && seen < cutoff)) continue;
    history.set(key, {
      pluginId: entry.pluginId,
      typeId: entry.typeId,
      reviewRevision: entry.reviewRevision,
      contractVersion: entry.contractVersion,
      firstGraceAt: entry.firstGraceAt,
      lastSeenAt: entry.lastSeenAt ?? entry.firstGraceAt
    });
  }
  // Carry forward any active recheck-pending picks from slots actually displayed in the previous publication.
  const extraSlots = Math.max(0, previousDisplayedPicks - 2);
  for (const type of previous?.types ?? []) {
    for (const pick of [type.winner, type.runnerUp, ...(extraSlots > 0 ? (type.alternatives ?? []).slice(0, extraSlots) : [])].filter(Boolean)) {
      const fit = pick.taskFit;
      const rev = fit?.evidenceObservation?.reviewRevision ?? fit?.source?.revision;
      if (fit?.evidenceStatus === "recheck-pending" && fit.recheckSince && rev && fit.contractVersion) {
        const key = graceHistoryKey(pick.id, type.id, rev, fit.contractVersion);
        const existing = history.get(key);
        const firstGraceAt = existing && Date.parse(existing.firstGraceAt) < Date.parse(fit.recheckSince)
          ? existing.firstGraceAt
          : fit.recheckSince;
        history.set(key, {
          pluginId: pick.id,
          typeId: type.id,
          reviewRevision: rev,
          contractVersion: fit.contractVersion,
          firstGraceAt,
          lastSeenAt: previous.generatedAt ?? fit.recheckSince
        });
      }
    }
  }
  return history;
}

export function prepareTaskReviews(reviews, types, { methodology = null, pluginProfiles = { schemaVersion: 1, plugins: {} }, evidenceObservations = { schemaVersion: 1, plugins: {} }, now = new Date(), previous = null, previousReviewQueue = null } = {}) {
  assert([1, 2].includes(reviews?.schemaVersion) && Array.isArray(reviews.assignments), "Unsupported task review schema");
  const byType = new Map(types.map((type) => [type.id, type]));
  const result = new Map();
  result.policy = methodology?.eligibility ?? {};
  result.selection = methodology?.selection ?? {};
  result.profiles = result.policy.repositoryEvidence ? validateProfiles(pluginProfiles).plugins : {};
  result.observations = evidenceObservations?.plugins ?? {};
  result.now = now;
  const previousDisplayedPicks = displayedPicksForSnapshot(previous, result.selection.displayedPicks ?? 2);
  result.previousPicks = result.policy.recheckGrace ? previousPicksForRecheck(previous, previousDisplayedPicks) : new Map();
  result.graceHistory = result.policy.evidenceV2 ? loadGraceHistory(previousReviewQueue, previous, now, previousDisplayedPicks) : new Map();
  result.recordedGrace = new Map(result.graceHistory);
  for (const review of reviews.assignments) {
    const label = `${review.pluginId}/${review.typeId}`;
    const type = byType.get(review.typeId);
    assert(typeof review.pluginId === "string" && review.pluginId.length && type, `Unknown task review assignment: ${label}`);
    assert(["qualified", "related", "rejected"].includes(review.decision), `Invalid task review decision: ${label}`);
    assert(["core", "substantial-secondary", "integration"].includes(review.role), `Invalid task review role: ${label}`);
    assert(Number.isInteger(review.contractVersion) && review.contractVersion > 0, `Missing task contract version: ${label}`);
    assert(isHex64(review.metadataHash), `Missing task metadata hash: ${label}`);
    assert(Array.isArray(review.capabilities) && review.capabilities.every((c) => typeof c === "string" && /^[a-z0-9-]+$/.test(c)), `Invalid capabilities: ${label}`);
    assert(Array.isArray(review.constraints) && review.constraints.every((c) => typeof c === "string" && c.trim()), `Invalid constraints: ${label}`);
    assert(typeof review.reason === "string" && review.reason.trim().length >= 20, `Missing task rationale: ${label}`);
    assert(typeof review.reviewedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(review.reviewedAt) && Number.isFinite(Date.parse(review.reviewedAt)) && new Date(review.reviewedAt).toISOString().slice(0, 10) === review.reviewedAt, `Missing task review date: ${label}`);
    assert(["catalog-evidence", "repository-evidence"].includes(review.provenance), `Missing task review provenance: ${label}`);
    let url;
    try { url = new URL(review.source?.url); } catch { /* reported below */ }
    assert(url?.protocol === "https:" && !url.username && !url.password && typeof review.source?.revision === "string" && review.source.revision.trim() && typeof review.source?.evidence === "string" && review.source.evidence.trim(), `Missing revision-bound source evidence: ${label}`);
    assert(review.sources == null || (Array.isArray(review.sources) && review.sources.length > 0 && review.sources.every((s) => pinnedSource(s))), `Invalid immutable source list: ${label}`);
    assert(!result.has(label), `Duplicate task review: ${label}`);
    if (review.decision === "qualified" && review.contractVersion === type.contract?.version) {
      assert(review.role !== "integration" && meetsContract(review, type), `Qualified review does not meet task contract: ${label}`);
    }
    result.set(label, review);
  }
  return result;
}

function meetsContract(review, type) {
  return type.contract?.capabilitySets?.some((set) => set.every((capability) => review.capabilities.includes(capability))) === true;
}

export function explainTaskFit(plugin, type, reviews) {
  const review = reviews.get(`${plugin.id}/${type.id}`);
  const base = { status: "pending", qualified: false, role: null, capabilities: [], constraints: [], reason: "Task capability evidence has not been reviewed for this assignment.", source: null, reviewedAt: null, provenance: null };
  if (!review) return base;
  if (review.contractVersion !== type.contract?.version) return { ...base, status: "stale-contract", reason: "The task definition changed after this capability review." };
  const metadataChanged = review.metadataHash !== taskMetadataHash(plugin);
  const profile = reviews.profiles?.[plugin.id];
  const sharedReviewed = profile?.requirementsStatus === "reviewed" && profile.sources?.every((s) => pinnedSource(s, plugin.repo)) && Date.parse(profile.reviewedAt) <= reviews.now.getTime();
  let details = reviews.policy?.repositoryEvidence ? {
    pluginRequirements: sharedReviewed ? profile.requirements : [], requirementsStatus: sharedReviewed ? "reviewed" : "unknown",
    profileSources: sharedReviewed ? profile.sources : [], profileReviewedAt: sharedReviewed ? profile.reviewedAt : null
  } : {};
  if (reviews.policy?.repositoryEvidence && review.decision === "qualified") {
    const sources = reviewSources(review);
    if (review.provenance !== "repository-evidence" || !sources.length || !sources.every((s) => pinnedSource(s, plugin.repo))) return { ...base, status: "pending-source", reason: "The task needs immutable repository evidence before recommendation." };
    if (profile?.requirementsStatus !== "reviewed" || !profile.sources?.every((s) => pinnedSource(s, plugin.repo))) return { ...base, status: "pending-requirements", reason: "Shared installation requirements have not been reviewed against this repository." };
    if (Date.parse(review.reviewedAt) > reviews.now.getTime() || Date.parse(profile.reviewedAt) > reviews.now.getTime()) return { ...base, status: "pending-source", reason: "Review dates cannot be later than the observation." };

    let installationSource = null;
    let installationMode = null;
    if (reviews.policy.allowManualRoot) {
      const currentMode = plugin?.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null;
      const expectedMode = profile.installationMode ?? (profile.installationSource ? "manual" : "command");
      if (!currentMode) {
        return { ...base, status: "pending-requirements", reason: "Plugin does not provide a supported command or manual-root installation mode." };
      }
      if (currentMode === "manual") {
        const rev = profile.sources[0]?.revision;
        if (!profile.installationSource || !pinnedSource(profile.installationSource, plugin.repo) || !isHex64(profile.installationSource.sha256) || profile.installationSource.revision !== rev) {
          return { ...base, status: "pending-requirements", reason: "Manual-installation plugin needs pinned, SHA-256-verified installation instructions evidence at the reviewed commit before recommendation." };
        }
        installationSource = profile.installationSource;
      }
      if (currentMode !== expectedMode) {
        return { ...base, status: "stale-source", reason: `Installation mode changed from ${expectedMode} to ${currentMode} after review; re-review installation instructions.` };
      }
      installationMode = currentMode;
    }

    const observation = reviews.observations[plugin.id];
    const key = `${plugin.id}/${type.id}`;
    const isPrevPick = reviews.previousPicks?.has(key) ?? false;
    const reviewRevision = sources[0]?.revision ?? null;
    const gKey = reviewRevision ? graceHistoryKey(plugin.id, type.id, reviewRevision, review.contractVersion) : null;
    const persistedGrace = gKey ? reviews.graceHistory?.get(gKey)?.firstGraceAt ?? null : null;
    const previousSlotSince = isPrevPick ? reviews.previousPicks.get(key) ?? null : null;
    // Cumulative non-resetting grace: if a prior grace window already started for this
    // (pluginId, typeId, reviewRevision, contractVersion), reuse its earliest start date.
    const existingSince = persistedGrace && previousSlotSince
      ? (Date.parse(persistedGrace) <= Date.parse(previousSlotSince) ? persistedGrace : previousSlotSince)
      : persistedGrace ?? previousSlotSince;
    const candidateGraceSince = isPrevPick ? existingSince ?? reviews.now.toISOString() : null;

    const evalResult = evaluateSourceObservation({
      observation,
      plugin,
      assignmentSources: sources,
      profileSources: profile.sources,
      installationSource,
      typeId: type.id,
      reviewReviewedAt: review.reviewedAt,
      profileReviewedAt: profile.reviewedAt,
      now: reviews.now,
      policy: reviews.policy,
      previousPick: isPrevPick,
      graceSince: candidateGraceSince,
      metadataChanged
    });
    if (!evalResult.eligible) {
      return { ...base, status: evalResult.status, reason: evalResult.reason };
    }
    if (evalResult.evidenceStatus === "recheck-pending" && gKey && reviews.policy.evidenceV2) {
      reviews.recordedGrace.set(gKey, {
        pluginId: plugin.id,
        typeId: type.id,
        reviewRevision,
        contractVersion: review.contractVersion,
        firstGraceAt: evalResult.recheckSince,
        lastSeenAt: reviews.now.toISOString()
      });
    }
    details = {
      sources,
      pluginRequirements: profile.requirements,
      requirementsStatus: profile.requirementsStatus,
      profileSources: profile.sources,
      profileReviewedAt: profile.reviewedAt,
      ...(installationSource ? { installationSource } : {}),
      ...(installationMode ? { installationMode } : {}),
      lastValidatedAt: observation.checkedAt,
      evidenceStatus: evalResult.evidenceStatus,
      ...(evalResult.recheckSince ? { recheckSince: evalResult.recheckSince } : {}),
      ...(evalResult.auditDue ? { auditDue: true } : {}),
      reviewedMetadataHash: review.metadataHash,
      reviewedRepository: plugin.repo,
      evidenceObservation: observation
    };
  } else if (metadataChanged) return { ...base, status: "stale-metadata", reason: "The plugin's name, description or repository changed after this capability review." };
  const qualified = review.decision === "qualified" && review.role !== "integration" && meetsContract(review, type);
  return { status: qualified ? "qualified" : review.decision, qualified, metadataHash: taskMetadataHash(plugin), contractVersion: review.contractVersion, role: review.role, capabilities: review.capabilities,
    constraints: review.constraints, reason: review.reason, source: review.source, reviewedAt: review.reviewedAt, provenance: review.provenance, ...details };
}

export function assertTaskQualifiedSnapshot(snapshot, methodology = null) {
  const { eligibility } = methodology ?? snapshotMethodology(snapshot);
  const now = new Date(snapshot.generatedAt);
  for (const type of snapshot.types) {
    validateTaskContracts([{ id: type.id, contract: type.taskContract }]);
    for (const candidate of [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean)) {
      const fit = candidate.taskFit;
      assert(fit?.qualified && fit.status === "qualified" && ["core", "substantial-secondary"].includes(fit.role), `Unqualified recommendation: ${type.id}/${candidate.id}`);
      assert(fit.contractVersion === type.taskContract.version && meetsContract(fit, { contract: type.taskContract }), `Recommendation does not meet contract: ${type.id}/${candidate.id}`);
      assert(fit.metadataHash === taskMetadataHash({ name: candidate.name, description: candidate.description, repo: candidate.repository }), `Recommendation metadata changed: ${type.id}/${candidate.id}`);
      if (eligibility.repositoryEvidence) {
        assert(fit.provenance === "repository-evidence" && fit.requirementsStatus === "reviewed" && Array.isArray(fit.pluginRequirements) && Array.isArray(fit.profileSources) && fit.profileSources.length, `Missing reviewed requirements: ${candidate.id}`);
        validateProfiles({
          schemaVersion: 1,
          plugins: {
            [candidate.id]: {
              requirementsStatus: fit.requirementsStatus,
              requirements: fit.pluginRequirements,
              sources: fit.profileSources,
              reviewedAt: fit.profileReviewedAt,
              ...(fit.installationSource ? { installationSource: fit.installationSource } : {}),
              ...(fit.installationMode ? { installationMode: fit.installationMode } : {})
            }
          }
        });
        assert(Date.parse(fit.reviewedAt) <= Date.parse(snapshot.generatedAt) && Date.parse(fit.profileReviewedAt) <= Date.parse(snapshot.generatedAt) && fit.lastValidatedAt === fit.evidenceObservation?.checkedAt, `Invalid recommendation dates: ${candidate.id}`);
        const assignmentSources = reviewSources(fit);
        const installationSource = fit.installationSource ?? null;
        if (eligibility.upstreamHealth) {
          assert(!["failed", "unreachable"].includes(candidate.upstreamCheckStatus), `Recommendation failed upstream health check: ${candidate.id}`);
          if (eligibility.requireHealthPassed) {
            assert(candidate.upstreamCheckStatus === "passed", `Recommendation requires passed upstream health check: ${candidate.id}`);
          }
        }
        if (eligibility.omarchyCompat) {
          assert(candidate.compatibility?.status === "ready", `Recommendation requires ready Omarchy compatibility: ${candidate.id}`);
        }
        if (eligibility.allowManualRoot) {
          assert(candidate.installation && ["command", "manual"].includes(candidate.installation.mode), `Missing installation mode metadata: ${candidate.id}`);
          const mode = candidate.installation.mode;
          if (mode === "command") {
            assert(typeof candidate.installCommand === "string" && candidate.installCommand.trim().length > 0, `Command-mode recommendation requires installCommand: ${candidate.id}`);
          } else {
            assert(
              installationSource &&
              pinnedSource(installationSource, candidate.repository) &&
              isHex64(installationSource.sha256) &&
              installationSource.revision === fit.profileSources[0]?.revision &&
              candidate.installation.instructionsUrl === installationSource.url,
              `Manual recommendation requires hashed pinned installationSource bound to instructionsUrl: ${candidate.id}`
            );
          }
          assert(fit.installationMode === mode, `Installation mode mismatch: ${candidate.id}`);
        }
        assert(isSha40(candidate.upstreamObservedCommit), `Recommendation requires accepted commit SHA: ${candidate.id}`);
        const sources = [...assignmentSources, ...fit.profileSources, ...(installationSource ? [installationSource] : [])];
        assert(sources.every((s) => pinnedSource(s, candidate.repository)), `Unpinned recommendation evidence: ${candidate.id}`);
        if (fit.evidenceStatus === "recheck-pending") {
          assert(eligibility.recheckGrace && fit.recheckSince && publicationWeeksSince(fit.recheckSince, now) < eligibility.recheckGrace.publications, `Expired re-check grace: ${candidate.id}`);
        }
        if (eligibility.evidenceV2) {
          assert(isValidManifestPath(candidate.manifestPath), `Recommendation requires valid canonical manifestPath: ${candidate.id}`);
        }
        const evalResult = evaluateSourceObservation({
          observation: fit.evidenceObservation,
          plugin: {
            repo: candidate.repository,
            upstreamObservedCommit: candidate.upstreamObservedCommit,
            upstreamCheckStatus: candidate.upstreamCheckStatus,
            omarchyCompat: candidate.compatibility,
            verificationCoverage: candidate.verificationCoverage,
            verificationStatus: candidate.verificationStatus,
            installAvailable: candidate.installation ? candidate.installation.mode === "command" : Boolean(candidate.installCommand),
            installCommand: candidate.installCommand,
            installation: candidate.installation,
            ...(typeof candidate.manifestPath === "string" ? { manifestPath: candidate.manifestPath } : {})
          },
          assignmentSources,
          profileSources: fit.profileSources,
          installationSource,
          typeId: type.id,
          reviewReviewedAt: fit.reviewedAt,
          profileReviewedAt: fit.profileReviewedAt,
          now,
          policy: eligibility,
          previousPick: fit.evidenceStatus === "recheck-pending",
          graceSince: fit.evidenceStatus === "recheck-pending" ? fit.recheckSince : null,
          metadataChanged: Boolean(fit.reviewedMetadataHash && fit.reviewedMetadataHash !== fit.metadataHash)
        });
        assert(repositoryKey(fit.reviewedRepository) === repositoryKey(candidate.repository) && evalResult.eligible && evalResult.evidenceStatus === fit.evidenceStatus, `Invalid recommendation observation: ${candidate.id}`);
      }
      prepareTaskReviews({ schemaVersion: TASK_REVIEW_SCHEMA_VERSION, assignments: [{ ...fit, pluginId: candidate.id, typeId: type.id, decision: "qualified" }] }, [{ ...type, contract: type.taskContract }]);
    }
    assert(!type.winner || type.topScorer?.id === type.winner.id, `Task-qualified champion must be the current score leader: ${type.id}`);
  }
}

export function validateTaskContracts(types) {
  for (const type of types) {
    const contract = type.contract;
    assert(Number.isInteger(contract?.version) && contract.version > 0 && typeof contract.outcome === "string" && contract.outcome.trim().length > 10,
      `Missing task contract: ${type.id}`);
    assert(Array.isArray(contract.capabilitySets) && contract.capabilitySets.length && contract.capabilitySets.every((set) =>
      Array.isArray(set) && set.length && set.every((capability) => typeof capability === "string" && /^[a-z0-9-]+$/.test(capability))), `Invalid task capabilities: ${type.id}`);
  }
}

export function preserveTaskReviewHistory(assignments, previous = null, generatedAt = new Date().toISOString()) {
  const prior = new Map((previous?.assignments ?? []).map((p) => [`${p.pluginId}/${p.typeId}`, p]));
  return assignments.map((p) => {
    const old = prior.get(`${p.pluginId}/${p.typeId}`);
    const sameEvidence = old?.metadataHash === p.metadataHash && old?.contractVersion === p.contractVersion;
    // Former-pick priority lasts for the unresolved assignment, even through another metadata edit.
    return { ...p, previousPick: Boolean(p.previousPick || old?.previousPick),
      firstSeenAt: sameEvidence ? old.firstSeenAt ?? generatedAt : generatedAt, lastSeenAt: generatedAt };
  }).sort((a, b) => Number(b.previousPick) - Number(a.previousPick) || Number(b.wouldEnterPodium) - Number(a.wouldEnterPodium) ||
    (b.prospectiveScore ?? -1) - (a.prospectiveScore ?? -1) || a.typeId.localeCompare(b.typeId) || a.pluginId.localeCompare(b.pluginId));
}

export function updateTaskReviewQueue(assignments, previous = null, generatedAt = new Date().toISOString(), graceHistory = null) {
  const prior = new Map((previous?.assignments ?? []).map((p) => [`${p.pluginId}/${p.typeId}`, p]));
  const current = preserveTaskReviewHistory(assignments, previous, generatedAt).map((p) => {
    return { pluginId: p.pluginId, typeId: p.typeId, name: p.name, repository: p.repository, status: p.status,
      reason: p.reason, metadataHash: p.metadataHash, contractVersion: p.contractVersion,
      prospectiveScore: p.prospectiveScore, previousPick: p.previousPick, wouldEnterPodium: p.wouldEnterPodium,
      firstSeenAt: p.firstSeenAt, lastSeenAt: p.lastSeenAt };
  });
  const keys = new Set(current.map((p) => `${p.pluginId}/${p.typeId}`));
  const leftQueueCount = [...prior.keys()].filter((key) => !keys.has(key)).length;
  const mergedGrace = new Map();
  const cutoff = Date.parse(generatedAt) - GRACE_HISTORY_RETENTION_DAYS * DAY_MS;
  const addEntries = (source) => {
    if (!source) return;
    const entries = source instanceof Map ? source.entries() : Object.entries(source);
    for (const [key, entry] of entries) {
      if (!entry || typeof entry !== "object" || !Number.isFinite(Date.parse(entry.firstGraceAt))) continue;
      const seen = Date.parse(entry.lastSeenAt ?? entry.firstGraceAt);
      if (Number.isFinite(cutoff) && Number.isFinite(seen) && seen < cutoff) continue;
      const existing = mergedGrace.get(key);
      if (!existing || Date.parse(entry.firstGraceAt) < Date.parse(existing.firstGraceAt)) {
        mergedGrace.set(key, { ...entry, lastSeenAt: existing && Date.parse(existing.lastSeenAt) > seen ? existing.lastSeenAt : (entry.lastSeenAt ?? generatedAt) });
      } else if (Date.parse(entry.lastSeenAt ?? entry.firstGraceAt) > Date.parse(existing.lastSeenAt ?? existing.firstGraceAt)) {
        mergedGrace.set(key, { ...existing, lastSeenAt: entry.lastSeenAt ?? generatedAt });
      }
    }
  };
  addEntries(previous?.graceHistory);
  addEntries(graceHistory);
  const serializedGrace = mergedGrace.size > 0
    ? Object.fromEntries([...mergedGrace.entries()].sort(([a], [b]) => a.localeCompare(b)))
    : null;
  return {
    schemaVersion: 1,
    generatedAt,
    resolvedCount: leftQueueCount,
    leftQueueCount,
    resolutionMeaning: "Entries no longer in this queue, not a count of completed editorial reviews.",
    assignments: current,
    ...(serializedGrace ? { graceHistory: serializedGrace } : {})
  };
}
