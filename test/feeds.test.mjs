import assert from "node:assert/strict";
import test from "node:test";
import { parseRegistrySnapshot, validateBaselineState, validateCatalogFeed, validateFeeds, validateStatsFeed } from "../build/feeds.mjs";

function makePlugin(id, overrides = {}) {
  return {
    id,
    sourceType: "community",
    upstreamCheckStatus: "passed",
    omarchyCompat: { status: "ready" },
    ...overrides
  };
}

function makeBaseline(ids, overrides = {}) {
  return {
    schemaVersion: 1,
    classificationVersion: 3,
    generatedAt: "2026-12-15T02:00:10.630Z",
    taxonomyHash: "abc123",
    plugins: ids.map((id) => ({ id, name: id, metadataHash: "deadbeef", types: [] })),
    ...overrides
  };
}

function makePrevious(count, overrides = {}) {
  return {
    generatedAt: "2026-12-15T02:00:10.630Z",
    source: {
      catalog: { count, compatCoverage: 0.99 },
      stats: { count },
      taxonomy: { sha256: "abc123", classificationVersion: 3 }
    },
    types: [],
    ...overrides
  };
}

test("retirement reconciliation allows a >25% QA sweep when missing IDs are explicitly retired", () => {
  const priorIds = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const retired = priorIds.slice(0, 35); // 35% delisted in QA sweep
  const surviving = priorIds.slice(35);
  const newcomers = ["new1", "new2"];
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: [...surviving, ...newcomers].map((id) => makePlugin(id))
  };
  const result = validateCatalogFeed(catalog, {
    minimumCatalogSize: 50,
    previous: makePrevious(100),
    previousState: makeBaseline(priorIds),
    registry: { status: "available", retiredPluginIds: retired }
  });
  assert.equal(result.mode, "retirement-reconciled");
  assert.equal(result.missingCount, 35);
  assert.equal(result.explainedRetiredCount, 35);
  assert.equal(result.unexplainedMissingCount, 0);
  assert.equal(result.expectedCount, 65);
  assert.equal(result.retainedCount, 65);
  assert.equal(result.retentionRate, 1);
  assert.equal(result.newEntryCount, 2);
});

test("retirement reconciliation rejects unexplained disappearance even when newcomers pad total count", () => {
  const priorIds = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const surviving = priorIds.slice(10); // 10 unexplained missing (90% retention < 95%)
  const newcomers = Array.from({ length: 20 }, (_, i) => `new${i}`); // total 110 > 100!
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: [...surviving, ...newcomers].map((id) => makePlugin(id))
  };
  assert.throws(
    () => validateCatalogFeed(catalog, {
      minimumCatalogSize: 50,
      previous: makePrevious(100),
      previousState: makeBaseline(priorIds),
      registry: { status: "available", retiredPluginIds: [] }
    }),
    /retained 90 of 100 non-retired baseline entries/
  );
});

test("unavailable registry falls back to 75% count floor and grants zero retirement credit", () => {
  const priorIds = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: priorIds.slice(0, 70).map((id) => makePlugin(id))
  };
  assert.throws(
    () => validateCatalogFeed(catalog, {
      minimumCatalogSize: 50,
      previous: makePrevious(100),
      previousState: makeBaseline(priorIds),
      registry: { status: "unavailable", retiredPluginIds: null }
    }),
    /fewer than 75%/
  );
});

test("corrupt or mismatched classification baseline fails closed", () => {
  const priorIds = ["a", "b"];
  assert.throws(
    () => validateBaselineState(makeBaseline(priorIds, { generatedAt: "2026-12-01T00:00:00Z" }), makePrevious(2)),
    /generatedAt does not match/
  );
  assert.throws(
    () => validateBaselineState(makeBaseline(["a", "a"]), makePrevious(2)),
    /duplicate id/
  );
  assert.throws(
    () => validateBaselineState(makeBaseline(priorIds, { taxonomyHash: "different" }), makePrevious(2)),
    /taxonomyHash does not match/
  );
  assert.throws(
    () => validateBaselineState(makeBaseline(priorIds, { taxonomyHash: undefined }), makePrevious(2)),
    /taxonomyHash does not match/
  );
  assert.throws(
    () => validateBaselineState(makeBaseline(priorIds, { classificationVersion: undefined }), makePrevious(2)),
    /classificationVersion does not match/
  );
  assert.throws(
    () => validateCatalogFeed(
      { stateSchemaVersion: 2, generatedAt: "2026-12-16T12:00:00Z", plugins: priorIds.map((id) => makePlugin(id)) },
      { minimumCatalogSize: 1, previous: makePrevious(2), previousState: makeBaseline(priorIds, { classificationVersion: undefined }), registry: { status: "unavailable", retiredPluginIds: null } }
    ),
    /classificationVersion does not match/
  );
  assert.throws(
    () => validateBaselineState(makeBaseline(["a"]), makePrevious(2)),
    /published rankings recorded 2/
  );
});

test("catalog validation catches mass disappearance of upstreamCheckStatus and omarchyCompat", () => {
  const ids = Array.from({ length: 120 }, (_, i) => `p${i}`);
  const missingHealth = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id, index) => makePlugin(id, index < 20 ? { upstreamCheckStatus: undefined } : {}))
  };
  assert.throws(() => validateCatalogFeed(missingHealth, { minimumCatalogSize: 100 }), /upstreamCheckStatus disappeared/);

  const missingCompat = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id, index) => makePlugin(id, index < 30 ? { omarchyCompat: undefined } : {}))
  };
  assert.throws(
    () => validateCatalogFeed(missingCompat, { minimumCatalogSize: 100, previous: makePrevious(120) }),
    /omarchyCompat coverage dropped/
  );

  // Even on the first 2.0.0 publication where prior W51 snapshot had no compatCoverage,
  // wholesale disappearance of omarchyCompat must fail closed when requireCompatCoverage is true.
  const priorWithoutCompat = makePrevious(120);
  delete priorWithoutCompat.source.catalog.compatCoverage;
  const allMissingCompat = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id) => makePlugin(id, { omarchyCompat: undefined }))
  };
  assert.throws(
    () => validateCatalogFeed(allMissingCompat, { minimumCatalogSize: 100, previous: priorWithoutCompat, requireCompatCoverage: true }),
    /omarchyCompat coverage is 0\.0%.*at least 50%/
  );

  // Empty omarchyCompat objects, missing stateSchemaVersion, and missing sourceType must NOT bypass compatibility coverage.
  const emptyCompatObjects = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id) => makePlugin(id, { omarchyCompat: {} }))
  };
  assert.throws(
    () => validateCatalogFeed(emptyCompatObjects, { minimumCatalogSize: 100, previous: priorWithoutCompat, requireCompatCoverage: true }),
    /omarchyCompat coverage is 0\.0%.*at least 50%/
  );
  const missingSchemaAndCompat = {
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id) => makePlugin(id, { omarchyCompat: undefined }))
  };
  assert.throws(
    () => validateCatalogFeed(missingSchemaAndCompat, { minimumCatalogSize: 100, previous: priorWithoutCompat, requireCompatCoverage: true }),
    /omarchyCompat coverage is 0\.0%.*at least 50%/
  );
  const missingSourceTypeAndCompat = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: ids.map((id) => makePlugin(id, { sourceType: undefined, omarchyCompat: undefined }))
  };
  assert.throws(
    () => validateCatalogFeed(missingSourceTypeAndCompat, { minimumCatalogSize: 100, previous: priorWithoutCompat, requireCompatCoverage: true }),
    /omarchyCompat coverage is 0\.0%.*at least 50%/
  );
});

test("stats validation allows retired-ID purge when active coverage stays high, but rejects dropped measured picks", () => {
  const activeIds = new Set(Array.from({ length: 100 }, (_, i) => `p${i}`));
  const cleanStats = {
    schemaVersion: 1,
    plugins: Object.fromEntries([...activeIds].map((id) => [id, { views: 10, copies: 2, hearts: 1 }]))
  };
  // Prior stats had 200 entries (100 retired); purging retired IDs drops raw count to 50% yet activeCoverage is 100%.
  const result = validateStatsFeed(cleanStats, activeIds, { previous: makePrevious(200) });
  assert.equal(result.activeCoverage, 1);
  assert.equal(result.orphanCount, 0);

  // Dropping a previously measured active winner must fail even if coverage is otherwise high.
  const missingWinnerStats = structuredClone(cleanStats);
  delete missingWinnerStats.plugins.p0;
  const previousWithPick = makePrevious(100, {
    types: [{ id: "weather", winner: { id: "p0", metrics: { views: 50, copies: 10, hearts: 3 } }, runnerUp: null, alternatives: [] }]
  });
  assert.throws(
    () => validateStatsFeed(missingWinnerStats, activeIds, { previous: previousWithPick }),
    /dropped 1 previously measured active/
  );
});

test("parseRegistrySnapshot extracts bounded retiredPluginIds, repositoryMigrations, and sourceIdentities", () => {
  const parsed = parseRegistrySnapshot({
    retiredPluginIds: ["b.old", "a.old", "b.old"],
    repositoryMigrations: [{ fromRepository: "a/old", toRepository: "a/new", pluginIds: ["a.tool"] }],
    sources: [
      {
        repo: "https://github.com/a/new",
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_1", databaseId: 123, previousRepositories: ["a/old"] },
        plugins: { "a.tool": {} }
      }
    ]
  });
  assert.deepEqual(parsed.retiredPluginIds, ["a.old", "b.old"]);
  assert.equal(parsed.repositoryMigrations.length, 1);
  assert.equal(parsed.sourceIdentities["a.tool"].repo, "https://github.com/a/new");
  assert.equal(parsed.sourceIdentities["a.tool"].repositoryIdentity.databaseId, 123);
});

test("validateFeeds reconciles the captured W51 state against a retirement-swept live shape", () => {
  const priorIds = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const retired = priorIds.slice(0, 30);
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:41:38.314Z",
    plugins: priorIds.slice(30).map((id) => makePlugin(id))
  };
  const stats = {
    schemaVersion: 1,
    plugins: Object.fromEntries(priorIds.slice(30).map((id) => [id, { views: 25, copies: 5, hearts: 2 }]))
  };
  const out = validateFeeds(catalog, stats, 50, makePrevious(100), {
    previousState: makeBaseline(priorIds),
    registry: { status: "available", retiredPluginIds: retired }
  });
  assert.equal(out.catalog.mode, "retirement-reconciled");
  assert.equal(out.catalog.explainedRetiredCount, 30);
  assert.equal(out.stats.activeCoverage, 1);
});
