import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundedFetch, fetchJson, fetchRetirements } from "./refresh.mjs";
import { validateCatalogFeed } from "./feeds.mjs";
import { candidateInstallMode, isManualRootCandidate, isSuiteListing, normalizeCompatibility } from "./compatibility.mjs";
import { resolveRegistryMigration } from "./migrations.mjs";
import { eligibilityReason, verificationCoverage } from "./rank.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CATALOG_URL = "https://plugins.omarchy.org/catalog.json";
const repository = (value) => String(value ?? "").toLowerCase().replace(/\.git\/?$/, "").replace(/\/+$/, "");

export function availabilityFor(rankings, catalog, { now = new Date(), minimumCatalogSize = 1000, previousState = null, registry = null } = {}) {
  if (!Array.isArray(rankings?.types)) throw new Error("Availability requires a ranking snapshot");
  const validation = validateCatalogFeed(catalog, {
    minimumCatalogSize,
    previous: rankings,
    previousState,
    registry,
    now,
    requireTimestamp: true,
    requireSchema2: true
  });
  const listings = new Map(catalog.plugins.map((plugin) => [plugin.id, plugin]));
  const picks = new Map(rankings.types.flatMap((type) => [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean)).map((pick) => [pick.id, pick]));
  const checkedAt = now.toISOString();
  const plugins = Object.fromEntries([...picks].sort(([a], [b]) => a.localeCompare(b)).map(([id, pick]) => {
    const plugin = listings.get(id);
    const compatibility = plugin ? normalizeCompatibility(plugin, { observedAt: catalog.generatedAt }) : null;
    const expectedMode = candidateInstallMode(pick);
    const observedMode = !plugin ? null
      : plugin.installAvailable === true && typeof plugin.installCommand === "string" && plugin.installCommand.trim() ? "command"
      : isManualRootCandidate(plugin) ? "manual"
      : "unavailable";
    let reason = null;
    let status = "available";
    let migration = null;
    if (!plugin) {
      status = "unavailable";
      reason = "missing-from-catalog";
    } else if (repository(plugin.repo) !== repository(pick.repository)) {
      const migrated = resolveRegistryMigration({ pluginId: id, fromRepository: pick.repository, toRepository: plugin.repo, registry });
      if (migrated.status === "verified-ledger") {
        // Daily availability never uses GitHub REST; hold migrated repos as unknown until
        // authenticated weekly evidence capture and explicit editorial repin accept them.
        status = "unknown";
        reason = "repository-migrated-review";
        migration = { kind: migrated.kind, fromRepository: migrated.fromRepository, toRepository: migrated.toRepository, nodeId: migrated.nodeId, databaseId: migrated.databaseId, ownerChanged: migrated.ownerChanged };
      } else {
        status = "unavailable";
        reason = "repository-changed";
      }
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
      status = "unavailable";
      reason = observedMode === "manual" ? "install-mode-changed" : "not-installable";
    } else if (expectedMode === "manual" && observedMode !== "manual") {
      status = "unavailable";
      reason = "install-mode-changed";
    } else if (expectedMode === "command" && eligibilityReason(plugin)) {
      status = "unavailable";
      reason = eligibilityReason(plugin);
    }
    return [id, {
      status,
      reason,
      checkedAt,
      verificationCoverage: plugin ? verificationCoverage(plugin) : "unverified",
      compatibility,
      ...(migration ? { migration } : {}),
      observedCommit: plugin?.upstreamObservedCommit ?? null,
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
