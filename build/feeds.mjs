import { createHash } from "node:crypto";
import { normalizeCompatibility } from "./compatibility.mjs";

export const SUPPORTED_CATALOG_SCHEMAS = new Set([undefined, 2]);
export const DEFAULT_MIN_CATALOG_SIZE = 1000;
export const DEFAULT_RETENTION_THRESHOLD = 0.95;
export const DEFAULT_UNEXPLAINED_WARNING_SHARE = 0.01;
export const DEFAULT_STATS_ACTIVE_COVERAGE = 0.95;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const DAY_MS = 86_400_000;

function checksum(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sourcePluginIds(source) {
  const ids = [];
  if (typeof source?.catalog?.id === "string" && source.catalog.id) ids.push(source.catalog.id);
  if (source?.plugins && typeof source.plugins === "object" && !Array.isArray(source.plugins)) {
    for (const id of Object.keys(source.plugins)) if (id) ids.push(id);
  }
  return [...new Set(ids)];
}

// Extract only the compact, bounded registry structures OmaPicks consumes:
// retiredPluginIds, repositoryMigrations, and per-plugin source identities.
export function parseRegistrySnapshot(body) {
  const retired = body?.retiredPluginIds;
  if (!Array.isArray(retired) || retired.some((id) => typeof id !== "string" || !id)) {
    throw new Error("registry.json retiredPluginIds must be an array of strings");
  }
  const retiredPluginIds = [...new Set(retired)].sort();
  const repositoryMigrations = Array.isArray(body?.repositoryMigrations)
    ? body.repositoryMigrations.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    : [];
  const sourceIdentities = {};
  if (Array.isArray(body?.sources)) {
    for (const source of body.sources) {
      if (!source || typeof source.repo !== "string") continue;
      const identity = source.repositoryIdentity && typeof source.repositoryIdentity === "object" && !Array.isArray(source.repositoryIdentity)
        ? {
            schemaVersion: source.repositoryIdentity.schemaVersion ?? 1,
            nodeId: typeof source.repositoryIdentity.nodeId === "string" ? source.repositoryIdentity.nodeId : null,
            databaseId: Number.isSafeInteger(source.repositoryIdentity.databaseId) ? source.repositoryIdentity.databaseId : null,
            previousRepositories: Array.isArray(source.repositoryIdentity.previousRepositories)
              ? source.repositoryIdentity.previousRepositories.filter((entry) => typeof entry === "string")
              : []
          }
        : null;
      for (const pluginId of sourcePluginIds(source)) {
        if (!SAFE_ID.test(pluginId)) continue;
        sourceIdentities[pluginId] = { repo: source.repo, repositoryIdentity: identity };
      }
    }
  }
  return {
    retiredPluginIds,
    repositoryMigrations,
    sourceIdentities,
    retiredSha256: checksum(retiredPluginIds),
    migrationsSha256: checksum(repositoryMigrations)
  };
}

// Validate a persisted classification-state.json baseline and bind it strictly
// to the previous published ranking snapshot before using it for reconciliation.
export function validateBaselineState(previousState, previousRankings = null, { requireClassifierMatch = true } = {}) {
  if (previousState == null) return null;
  if (previousState.schemaVersion !== 1 || !Array.isArray(previousState.plugins)) {
    throw new Error("Classification baseline state is malformed");
  }
  const ids = new Set();
  for (const [index, entry] of previousState.plugins.entries()) {
    if (!entry || typeof entry.id !== "string" || !SAFE_ID.test(entry.id)) {
      throw new Error(`Classification baseline entry ${index} has an invalid id`);
    }
    if (ids.has(entry.id)) throw new Error(`Classification baseline contains duplicate id: ${entry.id}`);
    ids.add(entry.id);
  }
  if (previousRankings?.generatedAt) {
    if (previousState.generatedAt !== previousRankings.generatedAt) {
      throw new Error("Classification baseline generatedAt does not match the published rankings snapshot");
    }
    const priorCount = previousRankings.source?.catalog?.count;
    if (Number.isFinite(priorCount) && ids.size !== priorCount) {
      throw new Error(`Classification baseline has ${ids.size} entries; published rankings recorded ${priorCount}`);
    }
    const priorTaxonomySha = previousRankings.source?.taxonomy?.sha256;
    if (priorTaxonomySha && (typeof previousState.taxonomyHash !== "string" || previousState.taxonomyHash !== priorTaxonomySha)) {
      throw new Error("Classification baseline taxonomyHash does not match the published rankings snapshot");
    }
    const priorVersion = previousRankings.source?.taxonomy?.classificationVersion;
    if (requireClassifierMatch && Number.isInteger(priorVersion) &&
        (!Number.isInteger(previousState.classificationVersion) || previousState.classificationVersion !== priorVersion)) {
      throw new Error("Classification baseline classificationVersion does not match the published rankings snapshot");
    }
  }
  return {
    ids,
    count: ids.size,
    generatedAt: previousState.generatedAt ?? null,
    taxonomyHash: previousState.taxonomyHash ?? null,
    classificationVersion: previousState.classificationVersion ?? null
  };
}

export function validateCatalogFeed(catalogFeed, {
  minimumCatalogSize = DEFAULT_MIN_CATALOG_SIZE,
  previous = null,
  previousState = null,
  registry = null,
  now = null,
  requireTimestamp = false,
  maxAgeDays = 3,
  requireSchema2 = false,
  retentionThreshold = DEFAULT_RETENTION_THRESHOLD,
  unexplainedWarningShare = DEFAULT_UNEXPLAINED_WARNING_SHARE,
  checkFieldDrop = true,
  requireCompatCoverage = false
} = {}) {
  if (!catalogFeed || !Array.isArray(catalogFeed.plugins)) {
    throw new Error("Catalog feed is missing plugins[]");
  }
  if (requireSchema2 ? catalogFeed.stateSchemaVersion !== 2 : !SUPPORTED_CATALOG_SCHEMAS.has(catalogFeed.stateSchemaVersion)) {
    throw new Error(`Unsupported catalog stateSchemaVersion: ${JSON.stringify(catalogFeed.stateSchemaVersion)}`);
  }
  if (catalogFeed.warnings !== undefined &&
      (!Array.isArray(catalogFeed.warnings) || catalogFeed.warnings.some((warning) => typeof warning !== "string"))) {
    throw new Error("Catalog warnings must be an array of strings");
  }
  if (requireTimestamp) {
    const generated = Date.parse(catalogFeed.generatedAt);
    const refTime = now instanceof Date ? now.getTime() : Date.now();
    if (!Number.isFinite(generated) || generated > refTime + 300_000 || generated < refTime - maxAgeDays * DAY_MS) {
      throw new Error("Catalog timestamp is missing, stale or in the future");
    }
  }

  const ids = new Set();
  for (const [index, plugin] of catalogFeed.plugins.entries()) {
    if (!plugin || typeof plugin.id !== "string" || !SAFE_ID.test(plugin.id)) {
      throw new Error(`Catalog plugin ${index} has an unsafe or missing id`);
    }
    if (ids.has(plugin.id)) throw new Error(`Catalog contains duplicate id: ${plugin.id}`);
    ids.add(plugin.id);
  }

  if (catalogFeed.plugins.length < minimumCatalogSize) {
    throw new Error(`Catalog contains ${catalogFeed.plugins.length} plugins; expected at least ${minimumCatalogSize}`);
  }

  const community = catalogFeed.plugins.filter((plugin) => plugin.sourceType !== "builtin" && plugin.builtIn !== true);
  const compatPresent = community.filter((plugin) => normalizeCompatibility(plugin).status !== "unchecked").length;
  const compatCoverage = community.length > 0 ? compatPresent / community.length : null;
  if (checkFieldDrop && catalogFeed.plugins.length >= 100 && (catalogFeed.stateSchemaVersion === 2 || requireCompatCoverage)) {
    if (community.length > 0) {
      const missingHealth = community.filter((plugin) => typeof plugin.upstreamCheckStatus !== "string").length;
      if (missingHealth / community.length > 0.10) {
        throw new Error(`Catalog upstreamCheckStatus disappeared on ${missingHealth} of ${community.length} community listings`);
      }
    }
    const priorCompatCoverage = previous?.source?.catalog?.compatCoverage;
    if (Number.isFinite(priorCompatCoverage) && priorCompatCoverage >= 0.5 && (compatCoverage == null || compatCoverage < 0.85)) {
      throw new Error(`Catalog omarchyCompat coverage dropped to ${(Number(compatCoverage ?? 0) * 100).toFixed(1)}% (was ${(priorCompatCoverage * 100).toFixed(1)}%)`);
    }
    if (requireCompatCoverage && (compatCoverage == null || compatCoverage < 0.5)) {
      throw new Error(`Catalog omarchyCompat coverage is ${(Number(compatCoverage ?? 0) * 100).toFixed(1)}%; expected at least 50% for compatibility-gated publication`);
    }
  }

  const registryAvailable = registry?.status === "available" && Array.isArray(registry.retiredPluginIds);
  const baseline = validateBaselineState(previousState, previous, { requireClassifierMatch: true });
  const retiredIds = registryAvailable ? new Set(registry.retiredPluginIds) : null;
  const retirementConflicts = retiredIds ? [...ids].filter((id) => retiredIds.has(id)).sort() : [];
  const warnings = [];

  if (baseline && retiredIds) {
    const missing = [...baseline.ids].filter((id) => !ids.has(id));
    const explained = missing.filter((id) => retiredIds.has(id));
    const unexplained = missing.filter((id) => !retiredIds.has(id));
    const expected = baseline.ids.size - explained.length;
    const retained = baseline.ids.size - missing.length;
    const retentionRate = expected > 0 ? retained / expected : 1;
    if (expected > 0 && retentionRate < retentionThreshold) {
      throw new Error(
        `Catalog retained ${retained} of ${expected} non-retired baseline entries (${(retentionRate * 100).toFixed(1)}%; expected at least ${Math.round(retentionThreshold * 100)}%; ${unexplained.length} unexplained missing, ${explained.length} retired)`
      );
    }
    if (expected > 0 && unexplained.length / expected > unexplainedWarningShare) {
      warnings.push(`Catalog has ${unexplained.length} unexplained missing baseline IDs (${(unexplained.length / expected * 100).toFixed(2)}% of ${expected} expected)`);
    }
    return {
      ids,
      mode: "retirement-reconciled",
      priorCount: baseline.ids.size,
      currentCount: ids.size,
      missingCount: missing.length,
      explainedRetiredCount: explained.length,
      unexplainedMissingCount: unexplained.length,
      expectedCount: expected,
      retainedCount: retained,
      retentionRate: Math.round(retentionRate * 1_000_000) / 1_000_000,
      newEntryCount: [...ids].filter((id) => !baseline.ids.has(id)).length,
      retirementConflicts,
      compatCoverage: compatCoverage == null ? null : Math.round(compatCoverage * 10_000) / 10_000,
      warnings
    };
  }

  // Fallback when no prior membership baseline or retirement registry is available:
  // never grant unexplained retirement credit; enforce the strict 75% count floor.
  const priorCatalogCount = previous?.source?.catalog?.count;
  if (Number.isFinite(priorCatalogCount) && catalogFeed.plugins.length < priorCatalogCount * 0.75) {
    throw new Error(
      `Catalog contains ${catalogFeed.plugins.length} entries; fewer than 75% of the previous ${priorCatalogCount} (expected at least ${Math.ceil(priorCatalogCount * 0.75)})`
    );
  }
  return {
    ids,
    mode: baseline ? "count-fallback-no-registry" : "count-fallback",
    priorCount: Number.isFinite(priorCatalogCount) ? priorCatalogCount : null,
    currentCount: ids.size,
    missingCount: null,
    explainedRetiredCount: null,
    unexplainedMissingCount: null,
    expectedCount: null,
    retainedCount: null,
    retentionRate: null,
    newEntryCount: null,
    retirementConflicts,
    compatCoverage: compatCoverage == null ? null : Math.round(compatCoverage * 10_000) / 10_000,
    warnings
  };
}

export function validateStatsFeed(statsFeed, catalogIds, {
  previous = null,
  activeCoverageThreshold = DEFAULT_STATS_ACTIVE_COVERAGE,
  requirePreviousMeasured = true
} = {}) {
  if (!statsFeed || statsFeed.schemaVersion !== 1 || !statsFeed.plugins ||
      typeof statsFeed.plugins !== "object" || Array.isArray(statsFeed.plugins)) {
    throw new Error("Stats feed does not match schemaVersion 1");
  }
  for (const [id, metrics] of Object.entries(statsFeed.plugins)) {
    if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
      throw new Error(`Stats entry ${id} is invalid`);
    }
    for (const key of ["views", "copies", "hearts"]) {
      if (!Number.isFinite(Number(metrics[key])) || Number(metrics[key]) < 0) {
        throw new Error(`Stats entry ${id}.${key} must be a non-negative number`);
      }
    }
  }

  const statsCount = Object.keys(statsFeed.plugins).length;
  const overlapCount = [...catalogIds].filter((id) => Object.hasOwn(statsFeed.plugins, id)).length;
  const activeCoverage = catalogIds.size > 0 ? overlapCount / catalogIds.size : 1;

  if (overlapCount < Math.max(1, Math.ceil(catalogIds.size * 0.5))) {
    throw new Error(`Stats overlap only ${overlapCount} of ${catalogIds.size} catalog plugins; expected at least 50%`);
  }

  // If previously measured, still-listed recommendations suddenly vanish from stats, stop publication.
  if (requirePreviousMeasured && Array.isArray(previous?.types)) {
    const droppedMeasured = [];
    for (const type of previous.types) {
      for (const pick of [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean)) {
        if (!catalogIds.has(pick.id)) continue;
        const m = pick.metrics;
        const hadSignal = m && ((m.copies ?? 0) > 0 || (m.hearts ?? 0) > 0 || (m.views ?? 0) > 0);
        if (hadSignal && !Object.hasOwn(statsFeed.plugins, pick.id)) droppedMeasured.push(pick.id);
      }
    }
    if (droppedMeasured.length > 0) {
      const unique = [...new Set(droppedMeasured)].sort();
      throw new Error(`Stats dropped ${unique.length} previously measured active recommendations: ${unique.slice(0, 5).join(", ")}`);
    }
  }

  // When active catalog coverage meets the high coverage floor (>=95%), a drop in raw stats count
  // (for example when upstream purges retired IDs from stats) is safe and allowed.
  const previousCount = previous?.source?.stats?.count;
  const highActiveCoverage = activeCoverage >= activeCoverageThreshold;
  if (!highActiveCoverage && Number.isFinite(previousCount) && statsCount < previousCount * 0.75) {
    throw new Error(
      `Stats contains ${statsCount} entries; fewer than 75% of the previous ${previousCount} (active coverage ${(activeCoverage * 100).toFixed(1)}%)`
    );
  }
  if (catalogIds.size >= 100 && previous?.source?.stats?.count && !highActiveCoverage) {
    throw new Error(
      `Stats active coverage is ${(activeCoverage * 100).toFixed(1)}% (${overlapCount} of ${catalogIds.size}); expected at least ${Math.round(activeCoverageThreshold * 100)}%`
    );
  }

  return {
    statsCount,
    overlapCount,
    activeCoverage: Math.round(activeCoverage * 1_000_000) / 1_000_000,
    orphanCount: statsCount - overlapCount
  };
}

export function validateFeeds(catalogFeed, statsFeed, minimumCatalogSize = DEFAULT_MIN_CATALOG_SIZE, previous = null, options = {}) {
  const catalog = validateCatalogFeed(catalogFeed, {
    minimumCatalogSize,
    previous,
    previousState: options.previousState ?? null,
    registry: options.registry ?? null,
    now: options.now ?? null,
    requireTimestamp: options.requireTimestamp ?? false,
    requireSchema2: options.requireSchema2 ?? false,
    retentionThreshold: options.retentionThreshold ?? DEFAULT_RETENTION_THRESHOLD,
    unexplainedWarningShare: options.unexplainedWarningShare ?? DEFAULT_UNEXPLAINED_WARNING_SHARE,
    checkFieldDrop: options.checkFieldDrop ?? true,
    requireCompatCoverage: options.requireCompatCoverage ?? false
  });
  const stats = validateStatsFeed(statsFeed, catalog.ids, {
    previous,
    activeCoverageThreshold: options.activeCoverageThreshold ?? DEFAULT_STATS_ACTIVE_COVERAGE,
    requirePreviousMeasured: options.requirePreviousMeasured ?? true
  });
  return { catalog, stats };
}
