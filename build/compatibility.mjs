const FULL_SHA = /^[a-f0-9]{40}$/i;

export const COMPAT_ISSUE_LABELS = Object.freeze({
  "qt612-unqualified-color": "Qt 6.12 unqualified Color.*",
  "legacy-bg-fg-color-key": "removed Color.bg / Color.fg",
  "third-party-service-restricted": "restricted serviceFor() lookup",
  "third-party-registry-restricted": "restricted pluginRegistry internal",
  "second-quickshell-process": "spawns second Quickshell"
});

function isoOrNull(value) {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function shaOrNull(value) {
  return typeof value === "string" && FULL_SHA.test(value.trim()) ? value.trim().toLowerCase() : null;
}

export function isSuiteListing(plugin) {
  return plugin?.repositoryLayout === "suite" || String(plugin?.kind ?? "").toLowerCase() === "suite";
}

export function isManualRootCandidate(plugin) {
  if (!plugin || typeof plugin !== "object") return false;
  if (plugin.sourceType === "builtin" || plugin.builtIn === true) return false;
  if (isSuiteListing(plugin)) return false;
  if (["retired", "delisted"].includes(String(plugin.status).toLowerCase())) return false;
  if (typeof plugin.repo !== "string" || !plugin.repo.startsWith("https://")) return false;
  const manifestPath = typeof plugin.manifestPath === "string" ? plugin.manifestPath.trim().replace(/^\.\//, "") : "";
  if (manifestPath && manifestPath !== "manifest.json") return false;
  return plugin.repositoryLayout === "root-plugin" && plugin.installAvailable === false;
}

export function compatibilityIssueLabel(code) {
  return COMPAT_ISSUE_LABELS[code] ?? String(code || "unknown issue");
}

// Explicit tri-state compatibility model derived from marketplace static QML observations.
// Absent or malformed upstream data is always "unchecked", never falsely promoted to "ready".
export function normalizeCompatibility(plugin, { observedAt = null } = {}) {
  const raw = plugin?.omarchyCompat;
  const revision = shaOrNull(plugin?.upstreamObservedCommit ?? plugin?.listingValidatedCommit);
  const checked = isoOrNull(observedAt);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (raw.status === "ready") {
      return {
        status: "ready",
        source: "marketplace",
        revision,
        observedAt: checked,
        issues: [],
        issueSummaries: [],
        scanVersion: null
      };
    }
    if (raw.status === "needs-fixes") {
      const issues = Array.isArray(raw.issues)
        ? [...new Set(raw.issues.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()))].sort()
        : [];
      return {
        status: "needs-fixes",
        source: "marketplace",
        revision,
        observedAt: checked,
        issues,
        issueSummaries: issues.map(compatibilityIssueLabel),
        scanVersion: null
      };
    }
  }
  return {
    status: "unchecked",
    source: "marketplace",
    revision,
    observedAt: checked,
    issues: [],
    issueSummaries: [],
    scanVersion: null
  };
}

// Discriminated installation descriptor supporting standard command installs and reviewed manual-setup root plugins.
export function normalizeInstallation(plugin, { instructionsUrl = null, requirements = null } = {}) {
  if (!plugin || typeof plugin !== "object") return null;
  if (plugin.installAvailable === true && typeof plugin.installCommand === "string" && plugin.installCommand.trim()) {
    return { mode: "command", command: plugin.installCommand.trim() };
  }
  if (isManualRootCandidate(plugin)) {
    return {
      mode: "manual",
      instructionsUrl: typeof instructionsUrl === "string" && instructionsUrl.startsWith("https://") ? instructionsUrl : null,
      note: typeof plugin.installNote === "string" && plugin.installNote.trim() ? plugin.installNote.trim() : null,
      ...(Array.isArray(requirements) ? { requirements } : {})
    };
  }
  return null;
}

export function candidateInstallMode(candidate) {
  if (candidate?.installation?.mode === "manual") return "manual";
  return "command";
}

const HASH_64 = /^[a-f0-9]{64}$/i;

// Affirmative permission predicate for rendering an install action (command copy or manual-setup link).
// Never exposes a command for unavailable, unknown, compatibility-unobserved, needs-fixes,
// revision-mismatched, unhashed manual, or grace-suppressed code.
export function canShowInstallControl(candidate, method = null) {
  if (!candidate) return false;
  const mode = candidateInstallMode(candidate);
  const hasAction = mode === "manual"
    ? typeof candidate.installation?.instructionsUrl === "string" && candidate.installation.instructionsUrl.startsWith("https://")
    : typeof candidate.installCommand === "string" && candidate.installCommand.trim().length > 0;
  if (!hasAction) return false;

  if (candidate.taskFit?.evidenceStatus === "recheck-pending") {
    return false;
  }

  if (mode === "manual") {
    const installSrc = candidate.taskFit?.installationSource;
    if (!installSrc || typeof installSrc.sha256 !== "string" || !HASH_64.test(installSrc.sha256)) return false;
    if (candidate.installation?.instructionsUrl !== installSrc.url) return false;
  }

  const observation = candidate.availability;
  if (!observation) return false;
  if (observation.status !== "available") return false;
  if (observation.compatibility?.status !== "ready") return false;
  if (observation.installationMode && observation.installationMode !== mode) return false;

  const acceptedRevision = shaOrNull(candidate.upstreamObservedCommit)
    ?? shaOrNull(candidate.taskFit?.evidenceObservation?.currentRevision)
    ?? shaOrNull(candidate.taskFit?.source?.revision)
    ?? shaOrNull(candidate.taskFit?.sources?.[0]?.revision);
  const observedCommit = shaOrNull(observation.observedCommit);
  if (acceptedRevision) {
    if (observedCommit !== acceptedRevision) return false;
  } else if (method?.eligibility?.repositoryEvidence && !observedCommit) {
    return false;
  }
  return true;
}
