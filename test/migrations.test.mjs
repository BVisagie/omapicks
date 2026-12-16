import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { availabilityFor } from "../build/availability.mjs";
import { captureEvidence } from "../build/evidence.mjs";
import { parseGitHubSlug, resolveRegistryMigration, verifyMigrationWithGitHub } from "../build/migrations.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/qa-policy-2026-12-16.json", import.meta.url), "utf8"));

test("parseGitHubSlug normalizes canonical URLs and rejects unsafe or credentialed inputs", () => {
  assert.equal(parseGitHubSlug("https://github.com/Luoshuu/omarchy-bluetooth-audio.git").key, "luoshuu/omarchy-bluetooth-audio");
  assert.equal(parseGitHubSlug("ssupt/omarchy-bluetooth-audio").url, "https://github.com/ssupt/omarchy-bluetooth-audio");
  assert.equal(parseGitHubSlug("http://github.com/a/b"), null);
  assert.equal(parseGitHubSlug("https://user:pass@github.com/a/b"), null);
  assert.equal(parseGitHubSlug("https://evil.test/a/b"), null);
  assert.equal(parseGitHubSlug("https://github.com/a/b/extra"), null);
});

test("Stage 4 ledger verifies real cross-owner transfer, same-owner multi-hop rename, and flags round-trip transfer", () => {
  const bt = fixture.migrations.crossOwnerTransfer;
  const registry = {
    status: "available",
    retiredPluginIds: [],
    repositoryMigrations: [
      bt,
      fixture.migrations.sameOwnerRename,
      ...fixture.migrations.multiHopSameOwner,
      ...fixture.migrations.roundTripTransfer
    ],
    sourceIdentities: {
      "ssupt.bluetooth-audio": {
        repo: "https://github.com/luoshuu/omarchy-bluetooth-audio",
        repositoryIdentity: { schemaVersion: 1, nodeId: bt.nodeId, databaseId: bt.databaseId, previousRepositories: [bt.fromRepository] }
      },
      "example.widget": {
        repo: "https://github.com/example/new-widget",
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDOExample1", databaseId: 900001, previousRepositories: ["example/old-widget"] }
      },
      "example.multihop": {
        repo: "https://github.com/example/v3-name",
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDOExample2", databaseId: 900002, previousRepositories: ["example/v1-name", "example/v2-name"] }
      },
      "alice.tool": {
        repo: "https://github.com/alice/tool-v2",
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDOExample3", databaseId: 900003, previousRepositories: ["alice/tool", "bob/tool"] }
      }
    }
  };

  const transfer = resolveRegistryMigration({
    pluginId: "ssupt.bluetooth-audio",
    fromRepository: "https://github.com/ssupt/omarchy-bluetooth-audio",
    toRepository: "https://github.com/luoshuu/omarchy-bluetooth-audio",
    registry
  });
  assert.equal(transfer.status, "verified-ledger");
  assert.equal(transfer.kind, "cross-owner-transfer");
  assert.equal(transfer.ownerChanged, true);
  assert.equal(transfer.databaseId, 1334229721);

  const rename = resolveRegistryMigration({
    pluginId: "example.widget",
    fromRepository: "https://github.com/example/old-widget",
    toRepository: "https://github.com/example/new-widget",
    registry
  });
  assert.equal(rename.status, "verified-ledger");
  assert.equal(rename.kind, "same-owner-rename");
  assert.equal(rename.sameOwner, true);

  const multihop = resolveRegistryMigration({
    pluginId: "example.multihop",
    fromRepository: "https://github.com/example/v1-name",
    toRepository: "https://github.com/example/v3-name",
    registry
  });
  assert.equal(multihop.status, "verified-ledger");
  assert.equal(multihop.hops.length, 2);
  assert.equal(multihop.sameOwner, true);

  // Round-trip alice -> bob -> alice MUST be flagged as a cross-owner transfer!
  const roundTrip = resolveRegistryMigration({
    pluginId: "alice.tool",
    fromRepository: "https://github.com/alice/tool",
    toRepository: "https://github.com/alice/tool-v2",
    registry
  });
  assert.equal(roundTrip.status, "verified-ledger");
  assert.equal(roundTrip.kind, "cross-owner-transfer");
  assert.equal(roundTrip.ownerChanged, true);
});

test("Stage 4 ledger rejects cycles, ambiguous forks, identity mismatches, and missing source identities", () => {
  const baseId = { schemaVersion: 1, nodeId: "R_1", databaseId: 42, previousRepositories: ["a/one"] };
  const makeReg = (migrations, sourceIdentities = { "p.one": { repo: "https://github.com/a/two", repositoryIdentity: baseId } }) => ({
    status: "available", retiredPluginIds: [], repositoryMigrations: migrations, sourceIdentities
  });
  // Cycle
  assert.equal(resolveRegistryMigration({
    pluginId: "p.one", fromRepository: "a/one", toRepository: "a/two",
    registry: makeReg([
      { fromRepository: "a/one", toRepository: "a/mid", nodeId: "R_1", databaseId: 42, pluginIds: ["p.one"] },
      { fromRepository: "a/mid", toRepository: "a/one", nodeId: "R_1", databaseId: 42, pluginIds: ["p.one"] }
    ])
  }).reason, "cycle-detected");

  // Ambiguous fork
  assert.equal(resolveRegistryMigration({
    pluginId: "p.one", fromRepository: "a/one", toRepository: "a/two",
    registry: makeReg([
      { fromRepository: "a/one", toRepository: "a/two", nodeId: "R_1", databaseId: 42, pluginIds: ["p.one"] },
      { fromRepository: "a/one", toRepository: "a/other", nodeId: "R_1", databaseId: 42, pluginIds: ["p.one"] }
    ])
  }).reason, "ambiguous-chain");

  // Immutable identity mismatch
  assert.equal(resolveRegistryMigration({
    pluginId: "p.one", fromRepository: "a/one", toRepository: "a/two",
    registry: makeReg([{ fromRepository: "a/one", toRepository: "a/two", nodeId: "R_WRONG", databaseId: 42, pluginIds: ["p.one"] }])
  }).reason, "identity-mismatch");

  // Missing pluginId in migration record
  assert.equal(resolveRegistryMigration({
    pluginId: "p.one", fromRepository: "a/one", toRepository: "a/two",
    registry: makeReg([{ fromRepository: "a/one", toRepository: "a/two", nodeId: "R_1", databaseId: 42, pluginIds: ["other.id"] }])
  }).reason, "no-migration-path");
});

test("GitHub REST verification enforces canonical identity, commit reachability, and redirect rejection", async () => {
  const bt = fixture.migrations.crossOwnerTransfer;
  const ledger = {
    status: "verified-ledger", kind: "cross-owner-transfer", pluginId: "ssupt.bluetooth-audio",
    fromRepository: "https://github.com/ssupt/omarchy-bluetooth-audio",
    toRepository: "https://github.com/luoshuu/omarchy-bluetooth-audio",
    nodeId: bt.nodeId, databaseId: bt.databaseId, hops: [{ from: bt.fromRepository, to: bt.toRepository }], ownerChanged: true, sameOwner: false
  };
  let sawRedirectError = false;
  const okFetch = async (url, init) => {
    if (init?.redirect === "error") sawRedirectError = true;
    if (url.endsWith("/repos/luoshuu/omarchy-bluetooth-audio")) {
      return new Response(JSON.stringify({ full_name: "luoshuu/omarchy-bluetooth-audio", node_id: bt.nodeId, id: bt.databaseId }));
    }
    if (url.includes("/commits/")) {
      const sha = url.split("/").at(-1);
      return new Response(JSON.stringify({ sha }));
    }
    return new Response("not found", { status: 404 });
  };
  const verified = await verifyMigrationWithGitHub(ledger, {
    reviewRevision: bt.previousValidatedCommit,
    currentRevision: bt.observedHeadCommit,
    now: new Date("2026-12-16T12:00:00Z"),
    fetchImpl: okFetch
  });
  assert.equal(sawRedirectError, true);
  assert.equal(verified.verified, true);
  assert.equal(verified.ownerChanged, true);

  // Mismatched GitHub databaseId fails closed
  const badMeta = await verifyMigrationWithGitHub(ledger, {
    reviewRevision: bt.previousValidatedCommit,
    fetchImpl: async () => new Response(JSON.stringify({ full_name: "luoshuu/omarchy-bluetooth-audio", node_id: bt.nodeId, id: 999999 }))
  });
  assert.equal(badMeta.verified, false);
  assert.equal(badMeta.reason, "github-identity-mismatch");
});

test("daily availability holds Stage 4 migrated repos as unknown (repository-migrated-review) without GitHub REST", () => {
  const bt = fixture.migrations.crossOwnerTransfer;
  const rankings = {
    generatedAt: "2026-12-15T02:00:00Z",
    source: { catalog: { count: 1 } },
    types: [{ winner: { id: "ssupt.bluetooth-audio", repository: "https://github.com/ssupt/omarchy-bluetooth-audio", installCommand: "omarchy plugin add https://github.com/ssupt/omarchy-bluetooth-audio" }, runnerUp: null, alternatives: [] }]
  };
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T12:00:00Z",
    plugins: [{
      id: "ssupt.bluetooth-audio", repo: "https://github.com/luoshuu/omarchy-bluetooth-audio",
      installAvailable: true, installCommand: "omarchy plugin add https://github.com/luoshuu/omarchy-bluetooth-audio",
      upstreamCheckStatus: "passed", verificationCoverage: "snapshot-verified", omarchyCompat: { status: "ready" }
    }]
  };
  const registry = {
    status: "available", retiredPluginIds: [], repositoryMigrations: [bt],
    sourceIdentities: {
      "ssupt.bluetooth-audio": { repo: "https://github.com/luoshuu/omarchy-bluetooth-audio", repositoryIdentity: { schemaVersion: 1, nodeId: bt.nodeId, databaseId: bt.databaseId, previousRepositories: [bt.fromRepository] } }
    }
  };
  const obs = availabilityFor(rankings, catalog, { now: new Date("2026-12-16T12:30:00Z"), minimumCatalogSize: 0, registry });
  assert.equal(obs.plugins["ssupt.bluetooth-audio"].status, "unknown");
  assert.equal(obs.plugins["ssupt.bluetooth-audio"].reason, "repository-migrated-review");
  assert.equal(obs.plugins["ssupt.bluetooth-audio"].migration.ownerChanged, true);
});

test("captureEvidence records verified migration-pending observations without qualifying migrated picks automatically", async () => {
  const bt = fixture.migrations.crossOwnerTransfer;
  const rev = bt.previousValidatedCommit;
  const source = { url: `https://github.com/ssupt/omarchy-bluetooth-audio/blob/${rev}/README.md`, revision: rev, path: "README.md", evidence: "README.md lines 1-1:\nBluetooth audio controls." };
  const registry = {
    status: "available", retiredPluginIds: [], repositoryMigrations: [bt],
    sourceIdentities: {
      "ssupt.bluetooth-audio": { repo: "https://github.com/luoshuu/omarchy-bluetooth-audio", repositoryIdentity: { schemaVersion: 1, nodeId: bt.nodeId, databaseId: bt.databaseId, previousRepositories: [bt.fromRepository] } }
    }
  };
  const observed = await captureEvidence({
    catalog: [{ id: "ssupt.bluetooth-audio", repo: "https://github.com/luoshuu/omarchy-bluetooth-audio", upstreamObservedCommit: bt.observedHeadCommit }],
    taskReviews: { schemaVersion: 2, assignments: [{ pluginId: "ssupt.bluetooth-audio", typeId: "bluetooth", decision: "qualified", provenance: "repository-evidence", contractVersion: 1, source }] },
    pluginProfiles: { schemaVersion: 1, plugins: { "ssupt.bluetooth-audio": { requirementsStatus: "reviewed", requirements: [], reviewedAt: "2026-11-01", sources: [source] } } },
    registry,
    now: new Date("2026-12-16T12:00:00Z"),
    fetchImpl: async (url) => {
      if (url.endsWith("/repos/luoshuu/omarchy-bluetooth-audio")) return new Response(JSON.stringify({ full_name: "luoshuu/omarchy-bluetooth-audio", node_id: bt.nodeId, id: bt.databaseId }));
      return new Response(JSON.stringify({ sha: url.split("/").at(-1) }));
    }
  });
  assert.equal(observed.plugins["ssupt.bluetooth-audio"].status, "migration-pending");
  assert.equal(observed.plugins["ssupt.bluetooth-audio"].migration.verified, true);
  assert.equal(observed.completed, 1);
});
