import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { compatibleState, eligibleStateRuns, restoreReviewState } from "../scripts/restore-review-state.mjs";
import { stageCandidate } from "../scripts/review-evidence.mjs";
import { validatePublication } from "../scripts/publication.mjs";
import { methodologyFor } from "../build/methodology.mjs";
import { ALGORITHM_VERSION } from "../scripts/category-discovery.mjs";
import { findStateFile, restoreState } from "../scripts/restore-category-state.mjs";

test("artifact paths cannot inject workflow variables or follow symlinks", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "omapicks-review-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "download"), destination = path.join(root, "restored/state.json"), envFile = path.join(root, "env");
  const nested = path.join(directory, "nested\nINJECTED=true");
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, "state.json"), "{}");
  assert.equal(await restoreState({ directory, destination, envFile }), true);
  assert.equal(await readFile(envFile, "utf8"), `DISCOVERY_PREVIOUS=${destination}\n`);
  await symlink(destination, path.join(directory, "linked-state.json"));
  await assert.rejects(findStateFile(directory), /symlinks/);
});

test("discovery restore accepts only recent compatible complete observations", () => {
  const now = new Date("2026-10-29T12:00:00Z");
  const state = { schemaVersion: 1, observations: [{ at: "2026-10-27T12:00:00Z", settingsHash: "current", groups: [{ id: "test", repositories: ["github.com/example/tool"] }] }] };
  assert.equal(compatibleState(state, "current", now), true);
  assert.equal(compatibleState(state, "old", now), false);
  assert.equal(compatibleState(state, "current", new Date("2026-12-01")), false);
  assert.equal(compatibleState({ ...state, observations: [{ ...state.observations[0], groups: null }] }, "current", now), false);
  assert.equal(compatibleState({ ...state, observations: [null] }, "current", now), false);
  assert.equal(compatibleState({ ...state, observations: [{ ...state.observations[0], groups: [null] }] }, "current", now), false);
});

test("branch experiments and incomplete runs cannot become canonical discovery state", () => {
  const good = { id: 1, head_branch: "default", conclusion: "success", event: "schedule", path: ".github/workflows/review-evidence.yml", created_at: "2026-10-27" };
  assert.deepEqual(eligibleStateRuns([good, { ...good, id: 2, head_branch: "experiment" }, { ...good, id: 3, event: "pull_request" }, { ...good, id: 4, conclusion: "failure" }, { ...good, id: 5, path: ".github/workflows/ci.yml" }], "default", 9), [good]);
  assert.deepEqual(eligibleStateRuns([good], "default", 1), []);
});

test("restoration searches past incompatible artifacts and surfaces API failures", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "omapicks-review-state-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "data"));
  const taxonomy = { types: [] }, config = { decisions: [] };
  await writeFile(path.join(root, "data/app-types.json"), JSON.stringify(taxonomy));
  await writeFile(path.join(root, "data/category-discovery.json"), JSON.stringify(config));
  const settingsHash = createHash("sha256").update(JSON.stringify({ version: ALGORITHM_VERSION, taxonomy, config })).digest("hex");
  const base = { head_branch: "main", conclusion: "success", event: "schedule", path: ".github/workflows/review-evidence.yml" };
  const gh = (args) => {
    if (args[0] === "api" && args[1].includes("/actions/runs?")) return JSON.stringify({ workflow_runs: [{ ...base, id: 2, created_at: "2026-10-28" }, { ...base, id: 1, created_at: "2026-10-27" }] });
    if (args[0] === "api") return JSON.stringify({ artifacts: [{ name: "category-discovery-state", expired: false, size_in_bytes: 1000 }] });
    const destination = args[args.indexOf("--dir") + 1];
    mkdirSync(destination, { recursive: true });
    writeFileSync(path.join(destination, "state.json"), JSON.stringify({ schemaVersion: 1, observations: [{ at: new Date(Date.now() - 1000).toISOString(), settingsHash: args[2] === "1" ? settingsHash : "incompatible", groups: [] }] }));
    return "";
  };
  const envFile = path.join(root, "env");
  assert.match(await restoreReviewState({ root, repository: "example/repo", branch: "main", currentRun: 3, envFile, gh }), /run 1/);
  assert.match(await readFile(envFile, "utf8"), /DISCOVERY_PREVIOUS=/);
  await assert.rejects(restoreReviewState({ root, repository: "example/repo", branch: "main", envFile, gh: () => { throw new Error("API unavailable"); } }), /API unavailable/);
});

test("research stages candidate pages separately without mutating published inputs", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "omapicks-review-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of ["build", "scripts", "site", "data/history", "docs", "functions", "workers", "test", "e2e", ".github", "node_modules"]) await mkdir(path.join(root, directory), { recursive: true });
  await writeFile(path.join(root, "workers/index.mjs"), "export default {};\n");
  for (const file of [".nvmrc", ".node-version", "package.json", "package-lock.json", "playwright.config.mjs"]) await writeFile(path.join(root, file), "{}");
  const before = { week: "2026-W43", types: [] }, candidate = { week: "2026-W44", generatedAt: "2026-10-29T12:00:00Z", types: [] };
  await writeFile(path.join(root, "data/rankings.json"), JSON.stringify(before));
  const catalog = { stateSchemaVersion: 2, generatedAt: candidate.generatedAt, plugins: Array.from({ length: 1000 }, (_, i) => ({ id: `plugin-${i}`, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready", issues: [] } })) };
  const output = path.join(root, "tmp/stage");
  await stageCandidate({ root, output, result: { rankings: candidate, auditInputs: { previous: before, now: candidate.generatedAt, catalog: { body: catalog } }, changes: [], weeklyRunnerUpChanges: [], reviewQueue: { assignments: [] } } });
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "data/rankings.json"), "utf8")), before);
  assert.deepEqual(JSON.parse(await readFile(path.join(output, "data/rankings.json"), "utf8")), candidate);
  assert.equal(JSON.parse(await readFile(path.join(output, "data/availability.json"), "utf8")).rankingsGeneratedAt, candidate.generatedAt);
  assert.equal(await readFile(path.join(output, "workers/index.mjs"), "utf8"), "export default {};\n");
});

test("stageCandidate mirrors weekly publication artifacts (stripped history images, superseded publications, state, report) and fits publication budget", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "omapicks-stage-parity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of ["build", "scripts", "site", "data/history", "docs", "functions", "workers", "test", "e2e", ".github", "node_modules"]) await mkdir(path.join(root, directory), { recursive: true });
  for (const file of [".nvmrc", ".node-version", "package.json", "package-lock.json", "playwright.config.mjs"]) await writeFile(path.join(root, file), "{}");
  const before = {
    week: "2026-W51",
    methodologyVersion: "1.5.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [{ id: "weather", winner: { id: "p1", previewSource: "https://plugins.omarchy.org/a.webp", localImage: "assets/plugins/p1-abc.webp" } }]
  };
  const candidate = {
    week: "2026-W51",
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-16T06:17:00Z",
    types: [{
      id: "weather",
      winner: { id: "p1", name: "P1", previewSource: "https://plugins.omarchy.org/a.webp", localImage: null, repository: "https://github.com/example/p1" },
      runnerUp: null,
      alternatives: [{ id: "p3", name: "P3", previewSource: "https://plugins.omarchy.org/c.webp", localImage: "assets/plugins/p3-def.webp", repository: "https://github.com/example/p3" }]
    }]
  };
  await writeFile(path.join(root, "data/rankings.json"), JSON.stringify(before));
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: candidate.generatedAt,
    plugins: Array.from({ length: 1000 }, (_, i) => ({
      id: i === 0 ? "p1" : i === 1 ? "p3" : `plugin-${i}`,
      repo: `https://github.com/example/${i === 0 ? "p1" : i === 1 ? "p3" : `plugin-${i}`}`,
      installAvailable: true,
      installCommand: `omarchy plugin add https://github.com/example/p${i}.git`,
      upstreamCheckStatus: "passed",
      omarchyCompat: { status: "ready", issues: [] }
    }))
  };
  const output = path.join(root, "tmp/stage");
  const baseline = { week: "2026-W51", generatedAt: before.generatedAt, methodologyVersion: "1.5.0" };
  const state = {
    schemaVersion: 1,
    classificationVersion: 3,
    generatedAt: candidate.generatedAt,
    taxonomyHash: "tax-hash",
    plugins: catalog.plugins.map((plugin) => ({ id: plugin.id, typeIds: plugin.id === "p1" ? ["weather"] : [] }))
  };
  await stageCandidate({
    root,
    output,
    result: {
      week: "2026-W51",
      methodology: methodologyFor("2.0.0"),
      rankings: candidate,
      report: { schemaVersion: 1, uniqueUnclassifiedCount: 10 },
      classificationAudit: { state },
      auditInputs: { previous: before, now: candidate.generatedAt, catalog: { body: catalog }, registry: { status: "available", retiredPluginIds: [], repositoryMigrations: [], sourceIdentities: {} } },
      changes: [],
      weeklyRunnerUpChanges: [],
      weeklyCategoryChanges: [{ kind: "clarified", from: { id: "weather", name: "Weather" }, to: [{ id: "weather", name: "Weather" }], reason: "Test" }],
      publications: { supersededPublications: [{ ...before, superseded: true }], publicationBaseline: baseline },
      reviewQueue: { schemaVersion: 1, assignments: [], graceHistory: {} }
    }
  });
  const stagedRankings = JSON.parse(await readFile(path.join(output, "data/rankings.json"), "utf8"));
  const stagedHistory = JSON.parse(await readFile(path.join(output, "data/history/2026-W51.json"), "utf8"));
  const stagedChangelog = JSON.parse(await readFile(path.join(output, "data/changelog.json"), "utf8"));
  const stagedState = JSON.parse(await readFile(path.join(output, "data/classification-state.json"), "utf8"));
  const stagedReport = JSON.parse(await readFile(path.join(output, "data/unclassified-report.json"), "utf8"));
  assert.equal(stagedRankings.types[0].winner.localImage, "assets/plugins/p1-abc.webp");
  assert.equal(stagedHistory.types[0].winner.localImage, null, "history strips localImage from slot 1");
  assert.equal(stagedHistory.types[0].alternatives[0].localImage, null, "history strips localImage from slot 3");
  assert.equal(stagedHistory.supersededPublications.length, 1);
  assert.equal(stagedHistory.categoryChanges.length, 1);
  assert.deepEqual(stagedChangelog.publicationBaseline, baseline);
  assert.equal(stagedChangelog.categoryChanges.length, 1);
  assert.equal(stagedState.plugins.length, 1000);
  assert.equal(stagedReport.uniqueUnclassifiedCount, 10);

  // Verify the staged weekly artifact set passes publication manifest schema/size/path validation.
  const files = [
    "data/rankings.json",
    "data/history/2026-W51.json",
    "data/changelog.json",
    "data/unclassified-report.json",
    "data/classification-state.json",
    "data/task-review-queue.json",
    "data/availability.json"
  ];
  const changes = await Promise.all(files.map(async (file) => {
    const bytes = await readFile(path.join(output, file));
    return { path: file, content: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
  }));
  const baseSha = "a".repeat(40);
  const manifest = validatePublication({ schemaVersion: 1, mode: "weekly", baseSha, week: "2026-W51", changes }, { mode: "weekly", baseSha, week: "2026-W51" });
  assert.equal(manifest.changes.length, 7);

  // Also exercise added and deleted preview assets under data/assets/plugins/*.webp in weekly publication validation.
  const webpBytes = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ");
  const withAssets = validatePublication({
    schemaVersion: 1,
    mode: "weekly",
    baseSha,
    week: "2026-W51",
    changes: [
      ...changes,
      { path: "data/assets/plugins/p3-def123456789.webp", content: webpBytes.toString("base64"), sha256: createHash("sha256").update(webpBytes).digest("hex") }
    ],
    deletions: ["data/assets/plugins/p1-old123456789.webp"]
  }, { mode: "weekly", baseSha, week: "2026-W51" });
  assert.equal(withAssets.changes.length, 8);
  assert.deepEqual(withAssets.deletions, ["data/assets/plugins/p1-old123456789.webp"]);
});
