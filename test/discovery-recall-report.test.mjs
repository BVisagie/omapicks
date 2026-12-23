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
// Replay current rules and listing exceptions within the original editorial scope.
// The full current inventory, including later additions, is tested in discovery-recall.test.mjs.
const captured = JSON.parse(gunzipSync(await readFile(new URL("./fixtures/task-coherence-migration.json.gz", import.meta.url))));
const capturedReviews = captured.taskReviews;
const capturedTypes = new Set(captured.taxonomy.types.map((type) => type.id));
const key = ({ pluginId, typeId }) => `${pluginId}/${typeId}`;
function capturedCuration(field) {
  const keys = new Set(captured.taxonomy.overrides[field].map(key));
  return taxonomy.overrides[field].filter((entry) => keys.has(key(entry)));
}
const capturedScope = {
  ...taxonomy,
  types: taxonomy.types.filter((type) => capturedTypes.has(type.id)),
  overrides: {
    ...taxonomy.overrides,
    discoveryExclude: capturedCuration("discoveryExclude"),
    discoveryInclude: capturedCuration("discoveryInclude")
  }
};
// Only the assignment IDs come from the report. All judgments come from the independent fixture.
const capturedAssignments = new Set(report.decisions.map(key));
const capturedExpectations = expectations.filter((entry) => capturedAssignments.has(key(entry)));

test("dated discovery recall report and baseline classifier assignments replay unchanged", () => {
  assert.deepEqual(auditDiscoveryRecall(fixture, capturedScope, capturedExpectations, capturedReviews), report);
  const baseline = prepareTaxonomy(fixture.baselineTaxonomy);
  const baselineMatches = fixture.plugins.flatMap((plugin) => classifyPlugin(plugin, baseline).map((typeId) => `${plugin.id}/${typeId}`)).sort();
  const recordedMatches = fixture.baselineAssignments.filter((assignment) => assignment.origins.includes("same-catalog-baseline-classifier"))
    .map((assignment) => `${assignment.pluginId}/${assignment.typeId}`).sort();
  assert.deepEqual(recordedMatches, baselineMatches, "every same-catalog baseline classifier match is retained");
});
