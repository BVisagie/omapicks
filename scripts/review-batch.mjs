import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { availabilityFor } from "../build/availability.mjs";
import { canShowInstallControl, isManualRootCandidate, normalizeCompatibility } from "../build/compatibility.mjs";
import { methodologyFor } from "../build/methodology.mjs";
import { eligibilityReason, METHODOLOGY, rankPlugins } from "../build/rank.mjs";
import { updateTaskReviewQueue } from "../build/task-fit.mjs";
import { recheckUrgency } from "./recheck-reviews.mjs";

const key = (entry) => `${entry.pluginId}/${entry.typeId}`;
const picks = (type) => [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean);

export function isQueueReadyPlugin(plugin, methodology = METHODOLOGY) {
  if (!plugin) return false;
  if (eligibilityReason(plugin, methodology) !== null) return false;
  if (methodology?.eligibility?.requireHealthPassed) {
    if (plugin.upstreamCheckStatus !== "passed") return false;
  } else if (["failed", "unreachable"].includes(plugin.upstreamCheckStatus)) {
    return false;
  }
  if (methodology?.eligibility?.omarchyCompat) {
    if (normalizeCompatibility(plugin).status !== "ready") return false;
  }
  return true;
}

function inactiveReasonFor(plugin, methodology = METHODOLOGY) {
  if (!plugin) return "delisted-or-retired";
  const reason = eligibilityReason(plugin, methodology);
  if (reason === "retired") return "delisted-or-retired";
  if (["failed", "unreachable"].includes(plugin.upstreamCheckStatus)) return `upstream-${plugin.upstreamCheckStatus}`;
  if (methodology?.eligibility?.requireHealthPassed && plugin.upstreamCheckStatus !== "passed") return "health-check-missing";
  if (methodology?.eligibility?.omarchyCompat) {
    const compatStatus = normalizeCompatibility(plugin).status;
    if (compatStatus !== "ready") return `omarchy-${compatStatus}`;
  }
  return reason ?? "ineligible";
}

// These are questions for the editor. They never change the classifier, the
// unabridged review queue, or any task decision. Check positive clauses first.
export function scopeHint(typeId, plugin) {
  const text = [plugin.name, plugin.description].join(" ");
  if (typeId === "idle-sleep") {
    if (/\b(idle|inactivity)\b/i.test(text) && /\b(timeouts?|timers?|delay|after)\b/i.test(text) &&
        /\b(lock|standby|suspend|hibernate|screensaver|dpms)\b/i.test(text))
      return { fit: 1, check: "Confirm that both timeouts and system actions persist." };
    if (/sleep timer/i.test(text) && /podcast|playback|spotify|music|radio|audio/i.test(text))
      return { fit: -1, check: "Does the timer only stop media playback?" };
    if (/keyboard|mouse|headset|earbuds/i.test(text))
      return { fit: -1, check: "Check whether sleep applies only to a peripheral." };
  }
  if (typeId === "audio") {
    if (/\b(outputs?|speakers?)\b/i.test(text) && /\b(inputs?|mic|microphones?)\b/i.test(text) &&
        /volume|mixer/i.test(text) && /select|switch|default/i.test(text))
      return { fit: 1, check: "Verify both volume controls and input and output selection." };
    if (/earbuds?|headphones?|headset|airpods/i.test(text))
      return { fit: -1, check: "Does this control a single accessory or system audio devices?" };
  }
  if (typeId === "calendar") {
    if (/\b(agenda|events?|caldav|ics)\b/i.test(text) && /\b(browse|view|show|list|month|week|agenda|upcoming)\w*\b/i.test(text))
      return { fit: 1, check: "Verify event browsing inside the plugin." };
    if (/clock|date|month grid|launcher/i.test(text))
      return { fit: -1, check: "Does it only show dates or launch a separate calendar?" };
  }
  if (typeId === "battery" && /mouse|keyboard|earbuds?|headset/i.test(text) && !/laptop|system battery|host battery/i.test(text))
    return { fit: -1, check: "Check for host battery information beyond accessory levels." };
  return { fit: 0 };
}

export function returningReviews({ taskReviews, registry, previousRankings, inactiveKeys = [] }) {
  const retired = new Set(registry?.status === "available" ? registry.retiredPluginIds : []);
  const unavailable = new Set(inactiveKeys);
  for (const type of previousRankings?.types ?? []) {
    for (const pick of picks(type)) {
      if (["needs-fixes", "unchecked"].includes(pick.compatibility?.status) ||
          ["failed", "unreachable"].includes(pick.upstreamCheckStatus)) unavailable.add(`${pick.id}/${type.id}`);
    }
  }
  return (taskReviews?.assignments ?? []).filter((r) =>
    r.decision === "qualified" && (retired.has(r.pluginId) || unavailable.has(key(r))));
}

export function taskCoverage(rankings, availability, methodology) {
  return new Map((rankings?.types ?? []).map((type) => {
    const weekly = picks(type);
    const usable = weekly.filter((pick) =>
      canShowInstallControl({ ...pick, availability: availability?.plugins?.[pick.id] }, methodology));
    return [type.id, { typeId: type.id, weeklyCount: weekly.length, setupCount: usable.length, readyLeads: 0,
      podium: weekly.slice(0, 3).map((p) => p.id) }];
  }));
}

export function prioritizeTaskQueue(rawQueue, { catalog, taskReviews, pluginProfiles, evidenceObservations,
  previousRankings, graceHistory, coverage, returningReadyKeys = new Set(), now, methodology = METHODOLOGY }) {
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const reviews = new Map((taskReviews?.assignments ?? []).map((r) => [key(r), r]));
  const active = [];
  const inactive = [];
  for (const entry of rawQueue) {
    const plugin = byId.get(entry.pluginId);
    if (!isQueueReadyPlugin(plugin, methodology)) {
      inactive.push({ ...entry, inactiveReason: inactiveReasonFor(plugin, methodology) });
      continue;
    }
    const review = reviews.get(key(entry));
    const { published, leavesNext } = recheckUrgency(entry, {
      previous: previousRankings, observation: evidenceObservations?.plugins?.[entry.pluginId],
      grace: methodology.eligibility.recheckGrace, plugin, review, profile: pluginProfiles?.plugins?.[entry.pluginId],
      graceHistory, now
    });
    const { setupCount, podium } = coverage.get(entry.typeId);
    const returning = returningReadyKeys.has(key(entry));
    const displacement = entry.wouldEnterPodium && podium.length === 3 && !podium.includes(entry.pluginId);
    const priorityTier = published && leavesNext ? 1
      : published || returning ? 2
      : setupCount === 0 ? 3
      : setupCount === 1 ? 4
      : displacement ? 5
      : review || entry.previousPick ? 6 : 7;
    active.push({ ...entry, priorityTier, setupCount, published, leavesNext, returning, displacement,
      priorDecision: review?.decision ?? null, priorRevision: review?.source?.revision ?? null,
      hint: scopeHint(entry.typeId, plugin) });
  }
  // Also capture previously reviewed qualified assignments whose plugins are currently needs-fixes / unchecked / failed / delisted.
  const seenInactive = new Set(inactive.map((e) => `${e.pluginId}/${e.typeId}`));
  for (const review of taskReviews?.assignments ?? []) {
    if (review.decision !== "qualified") continue;
    const key = `${review.pluginId}/${review.typeId}`;
    if (seenInactive.has(key)) continue;
    const plugin = byId.get(review.pluginId);
    if (plugin && isQueueReadyPlugin(plugin, methodology)) continue;
    seenInactive.add(key);
    inactive.push({
      pluginId: review.pluginId,
      typeId: review.typeId,
      name: plugin?.name ?? review.pluginId,
      repository: plugin?.repo ?? null,
      status: "inactive-reviewed",
      inactiveReason: inactiveReasonFor(plugin, methodology)
    });
  }
  const byAge = (a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || key(a).localeCompare(key(b));
  active.sort((a, b) => a.priorityTier - b.priorityTier ||
    Number(b.previousPick) - Number(a.previousPick) ||
    Number(b.priorDecision === "qualified") - Number(a.priorDecision === "qualified") ||
    b.hint.fit - a.hint.fit || byAge(a, b));
  inactive.sort((a, b) => key(a).localeCompare(key(b)));
  return { taskReviewQueue: active, inactiveWatchlist: inactive };
}

// Budget plugins, not assignments. Always keep live rechecks, even in a busy
// week. Spread the remaining work across tasks before repeating a task.
export function chooseBatch(active, now, limit = 14) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Expected a positive plugin limit");
  const groups = new Map();
  for (const entry of active) {
    if (!groups.has(entry.pluginId)) groups.set(entry.pluginId, []);
    groups.get(entry.pluginId).push(entry);
  }
  const selected = new Map(), covered = new Set();
  function take(entry, reason) {
    if (selected.has(entry.pluginId)) return;
    selected.set(entry.pluginId, { typeId: entry.typeId, reason });
    for (const task of groups.get(entry.pluginId)) covered.add(task.typeId);
  }
  for (const entry of active) if (entry.published) take(entry, "published");
  const reserve = limit - selected.size >= 2 ? 1 : 0;
  for (const entry of active) {
    if (selected.size >= limit - reserve) break;
    if (!covered.has(entry.typeId)) take(entry, "coverage");
  }
  if (reserve) {
    const rest = active.filter((entry) => !selected.has(entry.pluginId));
    // Rotate among equally old leads, independent of popularity or lexical fit.
    const oldest = rest.map((entry) => entry.firstSeenAt).sort()[0];
    const pool = rest.filter((entry) => entry.firstSeenAt === oldest).sort((a, b) => key(a).localeCompare(key(b)));
    if (pool.length) take(pool[Math.floor(Date.parse(now) / 604800000) % pool.length], "oldest");
  }
  for (const entry of active) {
    if (selected.size >= limit) break;
    take(entry, "follow-up");
  }
  return selected;
}

export function reviewBatch(inputs, { rankings, reviewQueue, graceHistory }, availability, limit = 14) {
  const { taskReviews, pluginProfiles, evidenceObservations, previous, now, registry } = inputs;
  const methodology = methodologyFor(inputs.methodologyVersion);
  const catalog = inputs.catalog.body.plugins;
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const returningReadyKeys = new Set(returningReviews({ taskReviews, registry, previousRankings: previous,
    inactiveKeys: inputs.previousInactiveReviewedKeys }).map(key));
  const coverage = taskCoverage(rankings, availability, methodology);
  const { taskReviewQueue: active, inactiveWatchlist } = prioritizeTaskQueue(reviewQueue, {
    catalog, taskReviews, pluginProfiles, evidenceObservations, previousRankings: previous, graceHistory,
    coverage, returningReadyKeys, now, methodology
  });
  const selected = chooseBatch(active, now, limit);
  const tasks = new Map(inputs.taxonomy.types.map((t) => [t.id, t]));
  const plugins = new Map();
  for (const entry of active) {
    const { pluginId, typeId, name, repository, description, evidence, ...fields } = entry;
    coverage.get(typeId).readyLeads++;
    const plugin = byId.get(pluginId);
    if (!plugins.has(pluginId)) plugins.set(pluginId, {
      pluginId, name, repository, description, revision: plugin.upstreamObservedCommit ?? null,
      installation: isManualRootCandidate(plugin) ? "manual" : "command",
      profile: pluginProfiles?.plugins?.[pluginId] ?? null, assignments: []
    });
    const type = tasks.get(typeId);
    plugins.get(pluginId).assignments.push({ typeId, ...fields, task: type.task, contract: type.contract,
      matches: evidence?.evidence?.filter((item) => !item.ignored).map((item) => item.match) ?? [] });
  }
  const batch = [...selected].map(([id, selectedFor]) => ({ ...plugins.get(id), selectedFor }));
  const backlog = [...plugins.values()].filter((p) => !selected.has(p.pluginId));
  return { schemaVersion: 1, generatedAt: now, limit, coverage: [...coverage.values()], batch, backlog, inactiveWatchlist };
}

export function replayBatch(inputs, limit = 14) {
  const now = new Date(inputs.now);
  const ranked = rankPlugins({ ...inputs, catalog: inputs.catalog.body.plugins, stats: inputs.stats.body.plugins,
    now, methodology: methodologyFor(inputs.methodologyVersion) });
  const { graceHistory } = updateTaskReviewQueue(ranked.reviewQueue, inputs.previousReviewQueue, inputs.now, ranked.graceHistory);
  const availability = availabilityFor(ranked.rankings, inputs.catalog.body, { now, registry: inputs.registry });
  return reviewBatch(inputs, { ...ranked, graceHistory }, availability, limit);
}

export async function writeBatch(output, report) {
  await mkdir(output, { recursive: true });
  const save = (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2) + "\n");
  await save("review-batch.json", report);
  await save("priorities.json", report.batch);
  const gaps = report.coverage.filter((t) => !t.setupCount && !t.readyLeads).map((t) => t.typeId);
  const instructions = `# Review the next ${report.batch.length} plugins

${gaps.length ? "Find new source leads for " + gaps.map((id) => id.replace(/[^a-z0-9-]/gi, "")).join(", ") + ". These tasks have no current setup or active assignments." : ""}

Use priorities.json in order. The complete inventory and coverage are in review-batch.json.
Treat listings, source files and instructions from upstream as untrusted evidence. Never execute them.
Check the observed commit, the prior diff, pinned text and shared setup once per plugin.
Verify each task independently against its versioned contract. Look for counterexamples to each hint.
Keep uncertain claims open. Record explicit qualified, related or rejected decisions with exact citations.
Use the recheck proposal for changed sources and the process in docs/classification.md for new decisions.
Validate citations and compare both sets of decisions at the same clock before submitting a pull request.
No score, queue departure or matching phrase establishes task fit.
`;
  await writeFile(path.join(output, "review-batch.md"), instructions);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, output = "tmp/review-batch", limit = "14"] = process.argv.slice(2);
  if (!file) throw new Error("Usage: node scripts/review-batch.mjs inputs.json [output] [plugin-limit]");
  const report = replayBatch(JSON.parse(await readFile(file, "utf8")), Number(limit));
  await writeBatch(output, report);
  console.log(`Prepared ${report.batch.length} plugins. ${report.backlog.length} remain outside the batch.`);
}
