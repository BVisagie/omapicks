import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundedFetch, fetchJson, fetchRetirements } from "./refresh.mjs";
import { validateCatalogFeed } from "./feeds.mjs";
import { candidateInstallMode, isManualRootCandidate, isSuiteListing, normalizeCompatibility } from "./compatibility.mjs";
import { snapshotMethodology } from "./methodology.mjs";
import { resolveRegistryMigration } from "./migrations.mjs";
import { eligibilityReason, verificationCoverage } from "./rank.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CATALOG_URL = "https://plugins.omarchy.org/catalog.json";
const FULL_SHA = /^[a-f0-9]{40}$/i;
const repository = (value) => String(value ?? "").toLowerCase().replace(/\.git\/?$/, "").replace(/\/+$/, "");
const shaOrNull = (value) => typeof value === "string" && FULL_SHA.test(value.trim()) ? value.trim().toLowerCase() : null;

export function availabilityFor(rankings, catalog, { now = new Date(), minimumCatalogSize = 1000, previousState = null, registry = null } = {}) {
  if (!Array.isArray(rankings?.types)) throw new Error("Availability requires a ranking snapshot");
  const method = snapshotMethodology(rankings);
  const validation = validateCatalogFeed(catalog, {
    minimumCatalogSize,
    previous: rankings,
    previousState,
    registry,
    now,
    requireTimestamp: true,
    requireSchema2: true,
    requireCompatCoverage: Boolean(method?.eligibility?.omarchyCompat)
  });
  const listings = new Map(catalog.plugins.map((plugin) => [plugin.id, plugin]));
  const picks = new Map();
  const reviewDatesByPlugin = new Map();
  for (const type of rankings.types) {
    for (const pick of [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean)) {
      if (!picks.has(pick.id)) picks.set(pick.id, pick);
      let dates = reviewDatesByPlugin.get(pick.id);
      if (!dates) { dates = []; reviewDatesByPlugin.set(pick.id, dates); }
      if (pick.taskFit?.reviewedAt != null) dates.push(pick.taskFit.reviewedAt);
      if (pick.taskFit?.profileReviewedAt != null) dates.push(pick.taskFit.profileReviewedAt);
    }
  }
  const checkedAt = now.toISOString();
  const plugins = Object.fromEntries([...picks].sort(([a], [b]) => a.localeCompare(b)).map(([id, pick]) => {
    const plugin = listings.get(id);
    const compatibility = plugin ? normalizeCompatibility(plugin, { observedAt: catalog.generatedAt }) : null;
    const expectedMode = candidateInstallMode(pick);
    const observedMode = !plugin ? null
      : plugin.installAvailable === true && typeof plugin.installCommand === "string" && plugin.installCommand.trim() ? "command"
      : isManualRootCandidate(plugin) ? "manual"
      : "unavailable";
    const expectedCommit = shaOrNull(pick.upstreamObservedCommit)
      ?? shaOrNull(pick.taskFit?.evidenceObservation?.currentRevision)
      ?? shaOrNull(pick.taskFit?.source?.revision)
      ?? shaOrNull(pick.taskFit?.sources?.[0]?.revision);
    const observedCommit = shaOrNull(plugin?.upstreamObservedCommit);
    const pickReviewDates = reviewDatesByPlugin.get(id) ?? [];
    const parsedPickDates = pickReviewDates.map((d) => Date.parse(d));
    const pickMigrationSince = !pickReviewDates.length || parsedPickDates.some((ms) => !Number.isFinite(ms) || ms > now.getTime())
      ? null
      : new Date(Math.min(...parsedPickDates)).toISOString();
    const migrationCheck = plugin
      ? resolveRegistryMigration({ pluginId: id, fromRepository: pick.repository, toRepository: plugin.repo, registry, since: pickMigrationSince, now })
      : null;
    let reason = null;
    let status = "available";
    let migration = null;
    if (!plugin) {
      status = "unavailable";
      reason = "missing-from-catalog";
    } else if (migrationCheck?.status === "verified-ledger") {
      // Daily availability never uses GitHub REST; hold migrated repos (including exact-name
      // round-trip transfers) as unknown until authenticated weekly capture & editorial repin.
      status = "unknown";
      reason = "repository-migrated-review";
      migration = { kind: migrationCheck.kind, fromRepository: migrationCheck.fromRepository, toRepository: migrationCheck.toRepository, nodeId: migrationCheck.nodeId, databaseId: migrationCheck.databaseId, ownerChanged: migrationCheck.ownerChanged };
    } else if (repository(plugin.repo) !== repository(pick.repository) || migrationCheck?.status === "rejected") {
      status = "unavailable";
      reason = "repository-changed";
    } else if (plugin.sourceType === "builtin" || plugin.builtIn === true) {
      status = "unavailable";
      reason = "built-in";
    } else if (isSuiteListing(plugin)) {
      status = "unavailable";
      reason = "suite";
    } else if (["retired", "delisted"].includes(String(plugin.status).toLowerCase())) {
      status = "unavailable";
      reason = "retired";
    } else if (plugin.upstreamCheckStatus === "failed") {
      status = "unavailable";
      reason = "compatibility-failed";
    } else if (plugin.upstreamCheckStatus === "unreachable") {
      status = "unavailable";
      reason = "repository-unreachable";
    } else if (typeof plugin.repo !== "string" || !plugin.repo.startsWith("https://")) {
      status = "unavailable";
      reason = "invalid-repository";
    } else if (plugin.upstreamCheckStatus !== "passed") {
      status = "unknown";
      reason = "check-unavailable";
    } else if (compatibility.status === "needs-fixes") {
      status = "unavailable";
      reason = "omarchy-incompatible";
    } else if (compatibility.status === "unchecked") {
      status = "unknown";
      reason = "compatibility-unchecked";
    } else if (expectedMode === "command" && observedMode !== "command") {
      status = observedMode === "manual" ? "unknown" : "unavailable";
      reason = observedMode === "manual" ? "install-mode-changed" : "not-installable";
    } else if (expectedMode === "manual" && observedMode !== "manual") {
      status = observedMode === "command" ? "unknown" : "unavailable";
      reason = observedMode === "command" ? "install-mode-changed" : "not-installable";
    } else if (expectedMode === "command" && eligibilityReason(plugin)) {
      status = "unavailable";
      reason = eligibilityReason(plugin);
    } else if (!observedCommit && (expectedCommit || method?.eligibility?.repositoryEvidence)) {
      status = "unknown";
      reason = "revision-missing";
    } else if (expectedCommit && observedCommit !== expectedCommit) {
      status = "unknown";
      reason = "revision-changed";
    }
    return [id, {
      status,
      reason,
      checkedAt,
      verificationCoverage: plugin ? verificationCoverage(plugin) : "unverified",
      compatibility,
      ...(migration ? { migration } : {}),
      observedCommit,
      installationMode: observedMode
    }];
  }));
  return { schemaVersion: 2, generatedAt: checkedAt, catalogGeneratedAt: catalog.generatedAt, rankingsGeneratedAt: rankings.generatedAt,
    source: CATALOG_URL, validation: { mode: validation.mode, missingCount: validation.missingCount, explainedRetiredCount: validation.explainedRetiredCount, unexplainedMissingCount: validation.unexplainedMissingCount, retentionRate: validation.retentionRate }, plugins };
}

export async function refreshAvailability({ root = ROOT, now = new Date(), fetchImpl = fetch, minimumCatalogSize = 1000, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const rankings = JSON.parse(await readFile(path.join(root, "data/rankings.json"), "utf8"));
  let previousState = null;
  try { previousState = JSON.parse(await readFile(path.join(root, "data/classification-state.json"), "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const [result, registry] = await Promise.all([
    fetchJson(CATALOG_URL, { fetchImpl: (url, options) => boundedFetch(fetchImpl, url, options) }),
    fetchRetirements(fetchImpl)
  ]);
  const current = availabilityFor(rankings, result.body, { now, minimumCatalogSize, previousState, registry });
  const file = path.join(root, "data/availability.json");
  let previous;
  try { previous = JSON.parse(await readFile(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (previous?.catalogGeneratedAt && Date.parse(previous.catalogGeneratedAt) > Date.parse(current.catalogGeneratedAt)) throw new Error("Availability catalog moved backwards; preserving the last observation");
  // Repeated reads of the same upstream snapshot add no new observation and need no commit.
  const unchanged = previous?.rankingsGeneratedAt === current.rankingsGeneratedAt && previous?.catalogGeneratedAt === current.catalogGeneratedAt &&
    JSON.stringify(Object.entries(previous.plugins ?? {}).map(([id, { checkedAt, ...observation }]) => [id, observation])) ===
    JSON.stringify(Object.entries(current.plugins).map(([id, { checkedAt, ...observation }]) => [id, observation]));
  if (!unchanged) {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(current, null, 2) + "\n");
    await rename(temporary, file);
  }
  const counts = Object.values(current.plugins).reduce((result, observation) => ({ ...result, [observation.status]: (result[observation.status] ?? 0) + 1 }), {});
  const summary = `Availability ${unchanged ? "unchanged" : "updated"}: ${counts.available ?? 0} available, ${counts.unavailable ?? 0} unavailable, ${counts.unknown ?? 0} unknown. Catalog observed ${current.catalogGeneratedAt}. Weekly rankings and history are unchanged.`;
  if (summaryFile) await appendFile(summaryFile, `\n### Current availability\n\n${summary}\n`);
  return { changed: !unchanged, availability: unchanged ? previous : current, summary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  refreshAvailability().then((result) => console.log(result.summary)).catch(async (error) => {
    console.error(error.message);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, "\n### Availability update failed\n\nThe previous observation remains published. This failure is not evidence that the plugins are unavailable. Inspect the failed step and the last observation time.\n");
    process.exitCode = 1;
  });
}
