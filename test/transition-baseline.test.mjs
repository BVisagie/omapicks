import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("QA policy fixture captures real tri-state compatibility, installation layouts, and Stage 4 migrations", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/qa-policy-2026-12-16.json", import.meta.url), "utf8"));
  assert.equal(fixture.plugins.readyCommand.omarchyCompat.status, "ready");
  assert.equal(fixture.plugins.needsFixes.omarchyCompat.status, "needs-fixes");
  assert.ok(fixture.plugins.needsFixes.omarchyCompat.issues.includes("qt612-unqualified-color"));
  assert.equal(fixture.plugins.compatOmitted.omarchyCompat, undefined);
  assert.equal(fixture.plugins.manualRootReady.installAvailable, false);
  assert.equal(fixture.plugins.manualRootReady.repositoryLayout, "root-plugin");
  assert.equal(fixture.plugins.manualMonorepo.repositoryLayout, "monorepo");
  assert.equal(fixture.plugins.shellSuite.repositoryLayout, "suite");
  assert.equal(fixture.migrations.crossOwnerTransfer.nodeId, "R_kgDOT4a62Q");
  assert.equal(fixture.migrations.crossOwnerTransfer.databaseId, 1334229721);
  assert.equal(fixture.migrations.multiHopSameOwner.length, 2);
  assert.equal(fixture.migrations.roundTripTransfer.length, 2);
});

test("committed W51 classification state matches rankings catalog baseline membership", async () => {
  const rankings = JSON.parse(await readFile(new URL("../data/rankings.json", import.meta.url), "utf8"));
  const state = JSON.parse(await readFile(new URL("../data/classification-state.json", import.meta.url), "utf8"));
  assert.equal(Array.isArray(state.plugins), true);
  assert.equal(state.plugins.length, rankings.source.catalog.count);
  assert.equal(new Set(state.plugins.map((entry) => entry.id)).size, state.plugins.length);
  assert.equal(state.generatedAt, rankings.generatedAt);
  assert.equal(state.taxonomyHash, rankings.source.taxonomy.sha256);
});
