import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { auditDiscoveryRecall, readDiscoveryFixture } from "../scripts/audit-discovery-recall.mjs";
import { classifyPlugin, prepareTaxonomy } from "../build/rank.mjs";

const fixture = await readDiscoveryFixture();
const taxonomy = JSON.parse(await readFile(new URL("../data/app-types.json", import.meta.url)));
const report = JSON.parse(await readFile(new URL("../docs/analysis/2026-10-30-discovery-recall.json", import.meta.url)));
const expectations = JSON.parse(await readFile(new URL("./fixtures/discovery-expectations.json", import.meta.url))).assignments;
// The dated report records the editorial decisions of its 30 October capture. Later reviews
// must not rewrite it, so it replays against the decisions captured with it. Categories added
// after the capture are outside its scope: it replays the current rules for the categories
// that existed then, so a change to one of those still fails here.
const captured = JSON.parse(gunzipSync(await readFile(new URL("./fixtures/task-coherence-migration.json.gz", import.meta.url))));
const capturedReviews = captured.taskReviews;
const capturedTypes = new Set(captured.taxonomy.types.map((type) => type.id));
const laterTypes = new Set(taxonomy.types.map((type) => type.id).filter((id) => !capturedTypes.has(id)));
const capturedScope = {
  ...taxonomy,
  types: taxonomy.types.filter((type) => !laterTypes.has(type.id)),
  overrides: {
    ...taxonomy.overrides,
    ...Object.fromEntries(["discoveryExclude", "discoveryInclude"].map((field) =>
      [field, (taxonomy.overrides?.[field] ?? []).filter((entry) => !laterTypes.has(entry.typeId))]))
  }
};
const capturedExpectations = expectations.filter((entry) => !laterTypes.has(entry.typeId));

test("dated discovery recall report and baseline classifier assignments replay unchanged", () => {
  assert.deepEqual(auditDiscoveryRecall(fixture, capturedScope, capturedExpectations, capturedReviews), report);
  const baseline = prepareTaxonomy(fixture.baselineTaxonomy);
  const baselineMatches = fixture.plugins.flatMap((plugin) => classifyPlugin(plugin, baseline).map((typeId) => `${plugin.id}/${typeId}`)).sort();
  const recordedMatches = fixture.baselineAssignments.filter((assignment) => assignment.origins.includes("same-catalog-baseline-classifier"))
    .map((assignment) => `${assignment.pluginId}/${assignment.typeId}`).sort();
  assert.deepEqual(recordedMatches, baselineMatches, "every same-catalog baseline classifier match is retained");
});
