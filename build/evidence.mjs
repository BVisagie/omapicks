import { createHash } from "node:crypto";
import { normalizeCompatibility, normalizeInstallation } from "./compatibility.mjs";
import { resolveRegistryMigration, verifyMigrationWithGitHub } from "./migrations.mjs";

export const evidenceHash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const repositoryKey = (value) => String(value ?? "").toLowerCase().replace(/\.git\/?$/, "").replace(/\/+$/, "");
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const isSha40 = (value) => typeof value === "string" && SHA.test(value);
const isHex64 = (value) => typeof value === "string" && HASH.test(value);
const DAY_MS = 86_400_000;
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const weekStart = (date) => { const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.getTime(); };
const publicationWeeksBetween = (since, now) => Math.round((weekStart(now) - weekStart(new Date(since))) / (7 * DAY_MS));

// A citation is an inspectable, immutable passage, not an attestation that the code works.
export function pinnedSource(source, repository = null) {
  try {
    const url = new URL(source.url);
    const parts = url.pathname.split("/").filter(Boolean);
    return url.origin === "https://github.com" && !url.username && !url.password &&
      parts.length >= 5 && parts[2] === "blob" && isSha40(source.revision) && parts[3] === source.revision &&
      source.path === decodeURIComponent(parts.slice(4).join("/")) &&
      typeof source.evidence === "string" && source.evidence.trim().length > 0 &&
      (!repository || repositoryKey(`https://github.com/${parts[0]}/${parts[1]}`) === repositoryKey(repository));
  } catch { return false; }
}

export function reviewSources(review) { return review?.sources?.length ? review.sources : review?.source ? [review.source] : []; }

const SAFE_ROOT_EXTENSIONLESS = new Set(["LICENSE", "COPYING", "NOTICE", "AUTHORS", "CREDITS", "CHANGELOG", "HISTORY", "README"]);
const SAFE_DOTFILES = new Set([".gitignore", ".gitkeep", ".editorconfig", ".nomedia"]);
const SAFE_DOC_MEDIA_EXT = /\.(?:md|mdx|rst|png|jpe?g|gif|webp|svg|ico|mp4|webm|woff2?|ttf|otf)$/i;
// Fail-closed allowlist for non-sensitive plugin source/UI files outside sensitive paths.
// Build manifests, lockfiles, scripts, shell configs, dotfiles, CI configs, and unknown formats
// default to sensitive so they can never slip through grace regardless of ecosystem or directory.
const SAFE_IMPL_SOURCE_EXT = /\.(?:qml|qss|css|scss|sass|less|c|h|cc|cpp|cxx|hh|hpp|hxx|m|mm|rs|go|zig|vala|vapi|glsl|vert|frag|comp|wgsl|hlsl|po|pot|qm|ftl)$/i;
const SENSITIVE_PATH_SEGMENTS = /(?:^|\/)(?:hooks|scripts|script|bin|sbin|systemd|udev|polkit|sudoers|init\.d|rc\.d|pam\.d|modprobe\.d|sysctl\.d|tmpfiles\.d|modules-load\.d|cron\.[a-z]+|workflows|actions|packaging|debian|rpm|aur|installer|installers|gradle|wrapper|buildsrc|cmake|autotools|build-aux|m4|meson|bazel|nix|ci|magefiles|xtask|xtasks|hack|build|builds)(?:\/|$)/i;
const SENSITIVE_SOURCE_BASENAMES = /^(?:build[^/]*\.(?:rs|zig|go|c|h|cc|cpp|cxx|hh|hpp|hxx|m|mm)|magefile[^/]*\.go|nob(?:uild)?\.c|package\.swift|(?:un)?install[^/]*|setup[^/]*|configure[^/]*|autogen[^/]*)$/i;

export function isValidManifestPath(raw) {
  if (typeof raw !== "string" || !raw) return false;
  if (/\\|[\x00-\x1f\x7f]/.test(raw)) return false;
  const segments = raw.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  if (segments.at(-1) !== "manifest.json") return false;
  if (segments.slice(0, -1).some((segment) => segment.startsWith("."))) return false;
  if (SENSITIVE_PATH_SEGMENTS.test(raw)) return false;
  return true;
}

export function canonicalManifestPath(plugin) {
  const raw = typeof plugin?.manifestPath === "string" ? plugin.manifestPath.trim().replace(/^\/+/, "") : "";
  return isValidManifestPath(raw) ? raw : "manifest.json";
}

export function validateProfiles(profiles) {
  if (profiles?.schemaVersion !== 1 || !profiles.plugins || typeof profiles.plugins !== "object" || Array.isArray(profiles.plugins)) throw new Error("Unsupported plugin profiles schema");
  for (const [id, profile] of Object.entries(profiles.plugins)) {
    if (!["unknown", "reviewed"].includes(profile.requirementsStatus) || !Array.isArray(profile.requirements) || profile.requirements.some((s) => typeof s !== "string" || !s.trim())) throw new Error(`Invalid shared requirements: ${id}`);
    if (profile.requirementsStatus === "reviewed" && (!validDate(profile.reviewedAt) || !Array.isArray(profile.sources) || !profile.sources.length || !profile.sources.every((s) => pinnedSource(s)))) throw new Error(`Reviewed requirements need pinned evidence: ${id}`);
    if (profile.installationMode != null && !["command", "manual"].includes(profile.installationMode)) throw new Error(`Invalid installationMode: ${id}`);
    if (profile.installationMode === "manual" && profile.installationSource == null) {
      throw new Error(`Manual installation requires pinned installationSource citation: ${id}`);
    }
    if (profile.installationSource != null) {
      if (!pinnedSource(profile.installationSource) || !isHex64(profile.installationSource.sha256)) {
        throw new Error(`Invalid installationSource citation: ${id}`);
      }
    }
  }
  return profiles;
}

export function observationCurrent(observation, plugin, sources, now, maxAgeDays = 8) {
  const checked = Date.parse(observation?.checkedAt);
  const age = now.getTime() - checked;
  return observation?.status === "current" && repositoryKey(observation.repository) === repositoryKey(plugin.repo) &&
    isSha40(plugin.upstreamObservedCommit) && observation.currentRevision === plugin.upstreamObservedCommit &&
    sources.every((s) => s.revision === observation.reviewRevision && observation.evidencePaths?.includes(s.path)) &&
    isHex64(observation.baselineFingerprint) && observation.baselineFingerprint === observation.currentFingerprint &&
    Number.isFinite(age) && age >= 0 && age <= maxAgeDays * DAY_MS;
}

// Every cited "<path> lines a-b:\n<text>" passage still appears, word for word and
// anywhere in the file. Also reports whether each passage appears uniquely.
export function checkPassages(evidence, body) {
  if (typeof evidence !== "string" || typeof body !== "string") return { present: false, unique: false };
  const lines = body.split(/\r?\n/);
  let allPresent = true;
  let allUnique = true;
  for (const passage of evidence.split(/\n\n(?=[^\n]+ lines \d+-\d+:\n)/)) {
    const match = /^[^\n]+ lines \d+-\d+:\n([\s\S]+)$/.exec(passage);
    if (!match) return { present: false, unique: false };
    const wanted = match[1].split("\n");
    let matches = 0;
    for (let start = 0; start + wanted.length <= lines.length; start++) {
      if (wanted.every((line, offset) => lines[start + offset] === line)) matches += 1;
    }
    if (matches === 0) allPresent = false;
    if (matches !== 1) allUnique = false;
  }
  return { present: allPresent, unique: allPresent && allUnique };
}

export function passagesPresent(evidence, body) {
  return checkPassages(evidence, body).present;
}

// Methodology 1.5.0: a changed repository can keep a previous pick in place while the
// re-check is pending. Everything observationCurrent requires still holds except the
// matching fingerprints; instead, the cited passages must survive at the new commit and
// the listed manifest keys must be unchanged.
export function observationGraceable(observation, plugin, sources, now, maxAgeDays = 8) {
  const checked = Date.parse(observation?.checkedAt);
  const age = now.getTime() - checked;
  return observation?.status === "changed" && repositoryKey(observation.repository) === repositoryKey(plugin.repo) &&
    isSha40(plugin.upstreamObservedCommit) && observation.currentRevision === plugin.upstreamObservedCommit &&
    sources.every((s) => s.revision === observation.reviewRevision && observation.evidencePaths?.includes(s.path)) &&
    observation.recheck?.status === "checked" && observation.recheck.passagesPresent === true &&
    Array.isArray(observation.recheck.manifestChanges) && observation.recheck.manifestChanges.length === 0 &&
    Number.isFinite(age) && age >= 0 && age <= maxAgeDays * DAY_MS;
}

// Fail-closed sensitive-file classifier run BEFORE documentation/media exclusions.
// Only regular 100644 blobs outside dot-directories and sensitive directories that match
// a valid canonical manifestPath, safe docs/media/legal files, harmless dotfiles, or explicit
// non-build UI/compiled source extensions are non-sensitive. Everything else is sensitive.
export function isSensitiveEntry(entry, manifestPath = "manifest.json") {
  if (!entry || typeof entry.path !== "string" || !entry.path) return true;
  if (entry.type !== "blob") return true;
  if (entry.mode !== "100644") return true;
  const filePath = entry.path;
  if (/\\|[\x00-\x1f\x7f]/.test(filePath)) return true;
  const segments = filePath.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return true;
  const base = segments.at(-1);
  if (segments.slice(0, -1).some((segment) => segment.startsWith("."))) return true;
  if (SENSITIVE_PATH_SEGMENTS.test(filePath)) return true;
  if (base.startsWith(".")) return !SAFE_DOTFILES.has(base.toLowerCase());
  if (isValidManifestPath(manifestPath) && filePath === manifestPath) return false;
  if (/(?:^|\/)manifest\.json$/i.test(filePath)) return true;
  if (SENSITIVE_SOURCE_BASENAMES.test(base)) return true;
  if (SAFE_DOC_MEDIA_EXT.test(base)) return false;
  if (segments.length === 1 && !base.includes(".") && SAFE_ROOT_EXTENSIONLESS.has(base.toUpperCase())) return false;
  if (SAFE_IMPL_SOURCE_EXT.test(base)) return false;
  return true;
}

// Conservative allowlist for files that can change without touching implementation or
// sensitive surfaces (provided they are not cited by a review or profile).
export function isPlainUncitedSafeAsset(entry) {
  if (!entry || entry.type !== "blob" || entry.mode !== "100644") return false;
  if (isSensitiveEntry(entry)) return false;
  const slash = entry.path.lastIndexOf("/");
  const base = slash >= 0 ? entry.path.slice(slash + 1) : entry.path;
  if (SAFE_DOC_MEDIA_EXT.test(base)) return true;
  if (slash < 0 && SAFE_ROOT_EXTENSIONLESS.has(base.toUpperCase())) return true;
  return false;
}

export function isSensitivePath(filePath, { mode = "100644", type = "blob", manifestPath = "manifest.json" } = {}) {
  return isSensitiveEntry({ path: filePath, mode, type }, manifestPath);
}

export function canonicalJsonEqual(left, right) {
  if (left === right) return true;
  if (left == null || right == null || typeof left !== typeof right) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((item, index) => canonicalJsonEqual(item, right[index]));
  }
  if (typeof left === "object") {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return leftKeys.length === rightKeys.length &&
      leftKeys.every((key, index) => key === rightKeys[index] && canonicalJsonEqual(left[key], right[key]));
  }
  return false;
}

export function compareManifestObjects(beforeObj, afterObj, graceKeys = ["entryPoints", "kinds"]) {
  const plain = (value) => value != null && typeof value === "object" && !Array.isArray(value);
  if (!plain(beforeObj) || !plain(afterObj)) {
    return { valid: false, versionOnly: false, nonVersionKeys: ["manifest.json"], graceKeyChanges: ["manifest.json"] };
  }
  const allKeys = [...new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])].filter((key) => key !== "version").sort();
  const nonVersionKeys = allKeys.filter((key) => !canonicalJsonEqual(beforeObj[key], afterObj[key]));
  const graceKeyChanges = graceKeys.filter((key) => !canonicalJsonEqual(beforeObj[key], afterObj[key]));
  return { valid: true, versionOnly: nonVersionKeys.length === 0, nonVersionKeys, graceKeyChanges };
}

function validateTreeEntries(tree) {
  if (tree?.truncated || !Array.isArray(tree?.tree)) throw new Error("Incomplete repository tree");
  const byPath = new Map();
  for (const entry of tree.tree) {
    if (typeof entry.path !== "string" || !entry.path || byPath.has(entry.path) || !SHA.test(entry.sha ?? "") || !["blob", "commit", "tree"].includes(entry.type) || !/^[0-7]{6}$/.test(entry.mode ?? "")) {
      throw new Error("Malformed repository tree entry");
    }
    byPath.set(entry.path, { path: entry.path, sha: entry.sha, mode: entry.mode, type: entry.type });
  }
  return byPath;
}

export function diffTrees(beforeTree, afterTree, { manifestPath = "manifest.json" } = {}) {
  const beforeMap = validateTreeEntries(beforeTree);
  const afterMap = validateTreeEntries(afterTree);
  const allPaths = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort();
  const allChanges = [];
  const sensitiveChanges = [];
  const nonManifestImplementationChanges = [];
  const docMediaChanges = [];
  let manifestChanged = false;
  let manifestSafeBlob = true;

  for (const filePath of allPaths) {
    const before = beforeMap.get(filePath) ?? null;
    const after = afterMap.get(filePath) ?? null;
    if ((before?.type === "tree" || !before) && (after?.type === "tree" || !after)) continue;
    const same = Boolean(before && after && before.sha === after.sha && before.mode === after.mode && before.type === after.type);
    if (same) continue;
    const status = !before ? "added" : !after ? "removed" : "modified";
    allChanges.push({ path: filePath, status, before, after });

    const sensitive = (before && before.type !== "tree" && isSensitiveEntry(before, manifestPath)) ||
      (after && after.type !== "tree" && isSensitiveEntry(after, manifestPath));
    if (sensitive) {
      sensitiveChanges.push(filePath);
      continue;
    }
    if (filePath === manifestPath) {
      manifestChanged = true;
      if (!before || !after || before.type !== "blob" || after.type !== "blob" || before.mode !== "100644" || after.mode !== "100644") {
        manifestSafeBlob = false;
        sensitiveChanges.push(filePath);
      }
      continue;
    }
    const plainSafe = (!before || isPlainUncitedSafeAsset(before)) && (!after || isPlainUncitedSafeAsset(after));
    if (plainSafe) docMediaChanges.push(filePath);
    else nonManifestImplementationChanges.push(filePath);
  }

  return {
    beforeMap,
    afterMap,
    allChanges,
    sensitiveChanges: [...new Set(sensitiveChanges)].sort(),
    manifestChanged,
    manifestSafeBlob,
    nonManifestImplementationChanges: nonManifestImplementationChanges.sort(),
    docMediaChanges: docMediaChanges.sort(),
    implementationChanged: sensitiveChanges.length > 0 || manifestChanged || nonManifestImplementationChanges.length > 0
  };
}

export function implementationFingerprint(tree) {
  const byPath = validateTreeEntries(tree);
  const entries = [...byPath.values()]
    .filter((entry) => ["blob", "commit"].includes(entry.type) && !isPlainUncitedSafeAsset(entry))
    .sort((a, b) => a.path.localeCompare(b.path));
  return evidenceHash(entries);
}

async function rawText(repository, revision, file, fetchImpl) {
  const parts = new URL(repository).pathname.replace(/\.git$/, "").split("/").filter(Boolean);
  const url = `https://raw.githubusercontent.com/${parts.map(encodeURIComponent).join("/")}/${revision}/${file.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetchImpl(url, { headers: { "user-agent": "OmaPicks-evidence" }, signal: AbortSignal.timeout(20000), redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Source text fetch failed (HTTP ${response.status})`);
  const text = await response.text();
  if (text.length > 2 * 1024 * 1024) throw new Error("Source text exceeds 2 MiB budget");
  return text;
}

// What a re-check needs to know about a changed repository (1.5.0 schema v1).
async function recheckEvidence(plugin, sources, from, to, manifestKeys, fetchImpl) {
  try {
    const manifestPath = canonicalManifestPath(plugin);
    const bodies = new Map();
    for (const file of [...new Set(sources.map((s) => s.path))]) bodies.set(file, await rawText(plugin.repo, to, file, fetchImpl));
    const present = sources.every((s) => bodies.get(s.path) != null && passagesPresent(s.evidence, bodies.get(s.path)));
    const [before, after] = await Promise.all([rawText(plugin.repo, from, manifestPath, fetchImpl), rawText(plugin.repo, to, manifestPath, fetchImpl)]);
    const parse = (text) => (text == null ? null : JSON.parse(text));
    const [a, b] = [parse(before), parse(after)];
    const manifestChanges = a == null || b == null ? [manifestPath] : manifestKeys.filter((key) => !canonicalJsonEqual(a[key], b[key]));
    return { status: "checked", passagesPresent: present, manifestChanges };
  } catch (error) { return { status: "unavailable", reason: error.message }; }
}

async function inspectCitationGroup(sources, beforeMap, afterMap, repo, toRevision, bodyCache, fetchImpl, { verifyPassages = false } = {}) {
  const paths = [...new Set(sources.map((s) => s.path))].sort();
  let unchanged = true;
  const missingBaseline = [];
  for (const filePath of paths) {
    const before = beforeMap.get(filePath);
    const after = afterMap.get(filePath);
    if (!before || before.type !== "blob") {
      unchanged = false;
      missingBaseline.push(filePath);
      continue;
    }
    if (!after || after.type !== "blob" || before.sha !== after.sha || before.mode !== after.mode) unchanged = false;
  }
  if (missingBaseline.length) {
    return { paths, unchanged: false, passagesPresent: false, uniqueMatch: false, missingPaths: missingBaseline };
  }
  if (unchanged && !verifyPassages) {
    return { paths, unchanged: true, passagesPresent: null, uniqueMatch: null };
  }
  try {
    let allPresent = true;
    let allUnique = true;
    for (const source of sources) {
      if (!afterMap.has(source.path) || afterMap.get(source.path).type !== "blob") {
        allPresent = false;
        allUnique = false;
        continue;
      }
      if (!bodyCache.has(source.path)) bodyCache.set(source.path, await rawText(repo, toRevision, source.path, fetchImpl));
      const body = bodyCache.get(source.path);
      if (body == null) {
        allPresent = false;
        allUnique = false;
        continue;
      }
      const checked = checkPassages(source.evidence, body);
      if (!checked.present) allPresent = false;
      if (!checked.unique) allUnique = false;
    }
    return { paths, unchanged, passagesPresent: allPresent, uniqueMatch: allUnique };
  } catch (error) {
    return { paths, unchanged, passagesPresent: false, uniqueMatch: false, error: error.message };
  }
}

// All non-documentation/non-media files participate, including manifests, lockfiles,
// scripts and newly added source files. Cited documentation always participates.
// This intentionally makes no semantic or runtime compatibility claim.
export function relevantTreeFingerprint(tree, evidencePaths) {
  const byPath = validateTreeEntries(tree);
  const cited = new Set(evidencePaths);
  const entries = [...byPath.values()].filter((entry) => {
    if (!["blob", "commit"].includes(entry.type)) return false;
    if (cited.has(entry.path)) return true;
    if (/^\.github(?:\/|$)/i.test(entry.path)) return false;
    return !/\.(?:md|mdx|rst|png|jpe?g|gif|webp|svg|ico|mp4|webm|woff2?|ttf|otf)$/i.test(entry.path);
  }).map(({ path, sha, mode, type }) => ({ path, sha, mode, type })).sort((a, b) => a.path.localeCompare(b.path));
  for (const path of cited) if (!entries.some((e) => e.path === path && e.type === "blob")) throw new Error(`Missing evidence file: ${path}`);
  return evidenceHash(entries);
}

async function githubTree(repository, revision, fetchImpl, token) {
  const parsed = new URL(repository);
  const parts = parsed.pathname.replace(/\.git$/, "").split("/").filter(Boolean);
  if (parsed.origin !== "https://github.com" || parsed.username || parsed.password || parts.length !== 2 || !SHA.test(revision)) throw new Error("Unsupported repository identity");
  const url = `https://api.github.com/repos/${parts.map(encodeURIComponent).join("/")}/git/trees/${revision}?recursive=1`;
  const response = await fetchImpl(url, { headers: { accept: "application/vnd.github+json", "user-agent": "OmaPicks-evidence", ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(20000), redirect: "error" });
  if (!response.ok) throw new Error(`Source observation failed (HTTP ${response.status})`);
  const reader = response.body.getReader();
  const chunks = []; let bytes = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; if (bytes > 8 * 1024 * 1024) throw new Error("Repository tree exceeds 8 MiB budget"); chunks.push(value); }
  } finally { await reader.cancel(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function citationCoversSources(citationRecord, sources) {
  if (!citationRecord || !Array.isArray(citationRecord.paths)) return false;
  return sources.every((source) => citationRecord.paths.includes(source.path));
}

function pluginVerificationCoverage(plugin) {
  const explicit = plugin?.verificationCoverage;
  if (explicit != null) return ["snapshot-verified", "update-unverified", "unverified"].includes(explicit) ? explicit : "unverified";
  return plugin?.verificationStatus === "verified" ? "snapshot-verified" : "unverified";
}

// Single pure source-observation evaluator shared between build/task-fit.mjs
// (`explainTaskFit`) and `assertTaskQualifiedSnapshot`.
export function evaluateSourceObservation({
  observation,
  plugin,
  assignmentSources,
  profileSources,
  installationSource = null,
  typeId,
  reviewReviewedAt,
  profileReviewedAt,
  now,
  policy = {},
  previousPick = false,
  graceSince = null,
  metadataChanged = false
}) {
  const maxAgeDays = policy.sourceMaxAgeDays ?? 8;
  const allSources = [...assignmentSources, ...profileSources, ...(installationSource ? [installationSource] : [])];

  if (!policy.evidenceV2) {
    if (observationCurrent(observation, plugin, allSources, now, maxAgeDays)) {
      return { eligible: true, evidenceStatus: metadataChanged ? "metadata-reconciliation" : "current", recheckSince: null, auditDue: false };
    }
    if (policy.recheckGrace && !metadataChanged && previousPick && graceSince &&
      observationGraceable(observation, plugin, allSources, now, maxAgeDays) &&
      publicationWeeksBetween(graceSince, now) < policy.recheckGrace.publications) {
      return { eligible: true, evidenceStatus: "recheck-pending", recheckSince: graceSince, auditDue: false };
    }
    return {
      eligible: false,
      status: observation?.status === "changed" ? "stale-source" : "source-unavailable",
      reason: observation?.status === "changed"
        ? "Relevant source or supporting documentation changed after review."
        : "Current source evidence could not be revalidated; last-known review is retained for research."
    };
  }

  // Schema v2 precedence state machine (Methodology 2.0.0+).
  if (!observation || observation.schemaVersion !== 2) {
    return { eligible: false, status: "source-unavailable", reason: "Current source evidence observation (v2) is unavailable." };
  }
  if (observation.status === "migration-pending") {
    return { eligible: false, status: "source-unavailable", reason: observation.reason || "Repository migration requires editorial repinning or trust review." };
  }
  if (observation.status === "unavailable") {
    return { eligible: false, status: "source-unavailable", reason: observation.reason || "Current source evidence could not be revalidated; last-known review is retained for research." };
  }
  const checked = Date.parse(observation.checkedAt);
  const age = now.getTime() - checked;
  const identityOk = repositoryKey(observation.repository) === repositoryKey(plugin.repo) &&
    isSha40(plugin.upstreamObservedCommit) &&
    observation.currentRevision === plugin.upstreamObservedCommit &&
    isSha40(observation.reviewRevision) &&
    allSources.every((s) => s.revision === observation.reviewRevision) &&
    Number.isFinite(age) && age >= 0 && age <= maxAgeDays * DAY_MS;
  if (!identityOk) {
    return { eligible: false, status: "source-unavailable", reason: "Current source evidence could not be revalidated; last-known review is retained for research." };
  }
  if (policy.requireHealthPassed && plugin.upstreamCheckStatus !== "passed") {
    return { eligible: false, status: "source-unavailable", reason: "Plugin does not report a passed marketplace health check." };
  }
  const compat = normalizeCompatibility(plugin);
  if (policy.omarchyCompat && compat.status !== "ready") {
    return { eligible: false, status: "source-unavailable", reason: "Plugin does not have ready Omarchy compatibility status." };
  }

  const sensitiveChanges = Array.isArray(observation.sensitiveChanges) ? observation.sensitiveChanges : null;
  const profileCitation = observation.profileCitations;
  const installCitation = installationSource ? observation.installationCitation : null;
  const assignmentCitation = observation.assignments?.[typeId];
  if (!sensitiveChanges || !citationCoversSources(profileCitation, profileSources) ||
      (installationSource && !citationCoversSources(installCitation, [installationSource])) ||
      !citationCoversSources(assignmentCitation, assignmentSources)) {
    return { eligible: false, status: "source-unavailable", reason: "Incomplete source observation coverage for reviewed citations." };
  }

  const allCitationsUnchanged = profileCitation.unchanged === true &&
    (!installationSource || installCitation.unchanged === true) &&
    assignmentCitation.unchanged === true;

  // Validate review and profile dates against evaluation time so future-dated or invalid
  // reviews fail closed identically across ranking, snapshot validation, and recovery urgency.
  const reviewMs = Date.parse(reviewReviewedAt);
  const profileMs = Date.parse(profileReviewedAt);
  if (!Number.isFinite(reviewMs) || !Number.isFinite(profileMs) || reviewMs > now.getTime() || profileMs > now.getTime()) {
    return { eligible: false, status: "source-unavailable", reason: "Review or profile date is missing, invalid, or later than the observation." };
  }

  // Validate observation structural consistency up front before ANY qualifying branch
  // (current, revalidated-non-material, or recheck-pending).
  const validFingerprints = isHex64(observation.baselineImplementationFingerprint) &&
    isHex64(observation.currentImplementationFingerprint);
  if (!validFingerprints) {
    return { eligible: false, status: "source-unavailable", reason: "Source evidence observation is missing valid implementation fingerprints." };
  }
  const isStringList = (list) => Array.isArray(list) && list.every((item) => typeof item === "string" && item.length > 0);
  const nonManifestImplChanges = isStringList(observation.nonManifestImplementationChanges) ? observation.nonManifestImplementationChanges : null;
  const manifestNonVersionKeys = isStringList(observation.manifestNonVersionKeys) ? observation.manifestNonVersionKeys : null;
  const docMediaChanges = isStringList(observation.docMediaChanges) ? observation.docMediaChanges : null;
  if (!isStringList(sensitiveChanges) || !nonManifestImplChanges || !manifestNonVersionKeys || !docMediaChanges ||
      typeof observation.implementationChanged !== "boolean" ||
      typeof observation.manifestChanged !== "boolean" ||
      typeof observation.manifestVersionOnly !== "boolean") {
    return { eligible: false, status: "source-unavailable", reason: "Incomplete source evidence diff fields." };
  }
  const expectedManifestPath = canonicalManifestPath(plugin);
  if (!isValidManifestPath(observation.manifestPath) || observation.manifestPath !== expectedManifestPath) {
    return { eligible: false, status: "source-unavailable", reason: "Observation manifestPath is missing, invalid, or disagrees with plugin canonical manifest path." };
  }
  const manifestPathName = expectedManifestPath;
  if (observation.recheck?.status === "checked") {
    if (!isValidManifestPath(observation.recheck.manifestPath) || observation.recheck.manifestPath !== manifestPathName) {
      return { eligible: false, status: "source-unavailable", reason: "Checked recheck manifestPath is missing, invalid, or disagrees with plugin canonical manifest path." };
    }
  } else if (observation.recheck?.manifestPath != null && observation.recheck.manifestPath !== manifestPathName) {
    return { eligible: false, status: "source-unavailable", reason: "Recheck manifestPath disagrees with plugin canonical manifest path." };
  }
  const installMode = plugin?.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null;
  if (observation.installMode != null && (!installMode || observation.installMode !== installMode)) {
    return { eligible: false, status: "stale-source", reason: "Plugin installation mode changed after evidence capture." };
  }

  // Re-verify recorded file classifications against the evaluator's own allowlist so
  // sensitive files cannot masquerade inside nonManifestImplementationChanges or docMediaChanges.
  const sensitiveSet = new Set(sensitiveChanges);
  const docMediaSet = new Set(docMediaChanges);
  for (const filePath of nonManifestImplChanges) {
    if (sensitiveSet.has(filePath) || docMediaSet.has(filePath) || filePath === manifestPathName ||
        isSensitivePath(filePath, { manifestPath: manifestPathName }) ||
        isPlainUncitedSafeAsset({ path: filePath, mode: "100644", type: "blob" })) {
      return { eligible: false, status: "source-unavailable", reason: `Contradictory file classification in nonManifestImplementationChanges (${filePath}).` };
    }
  }
  for (const filePath of docMediaChanges) {
    if (sensitiveSet.has(filePath) || filePath === manifestPathName ||
        isSensitivePath(filePath, { manifestPath: manifestPathName }) ||
        !isPlainUncitedSafeAsset({ path: filePath, mode: "100644", type: "blob" })) {
      return { eligible: false, status: "source-unavailable", reason: `Contradictory file classification in docMediaChanges (${filePath}).` };
    }
  }
  if (observation.reviewRevision === observation.currentRevision &&
      (sensitiveChanges.length > 0 || nonManifestImplChanges.length > 0 || docMediaChanges.length > 0 || observation.manifestChanged)) {
    return { eligible: false, status: "source-unavailable", reason: "Contradictory file diffs recorded for identical review and current revisions." };
  }
  const changedPaths = new Set([
    ...sensitiveChanges,
    ...nonManifestImplChanges,
    ...docMediaChanges,
    ...(observation.manifestChanged ? [manifestPathName] : [])
  ]);
  for (const group of [profileCitation, ...(installationSource ? [installCitation] : []), assignmentCitation]) {
    if (group.unchanged === true && group.paths.some((filePath) => changedPaths.has(filePath))) {
      return { eligible: false, status: "source-unavailable", reason: "Citation group claims unchanged despite matching a recorded file diff." };
    }
  }

  const fingerprintsMatch = observation.baselineImplementationFingerprint === observation.currentImplementationFingerprint;
  const implActuallyChanged = sensitiveChanges.length > 0 || observation.manifestChanged || nonManifestImplChanges.length > 0;
  if (observation.implementationChanged !== implActuallyChanged) {
    return { eligible: false, status: "source-unavailable", reason: "Contradictory implementation change record in source observation." };
  }
  if (!observation.implementationChanged && !fingerprintsMatch) {
    return { eligible: false, status: "source-unavailable", reason: "Implementation fingerprints disagree despite no recorded implementation changes." };
  }
  if (observation.implementationChanged && fingerprintsMatch) {
    return { eligible: false, status: "source-unavailable", reason: "Implementation fingerprints match despite recorded implementation changes." };
  }
  if (observation.manifestVersionOnly &&
      (!observation.manifestChanged || sensitiveChanges.length > 0 || nonManifestImplChanges.length > 0 || manifestNonVersionKeys.length > 0)) {
    return { eligible: false, status: "source-unavailable", reason: "Contradictory manifestVersionOnly record in source observation." };
  }
  if (!observation.manifestChanged) {
    if (manifestNonVersionKeys.length > 0 || observation.recheck?.versionOnly === true ||
        (Array.isArray(observation.recheck?.nonVersionKeys) && observation.recheck.nonVersionKeys.length > 0)) {
      return { eligible: false, status: "source-unavailable", reason: "Contradictory manifest metadata despite unchanged manifest." };
    }
  }
  const recheckNonVersionKeys = observation.recheck?.nonVersionKeys;
  if (recheckNonVersionKeys != null && (!isStringList(recheckNonVersionKeys) || !canonicalJsonEqual(recheckNonVersionKeys, manifestNonVersionKeys))) {
    return { eligible: false, status: "source-unavailable", reason: "Contradictory manifest nonVersionKeys between observation and recheck." };
  }
  const graceKeys = policy.recheckGrace?.manifestKeys ?? ["entryPoints", "kinds"];
  const manifestInvalid = manifestNonVersionKeys.includes("manifest.json") || manifestNonVersionKeys.includes(manifestPathName);
  const graceKeysTouchedInManifest = manifestInvalid || graceKeys.some((key) => manifestNonVersionKeys.includes(key));
  if (observation.recheck?.status === "checked") {
    if (!isStringList(observation.recheck.manifestChanges)) {
      return { eligible: false, status: "source-unavailable", reason: "Malformed manifestChanges list in source recheck." };
    }
    if (observation.manifestChanged && !sensitiveSet.has(manifestPathName)) {
      if (typeof observation.recheck.versionOnly !== "boolean" || !isStringList(observation.recheck.nonVersionKeys)) {
        return { eligible: false, status: "source-unavailable", reason: "Incomplete manifest diff proof in checked source recheck." };
      }
      if (observation.recheck.versionOnly !== (manifestNonVersionKeys.length === 0)) {
        return { eligible: false, status: "source-unavailable", reason: "Contradictory manifest versionOnly flag versus manifestNonVersionKeys." };
      }
      const expectedManifestVersionOnly = observation.recheck.versionOnly && sensitiveChanges.length === 0 && nonManifestImplChanges.length === 0;
      if (observation.manifestVersionOnly !== expectedManifestVersionOnly) {
        return { eligible: false, status: "source-unavailable", reason: "Contradictory manifestVersionOnly flag relative to manifest and implementation diffs." };
      }
    }
    const missingFromRecheck = graceKeys.filter((key) => manifestNonVersionKeys.includes(key) && !observation.recheck.manifestChanges.includes(key));
    const missingInvalidMarker = manifestInvalid && !observation.recheck.manifestChanges.includes("manifest.json") && !observation.recheck.manifestChanges.includes(manifestPathName);
    const unexpectedGraceKey = !manifestInvalid && observation.recheck.manifestChanges.some((key) => graceKeys.includes(key) && !manifestNonVersionKeys.includes(key));
    if (missingFromRecheck.length > 0 || missingInvalidMarker || unexpectedGraceKey) {
      return { eligible: false, status: "source-unavailable", reason: "Contradictory manifest recheck record disagrees with manifestNonVersionKeys." };
    }
  } else if (observation.manifestVersionOnly) {
    return { eligible: false, status: "source-unavailable", reason: "Unchecked manifest recheck cannot claim manifestVersionOnly." };
  }

  // Exact reviewed commit with zero relevant, sensitive, or cited changes.
  if (observation.reviewRevision === observation.currentRevision &&
      observation.implementationChanged === false &&
      sensitiveChanges.length === 0 &&
      allCitationsUnchanged &&
      fingerprintsMatch) {
    return { eligible: true, evidenceStatus: metadataChanged ? "metadata-reconciliation" : "current", recheckSince: null, auditDue: false };
  }

  // Mechanically provable non-material commit change (must be a distinct commit with valid fingerprints):
  // (a) identical non-doc/non-media/sensitive implementation tree with matching fingerprints and unchanged citations, OR
  // (b) canonical manifestPath version-only patch with verified empty non-version/non-manifest implementation diffs.
  const manifestVersionOnlyVerified = observation.manifestVersionOnly === true &&
    observation.manifestChanged === true &&
    manifestNonVersionKeys.length === 0 &&
    nonManifestImplChanges.length === 0 &&
    observation.recheck?.status === "checked" &&
    Array.isArray(observation.recheck?.manifestChanges) && observation.recheck.manifestChanges.length === 0;
  const nonMaterial = observation.reviewRevision !== observation.currentRevision &&
    sensitiveChanges.length === 0 &&
    allCitationsUnchanged &&
    ((observation.implementationChanged === false && fingerprintsMatch) || manifestVersionOnlyVerified);
  if (nonMaterial) {
    const reviewAgeDays = Math.max(0, (now.getTime() - Date.parse(reviewReviewedAt)) / DAY_MS);
    const profileAgeDays = Math.max(0, (now.getTime() - Date.parse(profileReviewedAt)) / DAY_MS);
    const editorialAgeDays = Math.max(reviewAgeDays, profileAgeDays);
    const maxAuditDays = policy.nonMaterialAuditMaxDays ?? 90;
    const queueAuditDays = policy.nonMaterialAuditQueueDays ?? 60;
    if (!Number.isFinite(editorialAgeDays) || editorialAgeDays >= maxAuditDays) {
      return { eligible: false, status: "stale-source", reason: `Non-material auto-revalidation reached its ${maxAuditDays}-day editorial audit ceiling; re-review at the current commit.` };
    }
    return {
      eligible: true,
      evidenceStatus: metadataChanged ? "metadata-reconciliation" : "revalidated-non-material",
      recheckSince: null,
      auditDue: editorialAgeDays >= queueAuditDays
    };
  }

  // Shared profile / manual install citation failure cannot bypass via grace if passages broke.
  const allPassagesSurviveUniquely = profileCitation.passagesPresent === true && profileCitation.uniqueMatch === true &&
    (!installationSource || (installCitation.passagesPresent === true && installCitation.uniqueMatch === true)) &&
    assignmentCitation.passagesPresent === true && assignmentCitation.uniqueMatch === true;

  const manifestGraceOk = observation.recheck?.status === "checked" &&
    Array.isArray(observation.recheck.manifestChanges) && observation.recheck.manifestChanges.length === 0 &&
    !graceKeysTouchedInManifest;
  const graceAllowed = Boolean(policy.recheckGrace) &&
    previousPick &&
    !metadataChanged &&
    Boolean(graceSince) &&
    Number.isFinite(Date.parse(graceSince)) &&
    publicationWeeksBetween(graceSince, now) < policy.recheckGrace.publications &&
    sensitiveChanges.length === 0 &&
    observation.ownerChanged !== true &&
    plugin.upstreamCheckStatus === "passed" &&
    compat.status === "ready" &&
    pluginVerificationCoverage(plugin) !== "unverified" &&
    (observation.installMode == null || observation.installMode === installMode) &&
    manifestGraceOk &&
    allPassagesSurviveUniquely;

  if (graceAllowed) {
    return { eligible: true, evidenceStatus: "recheck-pending", recheckSince: graceSince, auditDue: false };
  }

  if (sensitiveChanges.length > 0) {
    return { eligible: false, status: "stale-source", reason: `Sensitive repository files changed after review (${sensitiveChanges.slice(0, 3).join(", ")}).` };
  }
  if (!profileCitation.unchanged || (installationSource && !installCitation.unchanged)) {
    return { eligible: false, status: "stale-source", reason: "Shared requirements or installation documentation changed after review." };
  }
  return { eligible: false, status: "stale-source", reason: "Relevant source or supporting documentation changed after review." };
}

// Read-only repository observation. Every result, including failure, travels with
// replay inputs. Only the final weekly publication persists a ranking decision.
// `version === 1` preserves exact Methodology 1.3.0-1.5.0 observations;
// `version === 2` records per-assignment citations, sensitive-file diffs, and
// canonical manifest version-only checks for Methodology 2.0.0+.
export async function captureEvidence({ catalog, taskReviews, pluginProfiles, taxonomy = null, registry = null, now = new Date(), fetchImpl = fetch, token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN, concurrency = 6, recheck = null, version = 1 }) {
  validateProfiles(pluginProfiles);
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const groups = new Map();
  const assignmentsByPlugin = new Map();
  const reviewDatesByPlugin = new Map();
  const expected = new Set();
  const contracts = new Map((taxonomy?.types ?? []).map((type) => [type.id, type.contract?.version]));
  for (const review of taskReviews.assignments) if (review.decision === "qualified" && review.provenance === "repository-evidence") {
    if (taxonomy && contracts.get(review.typeId) !== review.contractVersion) continue;
    // Count prerequisites/revision failures too: losing all profiles must not
    // turn a failed observation run into a successfully published empty set.
    if (byId.has(review.pluginId)) expected.add(review.pluginId);
    // One plugin observation follows its shared requirements review. An older
    // category review cannot poison newer reviews for the same plugin; it will
    // independently fail the revision match in observationCurrent / evaluateSourceObservation.
    const revision = pluginProfiles.plugins[review.pluginId]?.sources?.[0]?.revision;
    const sources = reviewSources(review);
    if (revision && sources.every((source) => source.revision === revision)) {
      groups.set(review.pluginId, [...(groups.get(review.pluginId) ?? []), ...sources]);
      if (!assignmentsByPlugin.has(review.pluginId)) assignmentsByPlugin.set(review.pluginId, new Map());
      assignmentsByPlugin.get(review.pluginId).set(review.typeId, sources);
      if (!reviewDatesByPlugin.has(review.pluginId)) reviewDatesByPlugin.set(review.pluginId, []);
      reviewDatesByPlugin.get(review.pluginId).push(review.reviewedAt);
    }
  }
  const cache = new Map();
  const tree = (repo, sha) => { const key = `${repositoryKey(repo)}/${sha}`; if (!cache.has(key)) cache.set(key, githubTree(repo, sha, fetchImpl, token)); return cache.get(key); };
  const plugins = {};
  let attempted = 0, completed = 0;
  const pending = [...groups];
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
    while (pending.length) {
      const [id, citations] = pending.shift();
      const plugin = byId.get(id); const profile = pluginProfiles.plugins[id];
      const installSources = profile?.installationSource ? [profile.installationSource] : [];
      const sources = [...citations, ...(profile?.sources ?? []), ...installSources];
      const base = {
        ...(version >= 2 ? { schemaVersion: 2 } : {}),
        repository: plugin?.repo ?? null,
        reviewRevision: sources[0]?.revision ?? null,
        currentRevision: plugin?.upstreamObservedCommit ?? null,
        checkedAt: now.toISOString(),
        evidencePaths: [...new Set(sources.map((s) => s.path))].sort()
      };
      if (plugin) attempted += 1;
      try {
        if (!plugin || profile?.requirementsStatus !== "reviewed" || !sources.length) throw new Error("Missing or inconsistent review and requirement sources");
        const sameRev = sources.every((s) => s.revision === base.reviewRevision);
        const citedRepo = (() => {
          try {
            const parts = new URL(sources[0].url).pathname.split("/").filter(Boolean);
            return parts.length >= 2 ? `https://github.com/${parts[0]}/${parts[1]}` : null;
          } catch { return null; }
        })();
        const allPinnedOnCitedRepo = sameRev && Boolean(citedRepo) && sources.every((s) => pinnedSource(s, citedRepo));
        const allPinnedOnCurrentRepo = sameRev && sources.every((s) => pinnedSource(s, plugin.repo));
        const reviewDates = [profile.reviewedAt, ...(reviewDatesByPlugin.get(id) ?? [])];
        const parsedDates = reviewDates.map((d) => Date.parse(d));
        const anyInvalidOrFutureDate = parsedDates.some((ms) => !Number.isFinite(ms) || ms > now.getTime());
        const migrationSince = anyInvalidOrFutureDate
          ? null
          : new Date(Math.min(...parsedDates)).toISOString();
        const migrationLedger = allPinnedOnCitedRepo
          ? resolveRegistryMigration({ pluginId: id, fromRepository: citedRepo, toRepository: plugin.repo, registry, since: migrationSince, now })
          : null;
        if (!allPinnedOnCurrentRepo || (migrationLedger && migrationLedger.status !== "none")) {
          // Check whether citations point to a Stage 4 migrated repository (including exact-name
          // round-trip transfers such as alice/tool -> bob/tool -> alice/tool after review).
          if (allPinnedOnCitedRepo && migrationLedger && (repositoryKey(citedRepo) !== repositoryKey(plugin.repo) || migrationLedger.status !== "none")) {
            const verified = migrationLedger.status === "verified-ledger"
              ? await verifyMigrationWithGitHub(migrationLedger, { reviewRevision: base.reviewRevision, currentRevision: base.currentRevision, now, fetchImpl, token })
              : { verified: false, reason: migrationLedger.reason, checkedAt: now.toISOString() };
            // Migrated repos require explicit editorial repinning (and full trust review on transfers).
            plugins[id] = {
              ...base,
              status: verified.verified ? "migration-pending" : "unavailable",
              reason: verified.verified
                ? (verified.ownerChanged ? "Cross-owner repository transfer verified; trust and requirements review required." : "Same-owner repository rename verified; editorial citation repin required.")
                : `Repository migration check failed (${verified.reason})`,
              migration: verified
            };
            if (verified.verified) completed += 1;
            continue;
          }
          throw new Error("Missing or inconsistent review and requirement sources");
        }
        const [before, after] = await Promise.all([tree(plugin.repo, base.reviewRevision), tree(plugin.repo, base.currentRevision)]);

        if (version < 2) {
          const baselineFingerprint = relevantTreeFingerprint(before, base.evidencePaths);
          const currentFingerprint = relevantTreeFingerprint(after, base.evidencePaths);
          plugins[id] = { ...base, baselineFingerprint, currentFingerprint, status: baselineFingerprint === currentFingerprint ? "current" : "changed" };
          if (recheck && plugins[id].status === "changed") plugins[id].recheck = await recheckEvidence(plugin, sources, base.reviewRevision, base.currentRevision, recheck.manifestKeys, fetchImpl);
          completed += 1;
          continue;
        }

        // Schema v2 observation: full tree diff, sensitive-file detector before doc exclusions,
        // canonical manifestPath diff, shared profile/install citations, and per-assignment citations.
        const manifestPath = canonicalManifestPath(plugin);
        const diff = diffTrees(before, after, { manifestPath });
        const baselineImplementationFingerprint = implementationFingerprint(before);
        const currentImplementationFingerprint = implementationFingerprint(after);
        const graceKeys = recheck?.manifestKeys ?? ["entryPoints", "kinds"];

        let manifestVersionOnly = false;
        let manifestNonVersionKeys = [];
        const hasManifestBoth = diff.beforeMap.get(manifestPath)?.type === "blob" && diff.afterMap.get(manifestPath)?.type === "blob";
        let recheckManifest = hasManifestBoth
          ? { status: "checked", manifestPath, manifestChanges: [] }
          : { status: "checked", manifestPath, manifestChanges: [manifestPath] };
        if (diff.manifestChanged && diff.manifestSafeBlob) {
          try {
            const [beforeText, afterText] = await Promise.all([
              rawText(plugin.repo, base.reviewRevision, manifestPath, fetchImpl),
              rawText(plugin.repo, base.currentRevision, manifestPath, fetchImpl)
            ]);
            const beforeObj = beforeText == null ? null : JSON.parse(beforeText);
            const afterObj = afterText == null ? null : JSON.parse(afterText);
            const compared = compareManifestObjects(beforeObj, afterObj, graceKeys);
            manifestNonVersionKeys = compared.nonVersionKeys;
            manifestVersionOnly = compared.versionOnly && diff.sensitiveChanges.length === 0 && diff.nonManifestImplementationChanges.length === 0;
            recheckManifest = { status: "checked", manifestPath, manifestChanges: compared.graceKeyChanges, nonVersionKeys: compared.nonVersionKeys, versionOnly: compared.versionOnly };
          } catch (error) {
            recheckManifest = { status: "unavailable", manifestPath, reason: error.message };
          }
        } else if (diff.manifestChanged) {
          recheckManifest = { status: "checked", manifestPath, manifestChanges: [manifestPath] };
        }

        const bodyCache = new Map();
        const pluginAssignments = assignmentsByPlugin.get(id) ?? new Map();
        const sortedAssignments = [...pluginAssignments.entries()].sort(([a], [b]) => a.localeCompare(b));
        const groupUnchanged = (groupSources) => groupSources.every((source) => {
          const b = diff.beforeMap.get(source.path);
          const a = diff.afterMap.get(source.path);
          return b?.type === "blob" && a?.type === "blob" && b.sha === a.sha && b.mode === a.mode;
        });
        const anyGroupChanged = !groupUnchanged(profile.sources) ||
          (profile.installationSource ? !groupUnchanged([profile.installationSource]) : false) ||
          sortedAssignments.some(([, assignmentSources]) => !groupUnchanged(assignmentSources));
        const verifyPassages = base.reviewRevision !== base.currentRevision &&
          diff.sensitiveChanges.length === 0 &&
          (anyGroupChanged || (diff.implementationChanged && !manifestVersionOnly));

        const profileCitations = await inspectCitationGroup(profile.sources, diff.beforeMap, diff.afterMap, plugin.repo, base.currentRevision, bodyCache, fetchImpl, { verifyPassages });
        const installationCitation = profile.installationSource
          ? await inspectCitationGroup([profile.installationSource], diff.beforeMap, diff.afterMap, plugin.repo, base.currentRevision, bodyCache, fetchImpl, { verifyPassages })
          : null;
        const assignments = {};
        for (const [typeId, assignmentSources] of sortedAssignments) {
          assignments[typeId] = await inspectCitationGroup(assignmentSources, diff.beforeMap, diff.afterMap, plugin.repo, base.currentRevision, bodyCache, fetchImpl, { verifyPassages });
        }

        const anyAssignmentChanged = Object.values(assignments).some((entry) => !entry.unchanged);
        const sharedCitationsUnchanged = profileCitations.unchanged && (!installationCitation || installationCitation.unchanged);
        const exactCurrent = base.reviewRevision === base.currentRevision && !diff.implementationChanged && sharedCitationsUnchanged && !anyAssignmentChanged;
        const nonMaterialEligible = !exactCurrent && diff.sensitiveChanges.length === 0 && sharedCitationsUnchanged && !anyAssignmentChanged &&
          (!diff.implementationChanged || manifestVersionOnly);

        plugins[id] = {
          ...base,
          manifestPath,
          installMode: plugin?.installation?.mode ?? normalizeInstallation(plugin)?.mode ?? null,
          baselineImplementationFingerprint,
          currentImplementationFingerprint,
          implementationChanged: diff.implementationChanged,
          manifestChanged: diff.manifestChanged,
          manifestVersionOnly,
          manifestNonVersionKeys,
          sensitiveChanges: diff.sensitiveChanges,
          nonManifestImplementationChanges: diff.nonManifestImplementationChanges,
          docMediaChanges: diff.docMediaChanges,
          profileCitations,
          ...(installationCitation ? { installationCitation } : {}),
          assignments,
          recheck: recheckManifest,
          status: exactCurrent ? "current" : nonMaterialEligible ? "revalidated-non-material" : "changed"
        };
        completed += 1;
      } catch (error) { plugins[id] = { ...base, status: "unavailable", reason: error.message }; }
    }
  }));
  return {
    schemaVersion: version >= 2 ? 2 : 1,
    generatedAt: now.toISOString(),
    expected: expected.size,
    attempted,
    completed,
    plugins: Object.fromEntries(Object.entries(plugins).sort(([a], [b]) => a.localeCompare(b)))
  };
}
