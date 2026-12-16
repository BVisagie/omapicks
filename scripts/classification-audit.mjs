import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditClassifications, checksum, renderClassificationAudit } from "../build/classification-audit.mjs";
import { LEGACY_METHODOLOGY_VERSION, methodologyVersions, methodologyFor } from "../build/methodology.mjs";
import { CLASSIFICATION_VERSION, METHODOLOGY } from "../build/rank.mjs";
import { boundedFetch, codeRevision, fetchJson, fetchRetirements, validateFeeds } from "../build/refresh.mjs";

import { captureEvidence } from "../build/evidence.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
async function json(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (e) { if (e.code === "ENOENT" && fallback !== undefined) return fallback; throw e; }
}

export async function runAudit({ root = ROOT, inputFile, baselineFile, baselineVersion = CLASSIFICATION_VERSION, output = path.join(root, "tmp", "classification-audit"), fetchImpl = fetch } = {}) {
  let inputs;
  if (inputFile) {
    inputs = await json(inputFile);
    if (![2, CLASSIFICATION_VERSION].includes(inputs.classificationVersion)) throw new Error("Replay requires the classifier version recorded in inputs.json");
    // Inputs captured before methodology versions were recorded came from the 1.0.0 rules.
    const recorded = inputs.methodologyVersion ?? LEGACY_METHODOLOGY_VERSION;
    if (!methodologyVersions().includes(recorded)) {
      throw new Error(`Replay requires methodology ${JSON.stringify(recorded)} recorded in inputs.json, which this revision does not define; check out revision ${inputs.codeRevision ?? "that captured the inputs"}`);
    }
  } else {
    const [catalog, stats, registry, taxonomy, taskReviews, previous, previousState, previousReviewQueue] = await Promise.all([
      fetchJson("https://plugins.omarchy.org/catalog.json", { fetchImpl: (url, options) => boundedFetch(fetchImpl, url, options) }),
      fetchJson("https://api.omarchyplugins.com/v1/stats", { fetchImpl: (url, options) => boundedFetch(fetchImpl, url, options) }),
      fetchRetirements(fetchImpl),
      json(path.join(root, "data", "app-types.json")),
      json(path.join(root, "data", "task-reviews.json"), { schemaVersion: 1, assignments: [] }),
      json(path.join(root, "data", "rankings.json")),
      json(path.join(root, "data", "classification-state.json"), null),
      json(path.join(root, "data", "task-review-queue.json"), null)
    ]);
    const pluginProfiles = await json(path.join(root, "data", "plugin-profiles.json"), { schemaVersion: 1, plugins: {} });
    const now = new Date();
    const evidenceObservations = await captureEvidence({ catalog: catalog.body.plugins, taskReviews, pluginProfiles, taxonomy, registry, now, fetchImpl, recheck: METHODOLOGY.eligibility.recheckGrace ?? null, version: METHODOLOGY.eligibility.evidenceV2 ? 2 : 1 });
    inputs = { pluginProfiles, evidenceObservations, schemaVersion: 1, classificationVersion: CLASSIFICATION_VERSION, methodologyVersion: METHODOLOGY.version, codeRevision: codeRevision(root), now: now.toISOString(), catalog, stats, registry, taxonomy, taskReviews, previous, previousState, previousReviewQueue,
      baselineTaxonomy: baselineFile ? await json(baselineFile) : null, baselineVersion };
  }
  const methodology = methodologyFor(inputs.methodologyVersion ?? LEGACY_METHODOLOGY_VERSION);
  validateFeeds(inputs.catalog.body, inputs.stats.body, 1000, inputs.previous, { previousState: inputs.previousState ?? null, registry: inputs.registry ?? null, requireCompatCoverage: Boolean(methodology?.eligibility?.omarchyCompat) });
  const report = auditClassifications({ ...inputs, catalog: inputs.catalog.body.plugins, stats: inputs.stats.body.plugins, now: new Date(inputs.now), methodology });
  report.inputsHash = checksum(inputs);
  await mkdir(output, { recursive: true });
  for (const [name, value] of Object.entries({ "inputs.json": inputs, "report.json": report, "state.json": report.state })) await writeFile(path.join(output, name), JSON.stringify(value, null, 2) + "\n");
  await writeFile(path.join(output, "report.md"), renderClassificationAudit(report));
  console.log(`Category audit: ${report.counts.changed} changed listings, ${report.counts.unresolved} held assignments. ${output}/report.md`);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const allowed = new Set(["--input", "--baseline", "--baseline-version", "--output"]);
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.has(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Unknown or incomplete option: ${args[i]}`);
    options[args[i]] = args[i + 1];
  }
  const baselineVersion = Number(options["--baseline-version"] ?? CLASSIFICATION_VERSION);
  if (![1, 2, CLASSIFICATION_VERSION].includes(baselineVersion)) throw new Error("Unsupported baseline classifier version");
  await runAudit({ inputFile: options["--input"], baselineFile: options["--baseline"], baselineVersion, output: options["--output"] });
}
