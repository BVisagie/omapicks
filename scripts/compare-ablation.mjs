#!/usr/bin/env node
// Fixed-input 7-factor ablation harness for Methodology 2.0.0 scoring evaluation.
// Reads captured feeds offline, never fetches live data, and writes research artifacts under tmp/.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXPERIMENTAL_2_0_0_BASELINE, deriveMethodology, methodologyFor } from "../build/methodology.mjs";
import { buildScoringReference, rankPlugins } from "../build/rank.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const round = (value, places = 6) => (Number.isFinite(value) ? Math.round(value * 10 ** places) / 10 ** places : null);

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// Build unreviewed-scoring variants (same compatibility gate, varying one scoring factor at a time)
// so we measure signal behavior across all 73 categories on the exact same fixed catalog and stats.
export function buildAblationVariants() {
  const m15 = methodologyFor("1.5.0");
  // Drop reviewedTaskEvidence in signal-only ablation so all structurally eligible ready plugins compete.
  const signalOnly = {
    reviewedTaskEvidence: false,
    repositoryEvidence: false,
    evidenceV2: false,
    recheckGrace: null
  };
  const m15Raw = deriveMethodology(m15, { eligibility: signalOnly }, "1.5-signal");
  // Factor 1a: pure compatibility & health gate only (does NOT add manual-root listings).
  const m15CompatOnly = deriveMethodology(m15, {
    eligibility: { ...signalOnly, upstreamHealth: true, requireHealthPassed: true, omarchyCompat: true, allowManualRoot: false }
  }, "1.5-compat");
  // Factor 1b: add manual-root structural eligibility on top of the compat/health gate.
  const m15CompatManual = deriveMethodology(m15, {
    eligibility: { ...signalOnly, upstreamHealth: true, requireHealthPassed: true, omarchyCompat: true, allowManualRoot: true }
  }, "1.5-compat-manual");

  const v2Base = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, { eligibility: signalOnly }, "v2-full");

  // Factor 2: global p99 anchor + zero-preserving damping + manual engagement prior + dropping raw views
  // (redistributing 1.5.0's 3% raw-view weight as +1pp each to copies, hearts, and stars while keeping Wilson at 5%)
  // and keeping 180d push-only freshness.
  const fGlobalAnchor = deriveMethodology(v2Base, {
    freshness: { halfLifeDays: 180, shippingShare: 0, shippingBonus: null },
    scoring: { ...v2Base.scoring, secondaryFocusFactor: 1.0 },
    weights: { copies: 0.37, hearts: 0.21, stars: 0.19, freshness: 0.13, verified: 0.05, installRateLowerBound: 0.05 }
  }, "f2-global-anchor");

  // Factor 3: pure weight rebalance (hearts 32%, freshness 22%, copies 18%, stars 13%, verified 8%, Wilson 7%), keeping 180d push-only freshness.
  const fWeights = deriveMethodology(fGlobalAnchor, {
    weights: { hearts: 0.32, freshness: 0.22, copies: 0.18, stars: 0.13, verified: 0.08, installRateLowerBound: 0.07 }
  }, "f3-weights");

  // Factor 4: 90-day push+ship freshness (0.80 push + 0.20 ship) vs 180d push-only.
  const fFreshness = deriveMethodology(fWeights, {
    freshness: { halfLifeDays: 90, shippingShare: 0.2, shippingBonus: null }
  }, "f4-freshness-90d");

  // Factor 5: unrated Wilson prior comparison (0.0 vs 0.25*median).
  const fUnratedZero = deriveMethodology(v2Base, {
    scoring: { ...v2Base.scoring, unratedRatePriorFactor: 0 }
  }, "f5-unrated-zero");

  // Factor 6: focus multiplier (0.95 vs 1.00 on substantial-secondary — evaluated on reviewed assignments).
  const reviewedCompatBase = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, {
    eligibility: { repositoryEvidence: false, evidenceV2: false, recheckGrace: null }
  }, "f6-reviewed-0.95");
  const reviewedCompatNoFocus = deriveMethodology(reviewedCompatBase, {
    scoring: { ...reviewedCompatBase.scoring, secondaryFocusFactor: 1.0 }
  }, "f6-reviewed-1.0");
  const fullEvidenceNoFocus = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, {
    scoring: { ...EXPERIMENTAL_2_0_0_BASELINE.scoring, secondaryFocusFactor: 1.0 }
  }, "f6-full-1.0");

  // Factor 7: k_manual variants (3, 5, 8).
  const fManualK3 = deriveMethodology(v2Base, { scoring: { ...v2Base.scoring, manualPriorK: 3 } }, "f7-kmanual-3");
  const fManualK8 = deriveMethodology(v2Base, { scoring: { ...v2Base.scoring, manualPriorK: 8 } }, "f7-kmanual-8");

  return {
    variants: [
      { id: "1.5-raw", label: "1.5.0 scoring without omarchyCompat gate", methodology: m15Raw, baseline: null },
      { id: "1.5-compat", label: "Factor 1a: + omarchyCompat:ready & passed health gate only", methodology: m15CompatOnly, baseline: "1.5-raw" },
      { id: "1.5-compat-manual", label: "Factor 1b: + manual-root structural eligibility", methodology: m15CompatManual, baseline: "1.5-compat" },
      { id: "f2-global-anchor", label: "Factor 2: + global p99 anchor, zero-preserving damping & drop raw views", methodology: fGlobalAnchor, baseline: "1.5-compat-manual" },
      { id: "f3-weights", label: "Factor 3: + quality-led weight rebalance (hearts 32%, freshness 22%)", methodology: fWeights, baseline: "f2-global-anchor" },
      { id: "f4-freshness-90d", label: "Factor 4: + 90-day push+ship freshness (80/20)", methodology: fFreshness, baseline: "f3-weights" },
      { id: "f5-unrated-zero", label: "Factor 5 control: unrated Wilson prior = 0 vs 0.25*median", methodology: fUnratedZero, baseline: "v2-full" },
      { id: "v2-full", label: "Combined 2.0.0 scoring (k_manual=5) on identical eligible cohort", methodology: v2Base, baseline: "1.5-compat-manual" },
      { id: "f7-kmanual-3", label: "Factor 7 sensitivity: k_manual = 3", methodology: fManualK3, baseline: "v2-full" },
      { id: "f7-kmanual-8", label: "Factor 7 sensitivity: k_manual = 8", methodology: fManualK8, baseline: "v2-full" }
    ],
    v2Base,
    factor6: {
      reviewedCompatBase,
      reviewedCompatNoFocus,
      fullEvidenceBase: EXPERIMENTAL_2_0_0_BASELINE,
      fullEvidenceNoFocus
    }
  };
}

function orderedTop3(run, type) {
  if (!type) return "";
  const ids = [];
  if (type.winner?.id) ids.push(type.winner.id);
  if (type.runnerUp?.id && !ids.includes(type.runnerUp.id)) ids.push(type.runnerUp.id);
  const thirdFromAlts = type.alternatives?.find((c) => !ids.includes(c.id))?.id;
  if (thirdFromAlts) {
    ids.push(thirdFromAlts);
  } else {
    for (const c of run.cohorts[type.id] ?? []) {
      if (!ids.includes(c.id)) {
        ids.push(c.id);
        if (ids.length === 3) break;
      }
    }
  }
  return ids.join(",");
}

function comparePair(before, after) {
  const beforeMap = new Map(before.rankings.types.map((t) => [t.id, t]));
  let winnerChanges = 0;
  let runnerUpChanges = 0;
  let top3SetChanges = 0;
  const scoreDeltas = [];
  let rankChanges = 0;

  for (const type of after.rankings.types) {
    const prev = beforeMap.get(type.id);
    if ((prev?.winner?.id ?? null) !== (type.winner?.id ?? null)) winnerChanges += 1;
    if ((prev?.runnerUp?.id ?? null) !== (type.runnerUp?.id ?? null)) runnerUpChanges += 1;
    if (orderedTop3(before, prev) !== orderedTop3(after, type)) top3SetChanges += 1;

    const beforeCohort = new Map((before.cohorts[type.id] ?? []).map((c, idx) => [c.id, { score: c.score, rank: idx + 1 }]));
    const afterCohort = after.cohorts[type.id] ?? [];
    afterCohort.forEach((c, idx) => {
      const old = beforeCohort.get(c.id);
      if (!old) return;
      scoreDeltas.push(Math.abs(c.score - old.score));
      if (old.rank !== idx + 1) rankChanges += 1;
    });
  }

  return {
    winnerChanges,
    runnerUpChanges,
    top3SetChanges,
    comparableAssignments: scoreDeltas.length,
    rankChanges,
    meanAbsDelta: scoreDeltas.length ? round(scoreDeltas.reduce((s, d) => s + d, 0) / scoreDeltas.length, 4) : null,
    maxAbsDelta: scoreDeltas.length ? round(Math.max(...scoreDeltas), 4) : null
  };
}

// Counterfactual mode-switch stability check: for every ready command-mode plugin in Ref_cmd,
// compute exact score delta if switched command -> manual while keeping hearts/stars/freshness/verified fixed.
export function evaluateModeSwitchStability(catalog, stats, now, kValues = [3, 5, 8]) {
  const baseMethod = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, {
    eligibility: { reviewedTaskEvidence: false, repositoryEvidence: false, evidenceV2: false, recheckGrace: null }
  }, "mode-switch");
  const ref = buildScoringReference(catalog, stats, baseMethod);
  const wH = baseMethod.weights.hearts;
  const wF = baseMethod.weights.freshness;
  const wS = baseMethod.weights.stars;
  const wV = baseMethod.weights.verified;
  const wC = baseMethod.weights.copies;
  const wR = baseMethod.weights.installRateLowerBound;
  const engSum = wC + wR;

  // Score all Ref_cmd plugins once in a synthetic single category to get their command E values.
  const refCmdPlugins = catalog.filter((p) =>
    p && p.sourceType !== "builtin" && p.upstreamCheckStatus === "passed" &&
    p.omarchyCompat?.status === "ready" && p.installAvailable === true && p.installCommand && p.repo?.startsWith("https://")
  );
  const synthTax = {
    schemaVersion: 1,
    types: [{ id: "all", name: "All", include: ["(?!)"], contract: { version: 1, outcome: "Synthetic cohort for mode-switch test", capabilitySets: [["all"]] } }],
    overrides: { include: Object.fromEntries(refCmdPlugins.map((p) => [p.id, ["all"]])) }
  };
  const cmdRun = rankPlugins({ catalog, stats, taxonomy: synthTax, now, methodology: baseMethod, detail: true });
  const cmdCandidates = cmdRun.cohorts.all ?? [];

  const results = {};
  for (const k of kValues) {
    const rows = [];
    for (const c of cmdCandidates) {
      const cmdE = c.normalized.engagement;
      const hearts = c.metrics.hearts;
      const manualP = hearts !== null && hearts > 0 && ref.medianCmdE > 0
        ? ref.medianCmdE * (hearts / (hearts + k))
        : 0;
      const scoreDelta = engSum * (manualP - cmdE);
      rows.push({ id: c.id, delta: scoreDelta, hearts, copies: c.metrics.copies });
    }
    rows.sort((a, b) => a.delta - b.delta || a.id.localeCompare(b.id));
    const deltas = rows.map((r) => r.delta);
    const mean = deltas.length ? deltas.reduce((s, x) => s + x, 0) / deltas.length : 0;
    const within005Count = deltas.filter((d) => Math.abs(d) <= 0.05).length;
    const gainAbove005Rows = rows.filter((r) => r.delta > 0.05).sort((a, b) => b.delta - a.delta || a.id.localeCompare(b.id));
    const gainAbove005Count = gainAbove005Rows.length;
    const lossBelow005Count = deltas.filter((d) => d < -0.05).length;
    results[`k=${k}`] = {
      count: deltas.length,
      medianCmdE: round(ref.medianCmdE, 6),
      min: round(deltas[0], 4),
      p10: round(quantile(deltas, 0.1), 4),
      median: round(quantile(deltas, 0.5), 4),
      mean: round(mean, 4),
      p90: round(quantile(deltas, 0.9), 4),
      max: round(deltas.at(-1), 6),
      within005Count,
      gainAbove005Count,
      lossBelow005Count,
      pctWithin005: deltas.length ? round((within005Count / deltas.length) * 100, 1) : 0,
      pctGainAbove005: deltas.length ? round((gainAbove005Count / deltas.length) * 100, 3) : 0,
      pctLossBelow005: deltas.length ? round((lossBelow005Count / deltas.length) * 100, 1) : 0,
      gainAbove005Plugins: gainAbove005Rows.map((r) => ({ id: r.id, delta: round(r.delta, 6), hearts: r.hearts, copies: r.copies }))
    };
  }
  return { refSummary: { refAllCount: ref.refAllCount, refCmdCount: ref.refCmdCount, p99Hearts: ref.p99Hearts, p99Stars: ref.p99Stars, p99Copies: ref.p99Copies, p99Rate: round(ref.p99Rate, 6), medianRate: round(ref.medianRate, 6), medianCmdE: round(ref.medianCmdE, 6), weightsBaseSum: round(wH + wF + wS + wV, 4), weightsEngSum: round(engSum, 4) }, byK: results };
}

// Sensitivity checks: tiny-cohort perturbation, missing-stats safety, engagement-spike resistance, and secondary-focus delta.
export function evaluateSensitivityChecks(catalog, stats, taxonomy, taskReviews, now) {
  const m15Compat = deriveMethodology(methodologyFor("1.5.0"), {
    eligibility: { reviewedTaskEvidence: false, repositoryEvidence: false, evidenceV2: false, recheckGrace: null, upstreamHealth: true, requireHealthPassed: true, omarchyCompat: true, allowManualRoot: true }
  }, "1.5-sens");
  const v2Sens = deriveMethodology(EXPERIMENTAL_2_0_0_BASELINE, {
    eligibility: { reviewedTaskEvidence: false, repositoryEvidence: false, evidenceV2: false, recheckGrace: null }
  }, "v2-sens");

  // 1. Tiny-cohort perturbation: test the lower of two real ready plugins when adding a 0-engagement 3rd plugin.
  // Under 1.5.0, sampleB jumps from local percentile 0.0 -> 0.5; under 2.0.0, localWeight=0 for n<=3.
  const ready = catalog.filter((p) => p.sourceType !== "builtin" && p.upstreamCheckStatus === "passed" && p.omarchyCompat?.status === "ready" && p.installAvailable && p.installCommand);
  const sampleA = ready.find((p) => (stats[p.id]?.hearts ?? 0) >= 15 && (stats[p.id]?.copies ?? 0) >= 100) ?? ready[0];
  const sampleB = ready.find((p) => p.id !== sampleA.id && (stats[p.id]?.hearts ?? 0) >= 2 && (stats[p.id]?.hearts ?? 0) <= 6 && (stats[p.id]?.copies ?? 0) >= 10 && (stats[p.id]?.copies ?? 0) <= 50) ?? ready[1];
  const zeroPlug = { ...sampleB, id: "synthetic.zero-test", name: "Zero", stars: 0, repositoryUpdatedAt: now.toISOString(), verificationStatus: "unverified", verificationCoverage: "unverified" };
  const tax2 = { schemaVersion: 1, types: [{ id: "tiny", name: "Tiny", include: ["(?!)"] }], overrides: { include: { [sampleA.id]: ["tiny"], [sampleB.id]: ["tiny"] } } };
  const tax3 = { schemaVersion: 1, types: [{ id: "tiny", name: "Tiny", include: ["(?!)"] }], overrides: { include: { [sampleA.id]: ["tiny"], [sampleB.id]: ["tiny"], [zeroPlug.id]: ["tiny"] } } };
  const catWithZero = [...catalog, zeroPlug];
  const statsWithZero = { ...stats, [zeroPlug.id]: { copies: 0, hearts: 0, views: 0 } };

  const s15_2 = rankPlugins({ catalog, stats, taxonomy: tax2, now, methodology: m15Compat, detail: true }).cohorts.tiny.find((c) => c.id === sampleB.id)?.score;
  const s15_3 = rankPlugins({ catalog: catWithZero, stats: statsWithZero, taxonomy: tax3, now, methodology: m15Compat, detail: true }).cohorts.tiny.find((c) => c.id === sampleB.id)?.score;
  const sv2_2 = rankPlugins({ catalog, stats, taxonomy: tax2, now, methodology: v2Sens, detail: true }).cohorts.tiny.find((c) => c.id === sampleB.id)?.score;
  const sv2_3 = rankPlugins({ catalog: catWithZero, stats: statsWithZero, taxonomy: tax3, now, methodology: v2Sens, detail: true }).cohorts.tiny.find((c) => c.id === sampleB.id)?.score;

  // 2. Engagement-spike resistance: 1-day-old unverified 500-view/50-copy/0-heart/0-star vs 5-heart/10-star/verified/15-copy plugin.
  const spikePlug = { ...sampleA, id: "synthetic.spike", stars: 0, verificationStatus: "unverified", verificationCoverage: "unverified", repositoryUpdatedAt: now.toISOString(), versionUpdatedAt: now.toISOString() };
  const qualityPlug = { ...sampleA, id: "synthetic.quality", stars: 10, verificationStatus: "verified", verificationCoverage: "snapshot-verified", repositoryUpdatedAt: new Date(now.getTime() - 14 * 86400000).toISOString(), versionUpdatedAt: new Date(now.getTime() - 14 * 86400000).toISOString() };
  const taxSpike = { schemaVersion: 1, types: [{ id: "spike", name: "Spike", include: ["(?!)"] }], overrides: { include: { [spikePlug.id]: ["spike"], [qualityPlug.id]: ["spike"] } } };
  const catSpike = [...catalog, spikePlug, qualityPlug];
  const statsSpike = { ...stats, [spikePlug.id]: { copies: 50, views: 500, hearts: 0 }, [qualityPlug.id]: { copies: 15, views: 60, hearts: 5 } };
  const spike15 = rankPlugins({ catalog: catSpike, stats: statsSpike, taxonomy: taxSpike, now, methodology: m15Compat, detail: true }).cohorts.spike;
  const spikeV2 = rankPlugins({ catalog: catSpike, stats: statsSpike, taxonomy: taxSpike, now, methodology: v2Sens, detail: true }).cohorts.spike;

  // 3. Secondary-role count in current taskReviews.
  const secondaryReviews = (taskReviews?.assignments ?? []).filter((a) => a.decision === "qualified" && a.role === "substantial-secondary").length;

  return {
    tinyCohortZeroPerturbation: {
      samplePlugin: sampleB.id,
      m15ScoreShift: round(Math.abs(s15_3 - s15_2), 6),
      v2ScoreShift: round(Math.abs(sv2_3 - sv2_2), 6)
    },
    engagementSpikeTest: {
      m15Winner: spike15[0]?.id,
      m15Scores: Object.fromEntries(spike15.map((c) => [c.id, c.score])),
      v2Winner: spikeV2[0]?.id,
      v2Scores: Object.fromEntries(spikeV2.map((c) => [c.id, c.score]))
    },
    secondaryRoleQualifiedReviews: secondaryReviews
  };
}

export function runAblation({ catalog, stats, taxonomy, taskReviews, pluginProfiles = null, evidenceObservations = null, previous = null, previousReviewQueue = null, now }) {
  const { variants, factor6 } = buildAblationVariants();
  const runs = new Map();
  for (const variant of variants) {
    runs.set(variant.id, rankPlugins({ catalog, stats, taxonomy, now, methodology: variant.methodology, detail: true }));
  }

  const variantSummaries = variants.map((v) => {
    const run = runs.get(v.id);
    const withWinner = run.rankings.types.filter((t) => t.winner).length;
    const withRunnerUp = run.rankings.types.filter((t) => t.runnerUp).length;
    const withThird = run.rankings.types.filter((t) => (run.cohorts[t.id]?.length ?? 0) >= 3).length;
    const uniqueClassified = run.report.eligibleClassifiedCount;
    return {
      id: v.id,
      label: v.label,
      methodologyVersion: v.methodology.version,
      uniqueClassified,
      withWinner,
      withRunnerUp,
      withThird,
      excluded: run.report.excluded
    };
  });

  const comparisons = variants.filter((v) => v.baseline).map((v) => ({
    candidate: v.id,
    label: v.label,
    baseline: v.baseline,
    ...comparePair(runs.get(v.baseline), runs.get(v.id))
  }));

  // Factor 6: evaluate secondary-role focus factor (0.95 vs 1.00) on reviewed assignments.
  let reviewedFocusComparison = null;
  if (taskReviews?.assignments?.length) {
    const useFullEvidence = Boolean(pluginProfiles && evidenceObservations);
    const method095 = useFullEvidence ? factor6.fullEvidenceBase : factor6.reviewedCompatBase;
    const method100 = useFullEvidence ? factor6.fullEvidenceNoFocus : factor6.reviewedCompatNoFocus;
    const sharedReviewed = {
      catalog,
      stats,
      taxonomy,
      taskReviews,
      ...(useFullEvidence ? { pluginProfiles, evidenceObservations, previous, previousReviewQueue } : {}),
      now,
      detail: true
    };
    const run100 = rankPlugins({ ...sharedReviewed, methodology: method100 });
    const run095 = rankPlugins({ ...sharedReviewed, methodology: method095 });
    const secondaryCompeting = Object.values(run095.cohorts).flat().filter((c) => c.taskFit?.role === "substantial-secondary").length;
    reviewedFocusComparison = {
      candidate: "f6-focus-0.95",
      label: useFullEvidence
        ? "Factor 6 (reviewed + repo evidence): secondary focus 0.95 vs 1.00"
        : "Factor 6 (reviewed assignments): secondary focus 0.95 vs 1.00",
      baseline: "f6-focus-1.0",
      mode: useFullEvidence ? "full-repository-evidence" : "reviewed-compat-gated",
      secondaryCompeting,
      ...comparePair(run100, run095)
    };
    const f5Idx = comparisons.findIndex((c) => c.candidate === "f5-unrated-zero");
    comparisons.splice(f5Idx >= 0 ? f5Idx + 1 : comparisons.length, 0, reviewedFocusComparison);
  }

  const modeSwitch = evaluateModeSwitchStability(catalog, stats, now, [3, 5, 8]);
  const sensitivity = evaluateSensitivityChecks(catalog, stats, taxonomy, taskReviews, now);

  return {
    schemaVersion: 2,
    generatedAt: now.toISOString(),
    inputs: {
      catalogCount: catalog.length,
      statsCount: Object.keys(stats).length,
      taxonomyTypes: taxonomy.types.length,
      catalogSha256: sha256(catalog),
      statsSha256: sha256(stats),
      taxonomySha256: sha256(taxonomy)
    },
    variants: variantSummaries,
    comparisons,
    reviewedFocusComparison,
    modeSwitch,
    sensitivity
  };
}

export function renderAblationMarkdown(report) {
  const lines = [
    "# Methodology 2.0.0 Fixed-Input 7-Factor Ablation Report",
    "",
    `Captured inputs at \`${report.generatedAt}\`: ${report.inputs.catalogCount} catalog plugins (\`${report.inputs.catalogSha256.slice(0, 12)}\`), ${report.inputs.statsCount} stats entries (\`${report.inputs.statsSha256.slice(0, 12)}\`), ${report.inputs.taxonomyTypes} categories (\`${report.inputs.taxonomySha256.slice(0, 12)}\`).`,
    "",
    "## Reference Population (`Ref_all` / `Ref_cmd`)",
    "",
    `- \`Ref_all\` (ready, passed, structurally eligible): **${report.modeSwitch.refSummary.refAllCount}**`,
    `- \`Ref_cmd\` (command-install subset): **${report.modeSwitch.refSummary.refCmdCount}**`,
    `- Global p99 anchors: hearts=${report.modeSwitch.refSummary.p99Hearts}, stars=${report.modeSwitch.refSummary.p99Stars}, copies=${report.modeSwitch.refSummary.p99Copies}, Wilson rate=${report.modeSwitch.refSummary.p99Rate}`,
    `- Rated Wilson median: ${report.modeSwitch.refSummary.medianRate} (unrated prior raw = 25% of median = ${round(0.25 * report.modeSwitch.refSummary.medianRate, 6)})`,
    `- Median command engagement \`E_median\`: ${report.modeSwitch.refSummary.medianCmdE}`,
    "",
    "## Isolated Factor Comparisons",
    "",
    "| Candidate | Baseline | #1 Changes | #2 Changes | Top-3 Changes | Rank Moves | Mean |Δscore| | Max |Δscore| |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...report.comparisons.map((c) => `| ${c.label} | \`${c.baseline}\` | ${c.winnerChanges} | ${c.runnerUpChanges} | ${c.top3SetChanges} | ${c.rankChanges}/${c.comparableAssignments} | ${c.meanAbsDelta} | ${c.maxAbsDelta} |`),
    "",
    "## Counterfactual Mode-Switch Stability (`command -> manual` across `Ref_cmd`)",
    "",
    "| `k_manual` | N | Min Δ | p10 Δ | Median Δ | Mean Δ | p90 Δ | Max Δ | Within ±0.05 | Gain > +0.05 | Loss < -0.05 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...Object.entries(report.modeSwitch.byK).map(([k, s]) => `| \`${k}\` | ${s.count} | ${s.min} | ${s.p10} | ${s.median} | ${s.mean} | ${s.p90} | ${s.max} | ${s.within005Count} (${s.pctWithin005}%) | ${s.gainAbove005Count} (${s.pctGainAbove005}%) | ${s.lossBelow005Count} (${s.pctLossBelow005}%) |`),
    "",
    ...Object.entries(report.modeSwitch.byK)
      .filter(([, s]) => s.gainAbove005Plugins?.length)
      .map(([k, s]) => `- Outliers gaining > +0.05 at \`${k}\`: ${s.gainAbove005Plugins.map((p) => `\`${p.id}\` (+${p.delta}, ${p.hearts} hearts, ${p.copies} copies)`).join(", ")}.`),
    "",
    "## Sensitivity Stress Tests",
    "",
    `- **Tiny-cohort zero-plugin perturbation** (\`${report.sensitivity.tinyCohortZeroPerturbation.samplePlugin}\`): 1.5.0 score shift = \`${report.sensitivity.tinyCohortZeroPerturbation.m15ScoreShift}\`; 2.0.0 score shift = \`${report.sensitivity.tinyCohortZeroPerturbation.v2ScoreShift}\`.`,
    `- **Engagement-spike resistance** (500 views / 50 copies / 0 hearts / 0 stars / unverified vs 5 hearts / 10 stars / 15 copies / verified): 1.5.0 winner = \`${report.sensitivity.engagementSpikeTest.m15Winner}\` (${JSON.stringify(report.sensitivity.engagementSpikeTest.m15Scores)}); 2.0.0 winner = \`${report.sensitivity.engagementSpikeTest.v2Winner}\` (${JSON.stringify(report.sensitivity.engagementSpikeTest.v2Scores)}).`,
    `- **Qualified substantial-secondary reviews** in current editorial data: ${report.sensitivity.secondaryRoleQualifiedReviews}${report.reviewedFocusComparison ? ` (${report.reviewedFocusComparison.secondaryCompeting} competing in Factor 6 \`${report.reviewedFocusComparison.mode}\` evaluation)` : ""}.`,
    ""
  ];
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const opts = {
    catalog: path.join(ROOT, "tmp", "baseline-2026-12-16", "catalog.json"),
    stats: path.join(ROOT, "tmp", "baseline-2026-12-16", "stats.json"),
    taxonomy: path.join(ROOT, "data", "app-types.json"),
    reviews: path.join(ROOT, "data", "task-reviews.json"),
    profiles: null,
    observations: null,
    inputs: null,
    now: "2026-12-16T12:41:38.314Z",
    output: path.join(ROOT, "tmp", "ablation-2.0.0")
  };
  for (let i = 0; i < args.length; i += 2) {
    const [flag, val] = [args[i], args[i + 1]];
    if (!val || val.startsWith("--")) throw new Error(`Incomplete option: ${flag}`);
    if (flag === "--catalog") opts.catalog = path.resolve(val);
    else if (flag === "--stats") opts.stats = path.resolve(val);
    else if (flag === "--taxonomy") opts.taxonomy = path.resolve(val);
    else if (flag === "--reviews") opts.reviews = path.resolve(val);
    else if (flag === "--profiles") opts.profiles = path.resolve(val);
    else if (flag === "--observations") opts.observations = path.resolve(val);
    else if (flag === "--inputs") opts.inputs = path.resolve(val);
    else if (flag === "--now") opts.now = val;
    else if (flag === "--output") opts.output = path.resolve(val);
    else throw new Error(`Unknown option: ${flag}`);
  }
  const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
  let catalog, stats, taxonomy, taskReviews, pluginProfiles = null, evidenceObservations = null, previous = null, previousReviewQueue = null, now;
  if (opts.inputs) {
    const captured = await readJson(opts.inputs);
    catalog = captured.catalog?.body?.plugins ?? captured.catalog?.plugins ?? captured.catalog;
    stats = captured.stats?.body?.plugins ?? captured.stats?.plugins ?? captured.stats;
    taxonomy = captured.taxonomy;
    taskReviews = captured.taskReviews;
    pluginProfiles = captured.pluginProfiles ?? null;
    evidenceObservations = captured.evidenceObservations ?? null;
    previous = captured.previous ?? null;
    previousReviewQueue = captured.previousReviewQueue ?? null;
    now = new Date(captured.now ?? opts.now);
  } else {
    const [catDoc, statsDoc, taxDoc, revDoc] = await Promise.all([
      readJson(opts.catalog), readJson(opts.stats), readJson(opts.taxonomy), readJson(opts.reviews)
    ]);
    catalog = catDoc.plugins ?? catDoc;
    stats = statsDoc.plugins ?? statsDoc;
    taxonomy = taxDoc;
    taskReviews = revDoc;
    if (opts.profiles) pluginProfiles = await readJson(opts.profiles);
    if (opts.observations) evidenceObservations = await readJson(opts.observations);
    now = new Date(opts.now);
  }
  const report = runAblation({ catalog, stats, taxonomy, taskReviews, pluginProfiles, evidenceObservations, previous, previousReviewQueue, now });
  await mkdir(opts.output, { recursive: true });
  await writeFile(path.join(opts.output, "ablation.json"), `${JSON.stringify(report, null, 2)}\n`);
  const md = renderAblationMarkdown(report);
  await writeFile(path.join(opts.output, "ablation.md"), md);
  console.log(md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
}
