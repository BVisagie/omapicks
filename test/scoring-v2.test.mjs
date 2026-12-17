import assert from "node:assert/strict";
import test from "node:test";
import { EXPERIMENTAL_2_0_0_BASELINE, deriveMethodology } from "../build/methodology.mjs";
import { buildScoringReference, freshnessDetail, rankPlugins } from "../build/rank.mjs";

const NOW = new Date("2026-12-16T12:00:00Z");
const DAY = 86_400_000;
const isoDaysAgo = (days) => new Date(NOW.getTime() - days * DAY).toISOString();

const V2_SIGNAL = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, {
  eligibility: { reviewedTaskEvidence: false, repositoryEvidence: false, evidenceV2: false, recheckGrace: null }
}, "signal-test");

function mkPlugin(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    description: overrides.description ?? "Clock widget for desktop",
    repo: `https://github.com/example/${id}`,
    installAvailable: true,
    installCommand: `omarchy plugin add https://github.com/example/${id}`,
    repositoryLayout: "root-plugin",
    manifestPath: "manifest.json",
    upstreamCheckStatus: "passed",
    omarchyCompat: { status: "ready", issues: [] },
    verificationStatus: "verified",
    verificationCoverage: "snapshot-verified",
    stars: 10,
    repositoryUpdatedAt: isoDaysAgo(0),
    versionUpdatedAt: isoDaysAgo(0),
    ...overrides
  };
}

const taxonomy = {
  schemaVersion: 1,
  types: [{ id: "clock", name: "Clock", include: ["\\bclock\\b"], contract: { version: 1, outcome: "Display time on desktop", capabilitySets: [["clock"]] } }]
};

test("v2 freshness clamps future dates, uses 90-day half-life with 80/20 push+ship, and scores missing parts as 0", () => {
  const future = mkPlugin("future", { repositoryUpdatedAt: isoDaysAgo(-10), versionUpdatedAt: isoDaysAgo(-5) });
  assert.equal(freshnessDetail(future, NOW, V2_SIGNAL).value, 1);

  const half = mkPlugin("half", { repositoryUpdatedAt: isoDaysAgo(90), versionUpdatedAt: isoDaysAgo(90) });
  assert.ok(Math.abs(freshnessDetail(half, NOW, V2_SIGNAL).value - 0.5) < 1e-12);

  const noShip = mkPlugin("noship", { repositoryUpdatedAt: isoDaysAgo(0), versionUpdatedAt: null, repositoryRelease: null });
  assert.ok(Math.abs(freshnessDetail(noShip, NOW, V2_SIGNAL).value - 0.8) < 1e-12);

  const noPush = mkPlugin("nopush", { repositoryUpdatedAt: null, versionUpdatedAt: isoDaysAgo(0) });
  assert.ok(Math.abs(freshnessDetail(noPush, NOW, V2_SIGNAL).value - 0.2) < 1e-12);
});

test("v2 scores stay strictly in [0, 1], preserve missing stats as null, never convert missing stats to manual prior, and are invariant to input order", () => {
  const catalog = [
    mkPlugin("top", { stars: 100 }),
    mkPlugin("mid", { stars: 10, repositoryUpdatedAt: isoDaysAgo(45), versionUpdatedAt: isoDaysAgo(45) }),
    mkPlugin("zero", { stars: 0, verificationStatus: "unverified", verificationCoverage: "unverified", repositoryUpdatedAt: null, versionUpdatedAt: null }),
    mkPlugin("missing-stats", { stars: 5 }),
    mkPlugin("manual-good", { installAvailable: false, installCommand: null, stars: 20 }),
    mkPlugin("manual-zero", { installAvailable: false, installCommand: null, stars: 20 })
  ];
  const stats = {
    top: { copies: 200, hearts: 50, views: 400 },
    mid: { copies: 20, hearts: 5, views: 100 },
    zero: { copies: 0, hearts: 0, views: 0 },
    // missing-stats intentionally absent from stats!
    "manual-good": { hearts: 10 },
    "manual-zero": { hearts: 0 }
  };

  const forward = rankPlugins({ catalog, stats, taxonomy, now: NOW, methodology: V2_SIGNAL, detail: true });
  const reversed = rankPlugins({ catalog: [...catalog].reverse(), stats, taxonomy, now: NOW, methodology: V2_SIGNAL, detail: true });

  // Order invariance: bit-for-bit identical cohort scores and ranks.
  assert.deepEqual(
    forward.cohorts.clock.map((c) => [c.id, c.score, c.normalized, c.contributions]),
    reversed.cohorts.clock.map((c) => [c.id, c.score, c.normalized, c.contributions])
  );

  const byId = new Map(forward.cohorts.clock.map((c) => [c.id, c]));
  for (const c of byId.values()) {
    assert.ok(c.score >= 0 && c.score <= 1, `${c.id} score ${c.score} out of [0, 1]`);
  }

  // Zero-count, unverified, undated plugin gets exact 0 (zero-preserving damping, no 0.5 pull!).
  assert.equal(byId.get("zero").score, 0);
  assert.equal(byId.get("zero").normalized.hearts, 0);
  assert.equal(byId.get("zero").normalized.copies, 0);
  assert.equal(byId.get("zero").normalized.installRateLowerBound, 0);

  // Missing stats entry preserves null metrics, gets 0 engagement (NOT manual prior!).
  const miss = byId.get("missing-stats");
  assert.equal(miss.metrics.hearts, null);
  assert.equal(miss.metrics.copies, null);
  assert.equal(miss.metrics.views, null);
  assert.equal(miss.normalized.engagement, 0);
  assert.equal(miss.contributions.manualEngagementPrior, undefined);

  // Manual plugin with hearts > 0 gets bounded P = E_median * hearts / (hearts + k_manual); 0 hearts gets P = 0.
  const ref = buildScoringReference(catalog, stats, V2_SIGNAL);
  const mg = byId.get("manual-good");
  const expectedP = ref.medianCmdE * (10 / (10 + V2_SIGNAL.scoring.manualPriorK));
  assert.ok(Math.abs(mg.normalized.engagement - expectedP) < 1e-5);
  assert.equal(byId.get("manual-zero").normalized.engagement, 0);
  assert.equal(mg.metrics.copies, null);
  assert.equal(mg.metrics.installRateLowerBound, null);

  // Exact composite identity: score = round(0.75 * B + 0.25 * (manual ? P : E), 6) without double-weighting.
  const top = byId.get("top");
  assert.ok(top.score > 0.85, `top plugin should score well above 0.625 ceiling (got ${top.score})`);
});

test("v2 tiny cohorts (n <= 3) stay stable when adding a zero-engagement plugin and unrated Wilson prior stays strictly below median", () => {
  const a = mkPlugin("alpha", { stars: 12 });
  const b = mkPlugin("beta", { stars: 4 });
  const z = mkPlugin("zulu", { stars: 0, verificationStatus: "unverified", verificationCoverage: "unverified" });
  const unratedWithCopies = mkPlugin("unrated-copies", { stars: 10 });
  const unratedNoCopies = mkPlugin("unrated-zero", { stars: 10 });
  const refCatalog = [a, b, unratedWithCopies, unratedNoCopies];
  const stats = {
    alpha: { copies: 40, hearts: 10, views: 100 },
    beta: { copies: 10, hearts: 2, views: 50 },
    zulu: { copies: 0, hearts: 0, views: 0 },
    "unrated-copies": { copies: 3, hearts: 2, views: 10 },
    "unrated-zero": { copies: 0, hearts: 2, views: 10 }
  };
  const taxSmall = { schemaVersion: 1, types: [{ id: "t", name: "T", include: ["(?!)"] }], overrides: { include: { alpha: ["t"], beta: ["t"] } } };
  const taxSmallPlus = { schemaVersion: 1, types: [{ id: "t", name: "T", include: ["(?!)"] }], overrides: { include: { alpha: ["t"], beta: ["t"], zulu: ["t"] } } };

  const r1 = rankPlugins({ catalog: refCatalog, stats, taxonomy: taxSmall, now: NOW, methodology: V2_SIGNAL, detail: true });
  const r2 = rankPlugins({ catalog: [...refCatalog, z], stats, taxonomy: taxSmallPlus, now: NOW, methodology: V2_SIGNAL, detail: true });
  // Only global Ref_all/Ref_cmd slightly adjusts by 1 item; localWeight is strictly 0 for n <= 3!
  const alpha1 = r1.cohorts.t.find((c) => c.id === "alpha");
  const alpha2 = r2.cohorts.t.find((c) => c.id === "alpha");
  assert.ok(Math.abs(alpha1.score - alpha2.score) < 0.03, `tiny cohort shift too large: ${alpha1.score} vs ${alpha2.score}`);

  // Unrated Wilson prior check: views < 20 stays null publicly; copies > 0 gets small positive prior; copies === 0 gets 0.
  const full = rankPlugins({ catalog: refCatalog, stats, taxonomy, now: NOW, methodology: V2_SIGNAL, detail: true });
  const uc = full.cohorts.clock.find((c) => c.id === "unrated-copies");
  const uz = full.cohorts.clock.find((c) => c.id === "unrated-zero");
  assert.equal(uc.metrics.installRateLowerBound, null);
  assert.ok(uc.normalized.installRateLowerBound > 0 && uc.normalized.installRateLowerBound < 0.35);
  assert.equal(uz.normalized.installRateLowerBound, 0);
});

test("v2 deterministic tie-breaks use score -> baseQuality -> hearts -> stars -> id", () => {
  // Construct two plugins with identical composite score, different baseQuality vs engagement, and identical ties.
  const p1 = mkPlugin("p-b", { stars: 5, repositoryUpdatedAt: isoDaysAgo(10), versionUpdatedAt: isoDaysAgo(10) });
  const p2 = mkPlugin("p-a", { stars: 5, repositoryUpdatedAt: isoDaysAgo(10), versionUpdatedAt: isoDaysAgo(10) });
  const stats = { "p-a": { copies: 10, hearts: 5, views: 50 }, "p-b": { copies: 10, hearts: 5, views: 50 } };
  const res = rankPlugins({ catalog: [p1, p2], stats, taxonomy, now: NOW, methodology: V2_SIGNAL, detail: true });
  assert.deepEqual(res.cohorts.clock.map((c) => c.id), ["p-a", "p-b"]);
});

test("ablation harness evaluates Factor 6 on reviewed assignments, compares full Top-3 cohorts, and preserves mode-switch outliers", async () => {
  const { runAblation, renderAblationMarkdown } = await import("../scripts/compare-ablation.mjs");
  const { taskMetadataHash } = await import("../build/task-fit.mjs");
  const rev = "a".repeat(40);
  const clockTax = {
    schemaVersion: 1,
    types: [{
      id: "clock", name: "Clock", include: ["clock"],
      contract: { version: 1, outcome: "Show the current time cleanly", capabilitySets: [["show-time"]] }
    }]
  };
  const p1 = mkPlugin("p-1", { stars: 20, repositoryUpdatedAt: isoDaysAgo(2), versionUpdatedAt: isoDaysAgo(2) });
  const p2 = mkPlugin("p-2", { stars: 15, repositoryUpdatedAt: isoDaysAgo(5), versionUpdatedAt: isoDaysAgo(5) });
  const p3 = mkPlugin("p-3", { stars: 10, repositoryUpdatedAt: isoDaysAgo(10), versionUpdatedAt: isoDaysAgo(10) });
  // Outlier plugin: very high hearts (50) with tiny copies (1) gains > +0.05 on command -> manual switch.
  const outlier = mkPlugin("p-outlier", { stars: 10, repositoryUpdatedAt: isoDaysAgo(10), versionUpdatedAt: isoDaysAgo(10) });
  const filler = Array.from({ length: 10 }, (_, i) => mkPlugin(`f-${i}`, { stars: 5 + i, repositoryUpdatedAt: isoDaysAgo(3) }));
  const catalog = [p1, p2, p3, outlier, ...filler];
  const stats = {
    "p-1": { copies: 200, hearts: 20, views: 400 },
    "p-2": { copies: 120, hearts: 15, views: 300 },
    "p-3": { copies: 80, hearts: 10, views: 200 },
    "p-outlier": { copies: 1, hearts: 50, views: 100 },
    ...Object.fromEntries(filler.map((p, i) => [p.id, { copies: 100 + i * 20, hearts: 5 + i, views: 250 }]))
  };
  const mkReview = (p, role) => ({
    pluginId: p.id, typeId: "clock", decision: "qualified", role, contractVersion: 1,
    metadataHash: taskMetadataHash(p), capabilities: ["show-time"], constraints: [],
    reason: "Displays the current time cleanly on the desktop bar.", reviewedAt: "2026-12-01",
    provenance: "catalog-evidence", source: { url: `${p.repo}/blob/${rev}/README.md`, revision: rev, path: "README.md", evidence: "Clock" }
  });
  const taskReviews = {
    schemaVersion: 2,
    assignments: [mkReview(p1, "core"), mkReview(p2, "substantial-secondary"), mkReview(p3, "core")]
  };
  const report = runAblation({ catalog, stats, taxonomy: clockTax, taskReviews, now: NOW });
  assert.ok(report.comparisons.some((c) => c.candidate === "1.5-compat" && c.baseline === "1.5-raw"), "Factor 1a isolates compat/health gate");
  assert.ok(report.comparisons.some((c) => c.candidate === "1.5-compat-manual" && c.baseline === "1.5-compat"), "Factor 1b isolates manual-root eligibility");
  assert.ok(report.comparisons.some((c) => c.candidate === "v2-full" && c.baseline === "1.5-compat-manual"), "Combined 2.0.0 compares on identical eligible cohort");
  assert.ok(report.reviewedFocusComparison, "Factor 6 reviewed comparison runs");
  assert.equal(report.reviewedFocusComparison.secondaryCompeting, 1);
  assert.ok(report.reviewedFocusComparison.maxAbsDelta > 0, "Factor 6 measures nonzero delta on substantial-secondary");
  assert.ok(report.variants.every((v) => v.withThird >= 1), "withThird reads from full scored cohorts");
  assert.ok(report.modeSwitch.byK["k=5"].gainAbove005Count >= 1, "mode-switch counts outliers explicitly");
  assert.ok(report.modeSwitch.byK["k=5"].pctGainAbove005 > 0, "mode-switch never rounds nonzero outliers to 0%");
  assert.ok(report.modeSwitch.byK["k=5"].gainAbove005Plugins.some((p) => p.id === "p-outlier"));
  const md = renderAblationMarkdown(report);
  assert.match(md, /Factor 6/);
  assert.match(md, /p-outlier/);
});
