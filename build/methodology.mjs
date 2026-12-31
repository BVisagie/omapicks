// Every published snapshot names the methodology that produced it, and pages rendered from that
// snapshot must keep describing those rules even after newer scoring code merges. A definition is
// therefore immutable once any snapshot uses it: add a new version instead of editing an old one.

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// Snapshots written before methodology versions were recorded used these rules.
export const LEGACY_METHODOLOGY_VERSION = "1.0.0";

const DEFINITIONS = [
  {
    version: "1.0.0",
    // Incumbent selection: a challenger must score strictly more than 10% above an available incumbent.
    hysteresis: 0.1,
    // Evidence damping: copies + hearts + min(views * viewWeight, viewCap) against priorStrength.
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    // Count signals: log1p, then a within-type percentile blended with a scale capped at the 95th percentile.
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    freshness: { halfLifeDays: 180, shippingBonus: null },
    // "status": full credit only for verificationStatus === "verified".
    verification: { rule: "status" },
    installRate: null,
    // Installable listings with an HTTPS repository; retired/delisted status values are excluded.
    eligibility: { upstreamHealth: false },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.08, freshness: 0.13, verified: 0.05 }
  },
  {
    // Parameters chosen from the fixed-input comparison in docs/methodology-1.1.0.md.
    version: "1.1.0",
    hysteresis: 0.1,
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    // The proposed shipping bonus was evaluated and deferred; freshness stays push-based.
    freshness: { halfLifeDays: 180, shippingBonus: null },
    // "coverage": snapshot-verified 1, update-unverified partial credit, anything else 0.
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    // Wilson 95% lower bound of copies per detail view; unrated below 20 views.
    installRate: { minimumViews: 20, z: 1.96 },
    // Also excluded immediately: listings whose latest marketplace check failed or could not reach
    // the repository. Absent check results (older feeds) are not treated as failures.
    eligibility: { upstreamHealth: true },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.03, installRateLowerBound: 0.05, freshness: 0.13, verified: 0.05 }
  },
  {
    // Source-backed task qualification precedes scoring. Weekly snapshots provide stability.
    version: "1.2.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    freshness: { halfLifeDays: 180, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: { upstreamHealth: true, reviewedTaskEvidence: true },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.03, installRateLowerBound: 0.05, freshness: 0.13, verified: 0.05 }
  },
  {
    version: "1.3.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    freshness: { halfLifeDays: 180, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: { upstreamHealth: true, reviewedTaskEvidence: true, repositoryEvidence: true, sourceMaxAgeDays: 8 },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.03, installRateLowerBound: 0.05, freshness: 0.13, verified: 0.05 }
  },
  {
    // Task contracts specify a shared action, target and minimum completed outcome.
    // This is a qualification migration; popularity weights and evidence gates stay fixed.
    version: "1.4.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    freshness: { halfLifeDays: 180, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: { upstreamHealth: true, reviewedTaskEvidence: true, repositoryEvidence: true, sourceMaxAgeDays: 8, taskCoherence: true },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.03, installRateLowerBound: 0.05, freshness: 0.13, verified: 0.05 }
  },
  {
    // A previous pick whose repository changed keeps its place for up to `publications`
    // weekly publications while every cited passage still appears at the new commit and
    // its manifest's entryPoints and kinds are unchanged. It is labelled and queued for
    // re-check. Scores, contracts and every other gate are unchanged from 1.4.0.
    version: "1.5.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0.05, viewCap: 50 },
    normalization: { percentileShare: 0.7, scaleQuantile: 0.95 },
    freshness: { halfLifeDays: 180, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: { upstreamHealth: true, reviewedTaskEvidence: true, repositoryEvidence: true, sourceMaxAgeDays: 8, taskCoherence: true,
      recheckGrace: { publications: 2, manifestKeys: ["entryPoints", "kinds"] } },
    weights: { copies: 0.36, hearts: 0.2, stars: 0.18, views: 0.03, installRateLowerBound: 0.05, freshness: 0.13, verified: 0.05 }
  },
  {
    // Compatibility-gated, quality-led scoring with global p99 anchoring, zero-preserving
    // damping, 90-day push+ship freshness, manual-root installation support, schema v2
    // source evidence with non-material auto-revalidation and cumulative grace, and up to
    // three displayed weekly picks. Parameters validated via fixed-input ablation in
    // docs/methodology-2.0.0.md.
    version: "2.0.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0, viewCap: 0 },
    scoring: {
      model: "v2",
      scaleQuantile: 0.99,
      globalRankShare: 0.2,
      localBlend: { maxWeight: 0.25, minCohort: 3, span: 20 },
      damping: { hearts: 2, stars: 2, copies: 5 },
      manualPriorK: 5,
      unratedRatePriorFactor: 0.25,
      secondaryFocusFactor: 0.95
    },
    normalization: { percentileShare: 0.2, scaleQuantile: 0.99 },
    freshness: { halfLifeDays: 90, shippingShare: 0.2, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: {
      upstreamHealth: true,
      requireHealthPassed: true,
      omarchyCompat: true,
      allowManualRoot: true,
      reviewedTaskEvidence: true,
      repositoryEvidence: true,
      evidenceV2: true,
      sourceMaxAgeDays: 8,
      nonMaterialAuditQueueDays: 60,
      nonMaterialAuditMaxDays: 90,
      taskCoherence: true,
      suppressInstallInGrace: true,
      recheckGrace: { publications: 2, manifestKeys: ["entryPoints", "kinds"] }
    },
    selection: { displayedPicks: 3 },
    weights: {
      hearts: 0.32,
      freshness: 0.22,
      copies: 0.18,
      stars: 0.13,
      verified: 0.08,
      installRateLowerBound: 0.07
    }
  },
  {
    // Narrows Network Traffic (network-diagnostics) to this computer's local network
    // interfaces (contract v2), treating remote router and firewall appliance monitors
    // as related tools. Scoring, weights, freshness, compatibility gates, source evidence
    // and selection rules are unchanged from 2.0.0. See docs/methodology-2.1.0.md.
    version: "2.1.0",
    hysteresis: 0,
    priorStrength: 12,
    evidence: { viewWeight: 0, viewCap: 0 },
    scoring: {
      model: "v2",
      scaleQuantile: 0.99,
      globalRankShare: 0.2,
      localBlend: { maxWeight: 0.25, minCohort: 3, span: 20 },
      damping: { hearts: 2, stars: 2, copies: 5 },
      manualPriorK: 5,
      unratedRatePriorFactor: 0.25,
      secondaryFocusFactor: 0.95
    },
    normalization: { percentileShare: 0.2, scaleQuantile: 0.99 },
    freshness: { halfLifeDays: 90, shippingShare: 0.2, shippingBonus: null },
    verification: { rule: "coverage", updateUnverifiedCredit: 0.6 },
    installRate: { minimumViews: 20, z: 1.96 },
    eligibility: {
      upstreamHealth: true,
      requireHealthPassed: true,
      omarchyCompat: true,
      allowManualRoot: true,
      reviewedTaskEvidence: true,
      repositoryEvidence: true,
      evidenceV2: true,
      sourceMaxAgeDays: 8,
      nonMaterialAuditQueueDays: 60,
      nonMaterialAuditMaxDays: 90,
      taskCoherence: true,
      suppressInstallInGrace: true,
      recheckGrace: { publications: 2, manifestKeys: ["entryPoints", "kinds"] }
    },
    selection: { displayedPicks: 3 },
    weights: {
      hearts: 0.32,
      freshness: 0.22,
      copies: 0.18,
      stars: 0.13,
      verified: 0.08,
      installRateLowerBound: 0.07
    }
  }
];

const REGISTRY = new Map(DEFINITIONS.map((definition) => [definition.version, deepFreeze(definition)]));

export const CURRENT_METHODOLOGY_VERSION = "2.1.0";

export function methodologyVersions() {
  return [...REGISTRY.keys()];
}

export function methodologyFor(version = LEGACY_METHODOLOGY_VERSION) {
  const key = version ?? LEGACY_METHODOLOGY_VERSION;
  const definition = REGISTRY.get(key);
  if (!definition) {
    throw new Error(
      `Unknown methodology version ${JSON.stringify(key)}; add its immutable definition to build/methodology.mjs`
    );
  }
  return definition;
}

// The methodology a published snapshot was calculated with, never the newest code's constants.
export function snapshotMethodology(snapshot) {
  return methodologyFor(snapshot?.methodologyVersion ?? LEGACY_METHODOLOGY_VERSION);
}

// Frozen baseline alias for offline ablation tooling.
export const EXPERIMENTAL_2_0_0_BASELINE = REGISTRY.get("2.0.0");

// Research variants for offline comparisons. They are never registered, so no snapshot can use them.
export function deriveMethodology(base, overrides, label) {
  const merged = structuredClone(base);
  for (const [key, value] of Object.entries(overrides)) {
    merged[key] = value && typeof value === "object" && !Array.isArray(value) && merged[key] && typeof merged[key] === "object"
      ? { ...merged[key], ...value }
      : value;
  }
  for (const [metric, weight] of Object.entries(merged.weights)) {
    if (weight === undefined || weight === null) delete merged.weights[metric];
  }
  const weights = Object.values(merged.weights);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0) || Math.abs(total - 1) > 1e-9) {
    throw new Error(`Methodology variant ${label} weights must be non-negative and sum to 1 (got ${total})`);
  }
  merged.version = `${base.version}+${label}`;
  return deepFreeze(merged);
}
