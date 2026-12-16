import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { auditClassifications } from "../build/classification-audit.mjs";
import { availabilityFor } from "../build/availability.mjs";
import { canShowInstallControl } from "../build/compatibility.mjs";
import {
  canonicalManifestPath,
  captureEvidence,
  checkPassages,
  diffTrees,
  evaluateSourceObservation,
  evidenceHash,
  isSensitiveEntry,
  isSensitivePath,
  isValidManifestPath,
  validateProfiles
} from "../build/evidence.mjs";
import { deriveMethodology, methodologyFor } from "../build/methodology.mjs";
import { rankPlugins } from "../build/rank.mjs";
import { assertTaskQualifiedSnapshot, graceHistoryKey, taskMetadataHash, updateTaskReviewQueue } from "../build/task-fit.mjs";
import { collectCitations } from "../scripts/capture-review-evidence.mjs";
import { compareMethodologies } from "../scripts/compare-methodologies.mjs";
import { compareTaskFit } from "../scripts/compare-task-fit.mjs";
import { applyRecheck, classifyRiskTier, nextScheduledPublication, parseArgs, prepareRecheck, recheckUrgency, selectRechecks } from "../scripts/recheck-reviews.mjs";

const REV1 = "a".repeat(40);
const REV2 = "b".repeat(40);
const REV3 = "c".repeat(40);
const SHA_A = "1".repeat(40);
const SHA_B = "2".repeat(40);
const SHA_C = "3".repeat(40);
const SHA_D = "4".repeat(40);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const V2_METHOD = deriveMethodology(methodologyFor("1.5.0"), {
  eligibility: {
    upstreamHealth: true,
    requireHealthPassed: true,
    omarchyCompat: true,
    allowManualRoot: true,
    reviewedTaskEvidence: true,
    repositoryEvidence: true,
    evidenceV2: true,
    sourceMaxAgeDays: 8,
    nonMaterialAuditQueueDays: 60,
    nonMaterialAuditMaxDays: 90,
    taskCoherence: true,
    suppressInstallInGrace: true,
    recheckGrace: { publications: 2, manifestKeys: ["entryPoints", "kinds"] }
  },
  selection: { displayedPicks: 3 }
}, "v2-test");

const NOW = new Date("2026-12-16T12:00:00Z");
const REPO = "https://github.com/example/multi";
const README = "# Multi\n\nCaptures screenshots cleanly.\nRequires grim.\n";
const DOC_B = "# Secondary\n\nRecords desktop video.\n";
const INSTALL_DOC = "# Install\n\nCopy files into ~/.config/omarchy/plugins/example.multi.\n";

const makeSource = (path, lines, text, revision = REV1, repo = REPO, body = null) => ({
  url: `${repo}/blob/${revision}/${path}`,
  revision,
  path,
  ...(body != null ? { sha256: sha256(body) } : {}),
  evidence: `${path} lines ${lines}:\n${text}`
});

const basePlugin = {
  id: "example.multi",
  name: "Multi Tool",
  description: "Screenshots and screen recording",
  repo: REPO,
  installAvailable: true,
  installCommand: `omarchy plugin add ${REPO}`,
  repositoryLayout: "root-plugin",
  manifestPath: "manifest.json",
  upstreamObservedCommit: REV2,
  upstreamCheckStatus: "passed",
  verificationStatus: "verified",
  verificationCoverage: "snapshot-verified",
  omarchyCompat: { status: "ready", issues: [] }
};

const taxonomy = {
  schemaVersion: 1,
  types: [
    { id: "capture", name: "Capture", include: ["screenshots"], contract: { version: 1, outcome: "Capture screenshots cleanly", capabilitySets: [["capture"]] } },
    { id: "record", name: "Record", include: ["recording"], contract: { version: 1, outcome: "Record desktop screen video", capabilitySets: [["record"]] } }
  ]
};

const reviewA = (p = basePlugin, reviewedAt = "2026-12-01") => ({
  pluginId: p.id, typeId: "capture", contractVersion: 1, metadataHash: taskMetadataHash(p),
  decision: "qualified", role: "core", capabilities: ["capture"], constraints: [],
  reason: "Captures screenshots cleanly from the desktop.", reviewedAt,
  provenance: "repository-evidence", source: makeSource("README.md", "3-3", "Captures screenshots cleanly.", REV1, p.repo, README)
});
const reviewB = (p = basePlugin, reviewedAt = "2026-12-01") => ({
  pluginId: p.id, typeId: "record", contractVersion: 1, metadataHash: taskMetadataHash(p),
  decision: "qualified", role: "core", capabilities: ["record"], constraints: [],
  reason: "Records desktop video smoothly.", reviewedAt,
  provenance: "repository-evidence", source: makeSource("docs/b.md", "3-3", "Records desktop video.", REV1, p.repo, DOC_B)
});
const makeProfile = (p = basePlugin, extra = {}) => ({
  repository: p.repo,
  requirementsStatus: "reviewed",
  requirements: ["Requires grim."],
  reviewedAt: "2026-12-01",
  sources: [makeSource("README.md", "4-4", "Requires grim.", REV1, p.repo, README)],
  ...extra
});

const baseTree = {
  truncated: false,
  tree: [
    { path: "README.md", type: "blob", mode: "100644", sha: SHA_A },
    { path: "docs/b.md", type: "blob", mode: "100644", sha: SHA_B },
    { path: "Main.qml", type: "blob", mode: "100644", sha: SHA_C },
    { path: "manifest.json", type: "blob", mode: "100644", sha: SHA_D }
  ]
};

test("sensitive-file policy runs before doc/media exclusions and catches modes, symlinks, submodules, scripts and workflows", () => {
  assert.equal(isSensitiveEntry({ path: "docs/notes.md", mode: "100644", type: "blob" }), false);
  assert.equal(isSensitiveEntry({ path: "preview.png", mode: "100644", type: "blob" }), false);
  assert.equal(isSensitiveEntry({ path: "LICENSE", mode: "100644", type: "blob" }), false);
  assert.equal(isSensitiveEntry({ path: "Main.qml", mode: "100644", type: "blob" }), false);

  for (const entry of [
    { path: "docs/README.md", mode: "100755", type: "blob" },
    { path: "assets/preview.png", mode: "120000", type: "blob" },
    { path: "vendor/dep", mode: "160000", type: "commit" },
    { path: ".github/workflows/ci.yml", mode: "100644", type: "blob" },
    { path: "docs/install.sh", mode: "100644", type: "blob" },
    { path: "bin/helper", mode: "100644", type: "blob" },
    { path: "package.json", mode: "100644", type: "blob" },
    { path: "PKGBUILD", mode: "100644", type: "blob" },
    { path: "systemd/foo.service", mode: "100644", type: "blob" },
    { path: "nested/manifest.json", mode: "100644", type: "blob" },
    { path: "docs/deno.lock", mode: "100644", type: "blob" },
    { path: "docs/build.gradle", mode: "100644", type: "blob" },
    { path: "docs/pkg.install", mode: "100644", type: "blob" },
    { path: "docs/.bashrc", mode: "100644", type: "blob" },
    { path: "docs/.gitlab-ci.yml", mode: "100644", type: "blob" },
    { path: "docs/.envrc", mode: "100644", type: "blob" },
    { path: "docs/build.rs", mode: "100644", type: "blob" },
    { path: "docs/init.tcl", mode: "100644", type: "blob" },
    { path: "docs/.gitea/workflows/build.yml", mode: "100644", type: "blob" },
    { path: "docs/foo.mount", mode: "100644", type: "blob" },
    { path: "docs/.bash_aliases", mode: "100644", type: "blob" },
    { path: "docs/Makefile.am", mode: "100644", type: "blob" },
    { path: "docs/Makefile.in", mode: "100644", type: "blob" },
    { path: "docs/Directory.Build.targets", mode: "100644", type: "blob" },
    { path: "docs/run.exs", mode: "100644", type: "blob" },
    { path: "docs/BUILD.gn", mode: "100644", type: "blob" },
    { path: "docs/Package.swift", mode: "100644", type: "blob" },
    { path: "docs/CMakePresets.json", mode: "100644", type: "blob" },
    { path: "docs/gradle.properties", mode: "100644", type: "blob" },
    { path: "docs/gradle/wrapper/gradle-wrapper.properties", mode: "100644", type: "blob" },
    { path: "docs/meson.options", mode: "100644", type: "blob" },
    { path: "docs/Package.resolved", mode: "100644", type: "blob" },
    { path: "docs/build.zig", mode: "100644", type: "blob" },
    { path: "docs/magefile.go", mode: "100644", type: "blob" },
    { path: "scripts/.gitignore", mode: "100644", type: "blob" },
    { path: "hooks/.gitignore", mode: "100644", type: "blob" },
    { path: "ci/.gitkeep", mode: "100644", type: "blob" },
    { path: "systemd/.nomedia", mode: "100644", type: "blob" },
    { path: "magefiles/generate.go", mode: "100644", type: "blob" },
    { path: "xtask/src/main.rs", mode: "100644", type: "blob" }
  ]) {
    assert.equal(isSensitiveEntry(entry, "manifest.json"), true, `${entry.path} (${entry.mode}/${entry.type}) must be sensitive`);
    assert.equal(isSensitivePath(entry.path, { mode: entry.mode, type: entry.type, manifestPath: "manifest.json" }), true);
  }
  assert.equal(isSensitiveEntry({ path: "src/main.rs", mode: "100644", type: "blob" }, "manifest.json"), false);
  assert.equal(isSensitiveEntry({ path: ".gitignore", mode: "100644", type: "blob" }, "manifest.json"), false);

  // Canonical nested manifestPath is NOT treated as a foreign manifest.
  assert.equal(isSensitiveEntry({ path: "nested/manifest.json", mode: "100644", type: "blob" }, "nested/manifest.json"), false);
  assert.equal(canonicalManifestPath({ manifestPath: "/sub/manifest.json" }), "sub/manifest.json");
  assert.equal(canonicalManifestPath({ manifestPath: "../escape/manifest.json" }), "manifest.json");

  const mutated = {
    truncated: false,
    tree: [...baseTree.tree, { path: "docs/evil.md", type: "blob", mode: "100755", sha: "9".repeat(40) }]
  };
  const diff = diffTrees(baseTree, mutated);
  assert.deepEqual(diff.sensitiveChanges, ["docs/evil.md"]);
  assert.equal(diff.implementationChanged, true);
});

test("schema v2 auto-revalidates canonical manifest version-only patches and enforces 60d/90d editorial audit ceilings", async () => {
  const afterTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "manifest.json" ? { ...e, sha: "f".repeat(40) } : e)
  };
  const files = {
    [`${REV1}/manifest.json`]: '{"version":"1.0.0","entryPoints":{"barWidget":"Main.qml"},"kinds":["bar-widget"]}',
    [`${REV2}/manifest.json`]: '{"kinds":["bar-widget"],"entryPoints":{"barWidget":"Main.qml"},"version":"1.0.1"}'
  };
  const fetchImpl = async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
    const key = Object.keys(files).find((k) => url.endsWith(k));
    return key ? new Response(files[key]) : new Response("", { status: 404 });
  };
  const observations = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy,
    now: NOW,
    fetchImpl,
    version: 2,
    recheck: V2_METHOD.eligibility.recheckGrace
  });
  assert.equal(observations.schemaVersion, 2);
  const obs = observations.plugins[basePlugin.id];
  assert.equal(obs.status, "revalidated-non-material");
  assert.equal(obs.manifestVersionOnly, true);
  assert.deepEqual(obs.sensitiveChanges, []);

  // Fresh review (15d old) auto-revalidates cleanly without refreshing reviewedAt.
  const ranked = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: observations, now: NOW, methodology: V2_METHOD
  });
  const winner = ranked.rankings.types[0].winner;
  assert.equal(winner.id, basePlugin.id);
  assert.equal(winner.taskFit.evidenceStatus, "revalidated-non-material");
  assert.equal(winner.taskFit.reviewedAt, "2026-12-01");
  assert.equal(ranked.reviewQueue.length, 0);
  assertTaskQualifiedSnapshot(ranked.rankings, V2_METHOD);

  // At 65 days since editorial review: still qualified, but queued as audit-due.
  const day65 = new Date("2027-02-04T12:00:00Z");
  const obs65 = structuredClone(observations);
  obs65.plugins[basePlugin.id].checkedAt = day65.toISOString();
  const ranked65 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obs65, now: day65, methodology: V2_METHOD
  });
  assert.equal(ranked65.rankings.types[0].winner.id, basePlugin.id);
  assert.equal(ranked65.reviewQueue.find((r) => r.typeId === "capture")?.status, "audit-due");
  assertTaskQualifiedSnapshot(ranked65.rankings, V2_METHOD);

  // At 91 days since editorial review: exceeds 90-day ceiling -> stale-source!
  const day91 = new Date("2027-03-02T12:00:00Z");
  const obs91 = structuredClone(observations);
  obs91.plugins[basePlugin.id].checkedAt = day91.toISOString();
  const ranked91 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obs91, now: day91, methodology: V2_METHOD
  });
  assert.equal(ranked91.rankings.types[0].winner, null);
});

test("per-assignment citation isolation keeps unaffected category valid when another category's cited doc changes", async () => {
  const afterTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "docs/b.md" ? { ...e, sha: "e".repeat(40) } : e)
  };
  const fetchImpl = async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
    if (url.endsWith("docs/b.md")) return new Response("# Secondary\n\nRewritten completely.\n");
    return new Response("", { status: 404 });
  };
  const observations = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, fetchImpl, version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  assert.equal(observations.plugins[basePlugin.id].assignments.capture.unchanged, true);
  assert.equal(observations.plugins[basePlugin.id].assignments.record.unchanged, false);

  const ranked = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: observations, now: NOW, methodology: V2_METHOD
  });
  assert.equal(ranked.rankings.types.find((t) => t.id === "capture").winner?.id, basePlugin.id);
  assert.equal(ranked.rankings.types.find((t) => t.id === "record").winner, null);
  assertTaskQualifiedSnapshot(ranked.rankings, V2_METHOD);
});

test("hardened cumulative grace suppresses installs, rejects duplicates/sensitive edits, and never resets across displacement", async () => {
  assert.deepEqual(checkPassages("README.md lines 1-1:\nDup", "Dup\nDup\n"), { present: true, unique: false });
  assert.deepEqual(checkPassages("README.md lines 1-1:\nOnce", "Once\nOther\n"), { present: true, unique: true });

  const week0 = new Date("2026-12-07T12:00:00Z");
  const week1 = new Date("2026-12-14T12:00:00Z");
  const week2 = new Date("2026-12-21T12:00:00Z");
  const week3 = new Date("2026-12-28T12:00:00Z");

  const codeChangedTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "9".repeat(40) } : e)
  };
  const fetchTree = (after, readmeBody = README) => async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : after));
    if (url.endsWith("/README.md")) return new Response(readmeBody);
    return new Response("", { status: 404 });
  };

  // Week 0: clean current snapshot at REV1.
  const pluginW0 = { ...basePlugin, upstreamObservedCommit: REV1 };
  const obsW0 = await captureEvidence({
    catalog: [pluginW0], taskReviews: { schemaVersion: 2, assignments: [reviewA(pluginW0)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(pluginW0) } },
    taxonomy, now: week0, fetchImpl: fetchTree(baseTree), version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  // Exact-commit capture never fabricates uniqueMatch: true without reading raw text.
  assert.equal(obsW0.plugins[basePlugin.id].profileCitations.uniqueMatch, null);
  const runW0 = rankPlugins({
    catalog: [pluginW0], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(pluginW0)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(pluginW0) } },
    evidenceObservations: obsW0, now: week0, methodology: V2_METHOD
  });
  assert.equal(runW0.rankings.types[0].winner.id, basePlugin.id);

  // Week 1: Main.qml changed -> enters hardened grace; install control MUST be suppressed!
  const obsW1 = await captureEvidence({
    catalog: [basePlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: week1, fetchImpl: fetchTree(codeChangedTree), version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  assert.equal(obsW1.plugins[basePlugin.id].profileCitations.uniqueMatch, true);
  const runW1 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsW1, previous: runW0.rankings, now: week1, methodology: V2_METHOD
  });
  const gracedWinner = runW1.rankings.types[0].winner;
  assert.equal(gracedWinner.id, basePlugin.id);
  assert.equal(gracedWinner.taskFit.evidenceStatus, "recheck-pending");
  assert.equal(canShowInstallControl({ ...gracedWinner, availability: { status: "available", installationMode: "command", observedCommit: REV2, compatibility: { status: "ready" } } }, V2_METHOD), false);
  assert.equal(canShowInstallControl({ ...gracedWinner, availability: { status: "available", installationMode: "command", observedCommit: REV2, compatibility: { status: "ready" } } }, methodologyFor("1.5.0")), false);

  // Non-unique passage in an unchanged README MUST fail uniqueMatch verification and deny grace!
  const dupReadme = `${README}\nRequires grim.\n`;
  const obsDup = await captureEvidence({
    catalog: [basePlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: week1, fetchImpl: fetchTree(codeChangedTree, dupReadme), version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  assert.equal(obsDup.plugins[basePlugin.id].profileCitations.unchanged, true);
  assert.equal(obsDup.plugins[basePlugin.id].profileCitations.uniqueMatch, false);
  const runDup = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsDup, previous: runW0.rankings, now: week1, methodology: V2_METHOD
  });
  assert.equal(runDup.rankings.types[0].winner, null);
  assertTaskQualifiedSnapshot(runW1.rankings, V2_METHOD);

  const queueW1 = updateTaskReviewQueue(runW1.reviewQueue, null, week1.toISOString(), runW1.graceHistory);
  const gKey = graceHistoryKey(basePlugin.id, "capture", REV1, 1);
  assert.equal(queueW1.graceHistory[gKey].firstGraceAt, week1.toISOString());

  // Week 2: plugin temporarily fails upstream check -> displaced, yet graceHistory persists!
  const failedPlugin = { ...basePlugin, upstreamCheckStatus: "failed" };
  const runW2 = rankPlugins({
    catalog: [failedPlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsW1, previous: runW1.rankings, previousReviewQueue: queueW1, now: week2, methodology: V2_METHOD
  });
  assert.equal(runW2.rankings.types[0].winner, null);
  const queueW2 = updateTaskReviewQueue(runW2.reviewQueue, queueW1, week2.toISOString(), runW2.graceHistory);
  assert.equal(queueW2.graceHistory[gKey].firstGraceAt, week1.toISOString());

  // Week 3: even if injected back as previousPick at the same reviewRevision, cumulative grace (2 weeks) is exhausted!
  const obsW3 = structuredClone(obsW1);
  obsW3.plugins[basePlugin.id].checkedAt = week3.toISOString();
  const runW3 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsW3, previous: runW0.rankings, previousReviewQueue: queueW2, now: week3, methodology: V2_METHOD
  });
  assert.equal(runW3.rankings.types[0].winner, null);

  // Sensitive file addition blocks grace immediately on week 1.
  const sensitiveTree = {
    truncated: false,
    tree: [...baseTree.tree, { path: "scripts/postinstall.sh", type: "blob", mode: "100644", sha: "8".repeat(40) }]
  };
  const obsSensitive = await captureEvidence({
    catalog: [basePlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: week1, fetchImpl: fetchTree(sensitiveTree), version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  const runSensitive = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsSensitive, previous: runW0.rankings, now: week1, methodology: V2_METHOD
  });
  assert.equal(runSensitive.rankings.types[0].winner, null);
});

test("manual-install root plugins require pinned installationSource at the same commit and capture-review-evidence collects it", async () => {
  const manualPlugin = {
    ...basePlugin,
    id: "example.manual",
    installAvailable: false,
    installCommand: null,
    installNote: "Follow repository README manual install steps.",
    upstreamObservedCommit: REV1
  };
  const installSource = makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, REPO, INSTALL_DOC);
  const manualTree = {
    truncated: false,
    tree: [...baseTree.tree, { path: "INSTALL.md", type: "blob", mode: "100644", sha: "7".repeat(40) }]
  };
  const fetchImpl = async () => new Response(JSON.stringify(manualTree));

  // Without installationSource: enters research/queue as pending-requirements, cannot qualify.
  const profWithoutInstall = makeProfile(manualPlugin);
  const obsWithout = await captureEvidence({
    catalog: [manualPlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithoutInstall } },
    taxonomy, now: NOW, fetchImpl, version: 2
  });
  const unreviewed = rankPlugins({
    catalog: [manualPlugin], stats: {}, taxonomy,
    taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithoutInstall } },
    evidenceObservations: obsWithout, now: NOW, methodology: V2_METHOD
  });
  assert.equal(unreviewed.rankings.types[0].winner, null);
  assert.equal(unreviewed.reviewQueue[0].status, "pending-requirements");

  // With pinned installationSource at the same commit: qualifies and exposes manual instructionsUrl!
  const profWithInstall = makeProfile(manualPlugin, { installationMode: "manual", installationSource: installSource });
  const obsWith = await captureEvidence({
    catalog: [manualPlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithInstall } },
    taxonomy, now: NOW, fetchImpl, version: 2
  });
  const qualified = rankPlugins({
    catalog: [manualPlugin], stats: { [manualPlugin.id]: { hearts: 5 } }, taxonomy,
    taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithInstall } },
    evidenceObservations: obsWith, now: NOW, methodology: V2_METHOD
  });
  const winner = qualified.rankings.types[0].winner;
  assert.equal(winner.id, manualPlugin.id);
  assert.equal(winner.installation.mode, "manual");
  assert.equal(winner.installation.instructionsUrl, installSource.url);
  assert.equal(winner.taskFit.installationSource.url, installSource.url);
  assertTaskQualifiedSnapshot(qualified.rankings, V2_METHOD);

  // Installation mode switch (manual -> command) invalidates until re-reviewed.
  const switched = { ...manualPlugin, installAvailable: true, installCommand: `omarchy plugin add ${REPO}` };
  const afterSwitch = rankPlugins({
    catalog: [switched], stats: {}, taxonomy,
    taskReviews: { schemaVersion: 2, assignments: [reviewA(switched)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithInstall } },
    evidenceObservations: obsWith, now: NOW, methodology: V2_METHOD
  });
  assert.equal(afterSwitch.rankings.types[0].winner, null);

  // capture-review-evidence collects profile.installationSource.
  const collected = collectCitations({
    evaluation: { cases: [] },
    profiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: profWithInstall } },
    reviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] }
  });
  assert.ok(collected.some((c) => c.path === "INSTALL.md" && c.sha256 === installSource.sha256));
});

test("recheck-reviews --recover handles ready backlog, canonical manifestPath, installationSource, risk tiers, and migration transfers", async () => {
  assert.equal(parseArgs(["--input", "x.json", "--recover"]).recover, true);
  assert.equal(parseArgs(["--apply", "p.json", "--accept", "a", "--allow-transfer"]).allowTransfer, true);

  assert.equal(classifyRiskTier({ files: [{ path: "manifest.json" }], manifestPath: "manifest.json", manifestDiffKeys: [], sensitiveFiles: [], passagesUnchanged: true }), "non-material");
  assert.equal(classifyRiskTier({ files: [{ path: "Main.qml" }], manifestPath: "manifest.json", manifestDiffKeys: [], sensitiveFiles: [], passagesUnchanged: true }), "code-only");
  assert.equal(classifyRiskTier({ files: [{ path: "scripts/install.sh" }], manifestPath: "manifest.json", manifestDiffKeys: [], sensitiveFiles: ["scripts/install.sh"], passagesUnchanged: true }), "sensitive-or-structural");
  assert.equal(classifyRiskTier({ migration: { verified: true, ownerChanged: false } }), "migration-rename");
  assert.equal(classifyRiskTier({ migration: { verified: true, ownerChanged: true } }), "migration-transfer");

  const movedRepo = "https://github.com/newowner/multi";
  const movedPlugin = { ...basePlugin, id: "example.moved", repo: movedRepo, upstreamObservedCommit: REV2 };
  const oldMovedPlugin = { ...movedPlugin, repo: REPO };
  const brokenPlugin = { ...basePlugin, id: "example.broken", omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } };
  const installSource = makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, REPO, INSTALL_DOC);
  const profileMoved = makeProfile(oldMovedPlugin, { installationSource: installSource });
  const reviewMoved = reviewA(oldMovedPlugin);
  const obs = {
    plugins: {
      [movedPlugin.id]: {
        status: "migration-pending",
        repository: movedRepo,
        reviewRevision: REV1,
        currentRevision: REV2,
        migration: { verified: true, ownerChanged: true, fromRepository: REPO, toRepository: movedRepo }
      },
      [brokenPlugin.id]: { status: "changed", repository: brokenPlugin.repo, reviewRevision: REV1, currentRevision: REV2 }
    }
  };

  // --recover includes ready migration-pending plugin and skips needs-fixes plugin.
  const selected = selectRechecks({
    catalog: [movedPlugin, brokenPlugin],
    taskReviews: { assignments: [reviewMoved, reviewA(brokenPlugin)] },
    pluginProfiles: { plugins: { [movedPlugin.id]: profileMoved, [brokenPlugin.id]: makeProfile(brokenPlugin) } },
    evidenceObservations: obs,
    queue: { assignments: [] },
    limit: 30,
    recover: true
  });
  assert.deepEqual(selected.map((g) => g.plugin.id), [movedPlugin.id]);

  let compareCalls = 0;
  const compareCache = new Map();
  const files = {
    [`${REV2}/README.md`]: README,
    [`${REV2}/INSTALL.md`]: INSTALL_DOC,
    [`${REV1}/manifest.json`]: '{"version":"1.0"}',
    [`${REV2}/manifest.json`]: '{"version":"1.1"}'
  };
  const fetchText = async (_r, rev, file) => files[`${rev}/${file}`] ? Buffer.from(files[`${rev}/${file}`]) : null;
  const compare = async () => { compareCalls += 1; return { commits: 1, truncated: false, files: [{ path: "manifest.json", status: "modified", additions: 1, deletions: 1 }] }; };

  const item = await prepareRecheck(selected[0], { fetchText, compare, compareCache });
  await prepareRecheck(selected[0], { fetchText, compare, compareCache });
  assert.equal(compareCalls, 1, "compareCache deduplicates identical repo diff requests");
  assert.equal(item.riskTier, "migration-transfer");
  assert.equal(item.profile.installationSource.revision, REV2);

  const proposal = { generatedAt: NOW.toISOString(), plugins: [item] };
  const reviewsDoc = { schemaVersion: 2, assignments: [reviewMoved] };
  const profilesDoc = { schemaVersion: 1, plugins: { [movedPlugin.id]: profileMoved } };

  // Refuses cross-owner transfer without explicit --allow-transfer.
  assert.throws(() => applyRecheck(proposal, [movedPlugin.id], structuredClone(reviewsDoc), structuredClone(profilesDoc), "2026-12-16"), /cross-owner repository transfer/);
  const applied = applyRecheck(proposal, [movedPlugin.id], structuredClone(reviewsDoc), structuredClone(profilesDoc), "2026-12-16", { allowTransfer: true });
  assert.equal(applied.profiles.plugins[movedPlugin.id].installationSource.revision, REV2);
  assert.equal(applied.profiles.plugins[movedPlugin.id].repository, movedRepo);

  // Shared evaluator rejects non-v2 observation when evidenceV2 is enabled.
  const evalFail = evaluateSourceObservation({
    observation: { schemaVersion: 1, status: "current" },
    plugin: basePlugin,
    assignmentSources: [reviewA().source],
    profileSources: makeProfile().sources,
    typeId: "capture",
    reviewReviewedAt: "2026-12-01",
    profileReviewedAt: "2026-12-01",
    now: NOW,
    policy: V2_METHOD.eligibility
  });
  assert.equal(evalFail.eligible, false);
});

test("deleting one assignment's cited file isolates only that assignment without poisoning siblings", async () => {
  const afterTree = {
    truncated: false,
    tree: baseTree.tree.filter((e) => e.path !== "docs/b.md")
  };
  const fetchImpl = async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
    if (url.endsWith("/README.md")) return new Response(README);
    return new Response("", { status: 404 });
  };
  const observations = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, fetchImpl, version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  const obs = observations.plugins[basePlugin.id];
  assert.equal(obs.status, "changed", "plugin-level status marks changed so recovery can pick up the broken assignment");
  assert.equal(obs.assignments.capture.unchanged, true);
  assert.equal(obs.assignments.record.unchanged, false);
  assert.equal(obs.assignments.record.passagesPresent, false);

  const ranked = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: observations, now: NOW, methodology: V2_METHOD
  });
  assert.equal(ranked.rankings.types.find((t) => t.id === "capture").winner?.id, basePlugin.id);
  assert.equal(ranked.rankings.types.find((t) => t.id === "record").winner, null);
  assertTaskQualifiedSnapshot(ranked.rankings, V2_METHOD);
});

test("snapshot and profile validation reject unhashed/unbound manual evidence and incompatible candidates", async () => {
  const manualPlugin = {
    ...basePlugin,
    id: "example.manual.strict",
    installAvailable: false,
    installCommand: null,
    upstreamObservedCommit: REV1
  };
  const unhashedInstall = makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, REPO);
  const hashedInstall = makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, REPO, INSTALL_DOC);

  assert.throws(() => validateProfiles({
    schemaVersion: 1,
    plugins: { [manualPlugin.id]: makeProfile(manualPlugin, { installationMode: "manual", installationSource: unhashedInstall }) }
  }), /Invalid installationSource citation/);
  assert.throws(() => validateProfiles({
    schemaVersion: 1,
    plugins: { [manualPlugin.id]: makeProfile(manualPlugin, { installationMode: "manual", installationSource: { ...hashedInstall, sha256: [hashedInstall.sha256] } }) }
  }), /Invalid installationSource citation/, "non-string array hash must be rejected");
  assert.throws(() => validateProfiles({
    schemaVersion: 1,
    plugins: { [manualPlugin.id]: makeProfile(manualPlugin, { installationMode: "manual" }) }
  }), /Manual installation requires pinned installationSource/);

  const manualTree = {
    truncated: false,
    tree: [...baseTree.tree, { path: "INSTALL.md", type: "blob", mode: "100644", sha: "7".repeat(40) }]
  };
  const prof = makeProfile(manualPlugin, { installationMode: "manual", installationSource: hashedInstall });
  const obs = await captureEvidence({
    catalog: [manualPlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: prof } },
    taxonomy, now: NOW, fetchImpl: async () => new Response(JSON.stringify(manualTree)), version: 2
  });
  const ranked = rankPlugins({
    catalog: [manualPlugin], stats: { [manualPlugin.id]: { hearts: 5 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(manualPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [manualPlugin.id]: prof } },
    evidenceObservations: obs, now: NOW, methodology: V2_METHOD
  });
  assertTaskQualifiedSnapshot(ranked.rankings, V2_METHOD);

  // Tamper: strip sha256, coerce non-string array sha256, or point instructionsUrl elsewhere -> assertTaskQualifiedSnapshot must reject.
  const noHashSnap = structuredClone(ranked.rankings);
  delete noHashSnap.types[0].winner.taskFit.installationSource.sha256;
  assert.throws(() => assertTaskQualifiedSnapshot(noHashSnap, V2_METHOD));

  const arrayHashSnap = structuredClone(ranked.rankings);
  arrayHashSnap.types[0].winner.taskFit.installationSource.sha256 = [hashedInstall.sha256];
  assert.throws(() => assertTaskQualifiedSnapshot(arrayHashSnap, V2_METHOD));

  const badUrlSnap = structuredClone(ranked.rankings);
  badUrlSnap.types[0].winner.installation.instructionsUrl = "https://example.org/unreviewed";
  assert.throws(() => assertTaskQualifiedSnapshot(badUrlSnap, V2_METHOD), /bound to instructionsUrl/);

  // Tamper: inconsistent or missing implementation fingerprints on current/non-material observations -> must reject.
  const missingFpSnap = structuredClone(ranked.rankings);
  delete missingFpSnap.types[0].winner.taskFit.evidenceObservation.currentImplementationFingerprint;
  missingFpSnap.types[0].winner.taskFit.evidenceStatus = "revalidated-non-material";
  assert.throws(() => assertTaskQualifiedSnapshot(missingFpSnap, V2_METHOD), /Invalid recommendation observation/);

  const zeroFpSameRevSnap = structuredClone(ranked.rankings);
  zeroFpSameRevSnap.types[0].winner.taskFit.evidenceObservation.currentImplementationFingerprint = "0".repeat(64);
  zeroFpSameRevSnap.types[0].winner.taskFit.evidenceStatus = "revalidated-non-material";
  assert.throws(() => assertTaskQualifiedSnapshot(zeroFpSameRevSnap, V2_METHOD), /Invalid recommendation observation/);

  // Tamper: flip compatibility to needs-fixes or health to failed on a current pick -> must reject.
  const brokenCompatSnap = structuredClone(ranked.rankings);
  brokenCompatSnap.types[0].winner.compatibility = { status: "needs-fixes", issues: ["qt612-unqualified-color"] };
  assert.throws(() => assertTaskQualifiedSnapshot(brokenCompatSnap, V2_METHOD), /ready Omarchy compatibility/);

  const failedHealthSnap = structuredClone(ranked.rankings);
  failedHealthSnap.types[0].winner.upstreamCheckStatus = "failed";
  assert.throws(() => assertTaskQualifiedSnapshot(failedHealthSnap, V2_METHOD), /failed upstream health check/);
});

test("recheck --recover selects audit-due non-material entries and offline comparators preserve cumulative graceHistory", async () => {
  const week1 = new Date("2026-12-14T12:00:00Z");
  const week3 = new Date("2026-12-28T12:00:00Z");

  // 1. Audit-due entry with revalidated-non-material observation is selected by selectRechecks(--recover).
  const auditObs = {
    schemaVersion: 2,
    plugins: {
      [basePlugin.id]: {
        schemaVersion: 2,
        status: "revalidated-non-material",
        repository: REPO,
        reviewRevision: REV1,
        currentRevision: REV2,
        manifestVersionOnly: true,
        assignments: { capture: { paths: ["README.md"], unchanged: true, passagesPresent: null, uniqueMatch: null } }
      }
    }
  };
  const selectedAudit = selectRechecks({
    catalog: [basePlugin],
    taskReviews: { assignments: [reviewA(basePlugin, "2026-10-01")] },
    pluginProfiles: { plugins: { [basePlugin.id]: { ...makeProfile(), reviewedAt: "2026-10-01" } } },
    evidenceObservations: auditObs,
    queue: { assignments: [{ pluginId: basePlugin.id, typeId: "capture", status: "audit-due", previousPick: true, wouldEnterPodium: true }] },
    limit: 10,
    now: NOW.toISOString(),
    recover: true
  });
  assert.deepEqual(selectedAudit.map((g) => g.plugin.id), [basePlugin.id]);

  // 2. compareTaskFit and compareMethodologies preserve previousReviewQueue.graceHistory identically to rankPlugins.
  const codeChangedTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "9".repeat(40) } : e)
  };
  const fetchImpl = async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : codeChangedTree));
    if (url.endsWith("/README.md")) return new Response(README);
    return new Response("", { status: 404 });
  };
  const obsW3 = await captureEvidence({
    catalog: [basePlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: week3, fetchImpl, version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
  const previousPickSnapshot = {
    methodologyVersion: "2.0.0",
    generatedAt: week1.toISOString(),
    types: [{ id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current" } }, runnerUp: null, alternatives: [] }]
  };
  const exhaustedQueue = {
    schemaVersion: 1,
    assignments: [],
    graceHistory: {
      [graceHistoryKey(basePlugin.id, "capture", REV1, 1)]: {
        pluginId: basePlugin.id,
        typeId: "capture",
        reviewRevision: REV1,
        contractVersion: 1,
        firstGraceAt: week1.toISOString(),
        lastSeenAt: week1.toISOString()
      }
    }
  };
  const capturedInputs = {
    now: week3.toISOString(),
    classificationVersion: 3,
    methodologyVersion: "2.0.0",
    catalog: { body: { stateSchemaVersion: 2, generatedAt: week3.toISOString(), plugins: [basePlugin] } },
    stats: { body: { schemaVersion: 1, plugins: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } } } },
    taxonomy,
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsW3,
    previous: previousPickSnapshot,
    previousReviewQueue: exhaustedQueue
  };
  const m200 = methodologyFor("2.0.0");
  const direct = rankPlugins({
    catalog: capturedInputs.catalog.body.plugins,
    stats: capturedInputs.stats.body.plugins,
    taxonomy,
    taskReviews: capturedInputs.taskReviews,
    pluginProfiles: capturedInputs.pluginProfiles,
    evidenceObservations: obsW3,
    previous: previousPickSnapshot,
    previousReviewQueue: exhaustedQueue,
    now: week3,
    methodology: m200
  });
  assert.equal(direct.rankings.types[0].winner, null, "direct rankPlugins enforces exhausted cumulative grace");
  const taskFitCmp = compareTaskFit(capturedInputs, taxonomy, capturedInputs.taskReviews, {
    pluginProfiles: capturedInputs.pluginProfiles,
    evidenceObservations: obsW3,
    methodology: m200
  });
  assert.equal(taskFitCmp.types[0].afterWinner, null, "compareTaskFit matches direct rankPlugins on exhausted cumulative grace");
  const methodCmp = compareMethodologies(capturedInputs, {
    variants: [{ id: "v2", label: "V2", methodology: m200, baselines: [] }]
  });
  assert.equal(methodCmp.variants[0].diagnostics.uniqueCandidates, 0, "compareMethodologies matches direct rankPlugins on exhausted cumulative grace");

  // Finding #1 (compareMethodologies): complete omarchyCompat disappearance on large catalog fails closed for 2.0.0 variants.
  const largeNoCompat = Array.from({ length: 120 }, (_, i) => ({
    ...basePlugin,
    id: `p.${i}`,
    omarchyCompat: undefined
  }));
  assert.throws(() => compareMethodologies({
    ...capturedInputs,
    catalog: { body: { stateSchemaVersion: 2, generatedAt: week3.toISOString(), plugins: largeNoCompat } },
    stats: { body: { schemaVersion: 1, plugins: Object.fromEntries(largeNoCompat.map((p) => [p.id, { copies: 1, hearts: 1, views: 10 }])) } },
    previous: null
  }, { variants: [{ id: "v2", label: "V2", methodology: m200, baselines: [] }] }), /omarchyCompat coverage is 0\.0%/);
});

test("grace eligibility honours the previous snapshot's displayed slot count, fallback queue tracks previous 2.0.0 third picks, and recovery urgency/filtering stay accurate", async () => {
  const m200 = methodologyFor("2.0.0");
  const codeChangedTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "9".repeat(40) } : e)
  };
  const fetchImpl = async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : codeChangedTree));
    if (url.endsWith("/README.md")) return new Response(README);
    return new Response("", { status: 404 });
  };
  const obsChanged = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, fetchImpl, version: 2, recheck: m200.eligibility.recheckGrace
  });

  // Finding #4: plugin in alternatives[0] of a 1.5.0 snapshot (2 displayed slots) MUST NOT receive grace under 2.0.0,
  // whereas plugin in alternatives[0] of a 2.0.0 snapshot (3 displayed slots) DOES receive grace.
  const prev15WithAlt = {
    methodologyVersion: "1.5.0",
    generatedAt: "2026-12-09T12:00:00Z",
    types: [{ id: "capture", name: "Capture", winner: { id: "other.1" }, runnerUp: { id: "other.2" }, alternatives: [{ id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current" } }] }]
  };
  const runFrom15 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsChanged, previous: prev15WithAlt, now: NOW, methodology: m200
  });
  assert.equal(runFrom15.rankings.types[0].winner, null, "1.5.0 alternative[0] was not a displayed pick and must not receive 2.0.0 grace");

  const prev20WithAlt = { ...prev15WithAlt, methodologyVersion: "2.0.0" };
  const runFrom20 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsChanged, previous: prev20WithAlt, now: NOW, methodology: m200
  });
  assert.equal(runFrom20.rankings.types[0].winner?.id, basePlugin.id, "2.0.0 displayed third pick is eligible for grace");

  // Finding #8: previous 2.0.0 third pick whose description stops matching enters fallback queue with previousPick: true.
  const unmatchingThird = { ...basePlugin, description: "Completely unrelated utility" };
  const runFallback = rankPlugins({
    catalog: [unmatchingThird], stats: { [unmatchingThird.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [unmatchingThird.id]: makeProfile() } },
    evidenceObservations: obsChanged, previous: prev20WithAlt, now: NOW, methodology: m200
  });
  const fallbackEntry = runFallback.reviewQueue.find((e) => e.pluginId === unmatchingThird.id && e.typeId === "capture");
  assert.equal(fallbackEntry?.previousPick, true, "fallback queue preserves previousPick for former 2.0.0 third pick");

  // Finding #7: non-material pick reviewed Oct 10 (67d old on Dec 16 -> 74d on Dec 23 < 90d ceiling) has leavesNext: false;
  // an 85-day-old review (92d next week >= 90d ceiling) has leavesNext: true; deleting B.md leaves unaffected A with leavesNext: false;
  // and --recover skips omitted compat, missing health, and queued failed-health plugins.
  const nonMatObs = {
    schemaVersion: 2,
    status: "revalidated-non-material",
    repository: REPO,
    reviewRevision: REV1,
    currentRevision: REV2,
    checkedAt: "2026-12-16T12:00:00Z",
    manifestPath: "manifest.json",
    installMode: "command",
    baselineImplementationFingerprint: "a".repeat(64),
    currentImplementationFingerprint: "a".repeat(64),
    implementationChanged: false,
    manifestChanged: false,
    manifestVersionOnly: false,
    manifestNonVersionKeys: [],
    nonManifestImplementationChanges: [],
    docMediaChanges: ["docs/notes.md"],
    sensitiveChanges: [],
    profileCitations: { paths: ["README.md"], unchanged: true, passagesPresent: null, uniqueMatch: null },
    assignments: {
      capture: { paths: ["README.md"], unchanged: true, passagesPresent: null, uniqueMatch: null },
      record: { paths: ["docs/b.md"], unchanged: false, passagesPresent: false, uniqueMatch: false }
    },
    recheck: { status: "checked", manifestPath: "manifest.json", manifestChanges: [] }
  };
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-16T06:00:00Z",
    types: [
      { id: "capture", winner: { id: basePlugin.id, taskFit: { reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] },
      { id: "record", winner: { id: basePlugin.id, taskFit: { reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };
  const urgencyOct10 = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "audit-due" }, {
    previous: prevPublished, observation: nonMatObs, grace: m200.eligibility.recheckGrace,
    plugin: basePlugin, review: reviewA(basePlugin, "2026-10-10"), profile: { ...makeProfile(), reviewedAt: "2026-10-10" },
    now: "2026-12-16T12:00:00Z"
  });
  assert.deepEqual(urgencyOct10, { published: true, leavesNext: false });

  const urgencyExpiring = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "audit-due" }, {
    previous: prevPublished, observation: nonMatObs, grace: m200.eligibility.recheckGrace,
    plugin: basePlugin, review: reviewA(basePlugin, "2026-09-20"), profile: { ...makeProfile(), reviewedAt: "2026-09-20" },
    now: "2026-12-16T12:00:00Z"
  });
  assert.deepEqual(urgencyExpiring, { published: true, leavesNext: true });

  const urgencyBrokenB = recheckUrgency({ pluginId: basePlugin.id, typeId: "record", status: "stale-source" }, {
    previous: prevPublished, observation: { ...nonMatObs, status: "changed" }, grace: m200.eligibility.recheckGrace,
    plugin: basePlugin, review: reviewB(basePlugin, "2026-10-10"), profile: { ...makeProfile(), reviewedAt: "2026-10-10" },
    now: "2026-12-16T12:00:00Z"
  });
  assert.deepEqual(urgencyBrokenB, { published: true, leavesNext: true });

  const noCompat = { ...basePlugin, id: "example.nocompat", omarchyCompat: undefined };
  const noHealth = { ...basePlugin, id: "example.nohealth", upstreamCheckStatus: undefined };
  const failedQueued = { ...basePlugin, id: "example.failedq", upstreamCheckStatus: "failed" };
  const mkChangedObs = (p) => ({ schemaVersion: 2, status: "changed", repository: p.repo, reviewRevision: REV1, currentRevision: REV2 });
  const recovered = selectRechecks({
    catalog: [basePlugin, noCompat, noHealth, failedQueued],
    taskReviews: { assignments: [reviewA(basePlugin), reviewA(noCompat), reviewA(noHealth), reviewA(failedQueued)] },
    pluginProfiles: { plugins: { [basePlugin.id]: makeProfile(basePlugin), [noCompat.id]: makeProfile(noCompat), [noHealth.id]: makeProfile(noHealth), [failedQueued.id]: makeProfile(failedQueued) } },
    evidenceObservations: { plugins: { [basePlugin.id]: mkChangedObs(basePlugin), [noCompat.id]: mkChangedObs(noCompat), [noHealth.id]: mkChangedObs(noHealth), [failedQueued.id]: mkChangedObs(failedQueued) } },
    queue: { assignments: [{ pluginId: failedQueued.id, typeId: "capture", status: "stale-source", previousPick: true, wouldEnterPodium: true }] },
    limit: 10, now: NOW.toISOString(), recover: true
  });
  assert.deepEqual(recovered.map((g) => g.plugin.id), [basePlugin.id], "--recover excludes omitted compat, missing health, and queued failed-health plugins");
});

test("sensitive dotfiles/build scripts block grace end-to-end, contradictory observations fail closed, and recovery aligns to Monday publications", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] },
      { id: "record", name: "Record", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };

  // 1. Capture-through-ranking: each sensitive file blocks grace end-to-end.
  for (const sensitivePath of ["docs/.bash_aliases", "docs/Makefile.am", "docs/Makefile.in", "docs/Directory.Build.targets", "docs/run.exs", "docs/BUILD.gn"]) {
    const afterTree = { truncated: false, tree: [...baseTree.tree, { path: sensitivePath, type: "blob", mode: "100644", sha: "9".repeat(40) }] };
    const obs = await captureEvidence({
      catalog: [basePlugin],
      taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
      fetchImpl: async (url) => {
        if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
        if (url.endsWith("/README.md")) return new Response(README);
        return new Response("", { status: 404 });
      }
    });
    assert.deepEqual(obs.plugins[basePlugin.id].sensitiveChanges, [sensitivePath], `${sensitivePath} must be recorded in sensitiveChanges`);
    const ranked = rankPlugins({
      catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
      taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      evidenceObservations: obs, previous: prevPublished, now: NOW, methodology: m200
    });
    assert.equal(ranked.rankings.types[0].winner, null, `${sensitivePath} must block grace`);
  }

  // 2. Contradictory non-material observation (nonManifestImplementationChanges populated while implementationChanged: false) fails closed.
  const docOnlyTree = { truncated: false, tree: [...baseTree.tree, { path: "docs/notes.md", type: "blob", mode: "100644", sha: "9".repeat(40) }] };
  const nonMatObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => new Response(JSON.stringify(url.includes(REV1) ? baseTree : docOnlyTree))
  });
  const contradictory = structuredClone(nonMatObs);
  contradictory.plugins[basePlugin.id].nonManifestImplementationChanges = ["plugin.qml"];
  const rankedContra = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: contradictory, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedContra.rankings.types[0].winner, null, "contradictory nonManifestImplementationChanges must not qualify");

  // 3. Deleted B.md + missing implementation fingerprint MUST NOT fall through to grace on Assignment A.
  const deletedBTree = { truncated: false, tree: baseTree.tree.filter((e) => e.path !== "docs/b.md") };
  const deletedBObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : deletedBTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  const missingFpDeletedB = structuredClone(deletedBObs);
  delete missingFpDeletedB.plugins[basePlugin.id].currentImplementationFingerprint;
  const rankedMissingFp = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: missingFpDeletedB, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedMissingFp.rankings.types[0].winner, null, "missing fingerprint must not fall through to grace");

  // 4. Exact-current observation (Sep 22 review, same commit) MUST NOT enter --recover.
  const sameRevPlugin = { ...basePlugin, upstreamObservedCommit: REV1 };
  const exactObs = await captureEvidence({
    catalog: [sameRevPlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(sameRevPlugin, "2026-09-22")] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: { ...makeProfile(sameRevPlugin), reviewedAt: "2026-09-22" } } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async () => new Response(JSON.stringify(baseTree))
  });
  const exactRecover = selectRechecks({
    catalog: [sameRevPlugin],
    taskReviews: { assignments: [reviewA(sameRevPlugin, "2026-09-22")] },
    pluginProfiles: { plugins: { [basePlugin.id]: { ...makeProfile(sameRevPlugin), reviewedAt: "2026-09-22" } } },
    evidenceObservations: exactObs,
    queue: { assignments: [] },
    limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover: true
  });
  assert.deepEqual(exactRecover, [], "exact-current observation must not enter recovery");

  // 5. Expired non-material assignment (Sep 10 review on Dec 16 -> stale-source in ranking-generated queue) IS selected by both standard and --recover.
  const sep10Review = reviewA(basePlugin, "2026-09-10");
  const sep10Profile = { ...makeProfile(basePlugin), reviewedAt: "2026-09-10" };
  const rankedExpired = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [sep10Review] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: sep10Profile } },
    evidenceObservations: nonMatObs, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedExpired.reviewQueue[0].status, "stale-source");
  const stdExpired = selectRechecks({
    catalog: [basePlugin], taskReviews: { assignments: [sep10Review] },
    pluginProfiles: { plugins: { [basePlugin.id]: sep10Profile } },
    evidenceObservations: nonMatObs, queue: { assignments: rankedExpired.reviewQueue },
    limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover: false
  });
  const recExpired = selectRechecks({
    catalog: [basePlugin], taskReviews: { assignments: [sep10Review] },
    pluginProfiles: { plugins: { [basePlugin.id]: sep10Profile } },
    evidenceObservations: nonMatObs, queue: { assignments: rankedExpired.reviewQueue },
    limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover: true
  });
  assert.deepEqual(stdExpired.map((g) => g.plugin.id), [basePlugin.id]);
  assert.deepEqual(recExpired.map((g) => g.plugin.id), [basePlugin.id]);

  // 6. Next Monday publication urgency: Sep 24 review evaluated Thu Dec 17 stays valid on Mon Dec 21 06:17 UTC (88.26d < 90d),
  //    and unverified code-changed pick reports leavesNext: true matching evaluateSourceObservation.
  assert.equal(nextScheduledPublication("2026-12-17T06:17:00Z").toISOString(), "2026-12-21T06:17:00.000Z");
  const sep24Review = reviewA(basePlugin, "2026-09-24");
  const sep24Profile = { ...makeProfile(basePlugin), reviewedAt: "2026-09-24" };
  const thuUrgency = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "audit-due" }, {
    previous: prevPublished, observation: nonMatObs.plugins[basePlugin.id], grace: m200.eligibility.recheckGrace,
    plugin: basePlugin, review: sep24Review, profile: sep24Profile, now: "2026-12-17T06:17:00Z"
  });
  assert.deepEqual(thuUrgency, { published: true, leavesNext: false });

  const codeChangedTree = { truncated: false, tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "9".repeat(40) } : e) };
  const unverifiedPlugin = { ...basePlugin, verificationStatus: "unverified", verificationCoverage: "unverified" };
  const obsCode = await captureEvidence({
    catalog: [unverifiedPlugin], taskReviews: { schemaVersion: 2, assignments: [reviewA(unverifiedPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(unverifiedPlugin) } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : codeChangedTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  const unverifiedUrgency = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "stale-source" }, {
    previous: prevPublished, observation: obsCode.plugins[basePlugin.id], grace: m200.eligibility.recheckGrace,
    plugin: unverifiedPlugin, review: reviewA(unverifiedPlugin), profile: makeProfile(unverifiedPlugin), now: NOW.toISOString()
  });
  assert.deepEqual(unverifiedUrgency, { published: true, leavesNext: true }, "unverified code-changed pick cannot receive grace and leaves at next publication");
});

test("fail-closed allowlist blocks ecosystem build files, contradictory manifest rechecks fail closed, queue-free standard selection catches expired picks, and urgency matches Monday ranking", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] },
      { id: "record", name: "Record", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };

  // Build a genuine valid recheck-pending snapshot to serve as a forging template so
  // assertTaskQualifiedSnapshot reaches evaluateSourceObservation on tampered observations.
  const validCodeTree = { truncated: false, tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "7".repeat(40) } : e) };
  const validGraceObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : validCodeTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  const validGraceSnapshot = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: validGraceObs, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;
  assert.equal(validGraceSnapshot.types[0].winner?.taskFit?.evidenceStatus, "recheck-pending");
  assertTaskQualifiedSnapshot(validGraceSnapshot, m200);

  // 1. Fail-closed allowlist blocks Swift/CMake/Gradle/Meson/Zig/Go build inputs & lockfiles end-to-end.
  for (const sensitivePath of [
    "docs/Package.swift",
    "docs/CMakePresets.json",
    "docs/gradle.properties",
    "docs/gradle/wrapper/gradle-wrapper.properties",
    "docs/meson.options",
    "docs/Package.resolved",
    "docs/build.zig",
    "docs/magefile.go"
  ]) {
    const afterTree = { truncated: false, tree: [...baseTree.tree, { path: sensitivePath, type: "blob", mode: "100644", sha: "9".repeat(40) }] };
    const obs = await captureEvidence({
      catalog: [basePlugin],
      taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
      fetchImpl: async (url) => {
        if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
        if (url.endsWith("/README.md")) return new Response(README);
        return new Response("", { status: 404 });
      }
    });
    assert.deepEqual(obs.plugins[basePlugin.id].sensitiveChanges, [sensitivePath]);
    const ranked = rankPlugins({
      catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
      taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      evidenceObservations: obs, previous: prevPublished, now: NOW, methodology: m200
    });
    assert.equal(ranked.rankings.types[0].winner, null, `${sensitivePath} must block grace`);
    const forged = structuredClone(validGraceSnapshot);
    forged.types[0].winner.taskFit.evidenceObservation = obs.plugins[basePlugin.id];
    assert.throws(() => assertTaskQualifiedSnapshot(forged, m200), /Invalid recommendation observation/);
  }

  // 2. Contradictory manifest recheck (entryPoints changed in manifestNonVersionKeys, cleared only in recheck.manifestChanges) fails closed.
  const manifestChangedTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "manifest.json" ? { ...e, sha: "8".repeat(40) } : e)
  };
  const manifestBefore = JSON.stringify({ version: "1.0.0", entryPoints: { barWidget: "Main.qml" }, kinds: ["bar-widget"] });
  const manifestAfter = JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Other.qml" }, kinds: ["bar-widget"] });
  const obsManifest = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : manifestChangedTree));
      if (url.endsWith(`/${REV1}/manifest.json`)) return new Response(manifestBefore);
      if (url.endsWith(`/${REV2}/manifest.json`)) return new Response(manifestAfter);
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  assert.deepEqual(obsManifest.plugins[basePlugin.id].manifestNonVersionKeys, ["entryPoints"]);
  assert.deepEqual(obsManifest.plugins[basePlugin.id].recheck.manifestChanges, ["entryPoints"]);

  const tamperedRecheck = structuredClone(obsManifest);
  tamperedRecheck.plugins[basePlugin.id].recheck.manifestChanges = [];
  const rankedTampered = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: tamperedRecheck, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedTampered.rankings.types[0].winner, null, "cleared recheck.manifestChanges with entryPoints in manifestNonVersionKeys must not receive grace");
  const forgedTampered = structuredClone(validGraceSnapshot);
  forgedTampered.types[0].winner.taskFit.evidenceObservation = tamperedRecheck.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedTampered, m200), /Invalid recommendation observation/);

  const strippedAllKeys = structuredClone(obsManifest);
  strippedAllKeys.plugins[basePlugin.id].manifestNonVersionKeys = [];
  strippedAllKeys.plugins[basePlugin.id].recheck.nonVersionKeys = [];
  strippedAllKeys.plugins[basePlugin.id].recheck.manifestChanges = [];
  const rankedStripped = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: strippedAllKeys, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedStripped.rankings.types[0].winner, null, "manifestChanged without nonVersionKeys or manifestVersionOnly must not receive grace");
  const forgedStripped = structuredClone(validGraceSnapshot);
  forgedStripped.types[0].winner.taskFit.evidenceObservation = strippedAllKeys.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedStripped, m200), /Invalid recommendation observation/);

  // 3. Queue-free standard selection catches expired non-material previous picks (Sep 10 on Dec 16).
  const docOnlyTree = { truncated: false, tree: [...baseTree.tree, { path: "docs/notes.md", type: "blob", mode: "100644", sha: "9".repeat(40) }] };
  const sep10Review = reviewA(basePlugin, "2026-09-10");
  const sep10Profile = { ...makeProfile(basePlugin), reviewedAt: "2026-09-10" };
  const obsNonMat = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [sep10Review] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: sep10Profile } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => new Response(JSON.stringify(url.includes(REV1) ? baseTree : docOnlyTree))
  });
  for (const queueArg of [undefined, { assignments: [] }]) {
    const stdSelected = selectRechecks({
      catalog: [basePlugin], taskReviews: { assignments: [sep10Review] },
      pluginProfiles: { plugins: { [basePlugin.id]: sep10Profile } },
      evidenceObservations: obsNonMat, queue: queueArg,
      limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover: false
    });
    assert.deepEqual(stdSelected.map((g) => g.plugin.id), [basePlugin.id], "standard selection catches expired non-material pick without a precomputed queue");
  }

  // 4a. Missing either implementation fingerprint in deleted-document scenario reports leavesNext: true.
  const deletedBTree = { truncated: false, tree: baseTree.tree.filter((e) => e.path !== "docs/b.md") };
  const obsDeletedB = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(), reviewB()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : deletedBTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  for (const fpField of ["baselineImplementationFingerprint", "currentImplementationFingerprint"]) {
    const mutatedObs = structuredClone(obsDeletedB.plugins[basePlugin.id]);
    delete mutatedObs[fpField];
    const urgency = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "stale-source" }, {
      previous: prevPublished, observation: mutatedObs, grace: m200.eligibility.recheckGrace,
      plugin: basePlugin, review: reviewA(), profile: makeProfile(), now: NOW.toISOString()
    });
    assert.deepEqual(urgency, { published: true, leavesNext: true }, `removing ${fpField} must report leavesNext: true`);
  }

  // 4b. Reviewed manual installation switching to command mode reports leavesNext: true, matching Monday ranking.
  const manualProfile = makeProfile(basePlugin, {
    installationMode: "manual",
    installationSource: makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, REPO, INSTALL_DOC)
  });
  const switchedPlugin = { ...basePlugin, installAvailable: true, installCommand: `omarchy plugin add ${REPO}` };
  const modeSwitchUrgency = recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "stale-source" }, {
    previous: prevPublished, observation: obsNonMat.plugins[basePlugin.id], grace: m200.eligibility.recheckGrace,
    plugin: switchedPlugin, review: reviewA(switchedPlugin, "2026-12-01"), profile: manualProfile, now: NOW.toISOString()
  });
  assert.deepEqual(modeSwitchUrgency, { published: true, leavesNext: true }, "manual-to-command switch must report leavesNext: true");
});

test("sensitive directories beat harmless dotfiles, mixed manifest+code changes and forged file lists fail closed, and future-dated reviews report leavesNext", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };
  const validCodeTree = { truncated: false, tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "7".repeat(40) } : e) };
  const validGraceObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : validCodeTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  const validGraceSnapshot = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: validGraceObs, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;
  assert.equal(validGraceSnapshot.types[0].winner?.taskFit?.evidenceStatus, "recheck-pending");

  // 1. Harmless dotfiles inside sensitive directories and ecosystem build dirs (magefiles/, xtask/) block grace.
  for (const sensitivePath of [
    "scripts/.gitignore",
    "hooks/.gitignore",
    "ci/.gitkeep",
    "systemd/.nomedia",
    "magefiles/generate.go",
    "xtask/src/main.rs"
  ]) {
    const afterTree = { truncated: false, tree: [...baseTree.tree, { path: sensitivePath, type: "blob", mode: "100644", sha: "9".repeat(40) }] };
    const obs = await captureEvidence({
      catalog: [basePlugin],
      taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
      fetchImpl: async (url) => {
        if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
        if (url.endsWith("/README.md")) return new Response(README);
        return new Response("", { status: 404 });
      }
    });
    assert.deepEqual(obs.plugins[basePlugin.id].sensitiveChanges, [sensitivePath], `${sensitivePath} must be sensitive`);
    const ranked = rankPlugins({
      catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
      taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      evidenceObservations: obs, previous: prevPublished, now: NOW, methodology: m200
    });
    assert.equal(ranked.rankings.types[0].winner, null, `${sensitivePath} must block grace`);
    const forged = structuredClone(validGraceSnapshot);
    forged.types[0].winner.taskFit.evidenceObservation = obs.plugins[basePlugin.id];
    assert.throws(() => assertTaskQualifiedSnapshot(forged, m200), /Invalid recommendation observation/);
  }

  // 2. Mixed manifest (entryPoints changed) + Main.qml change: clearing all 3 key arrays still fails closed via recheck.versionOnly.
  const mixedTree = {
    truncated: false,
    tree: baseTree.tree.map((e) => e.path === "manifest.json" ? { ...e, sha: "8".repeat(40) } : e.path === "Main.qml" ? { ...e, sha: "7".repeat(40) } : e)
  };
  const manifestBefore = JSON.stringify({ version: "1.0.0", entryPoints: { barWidget: "Main.qml" }, kinds: ["bar-widget"] });
  const manifestEntryChanged = JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Other.qml" }, kinds: ["bar-widget"] });
  const manifestVersionOnlyAfter = JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Main.qml" }, kinds: ["bar-widget"] });
  const obsMixedEntry = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : mixedTree));
      if (url.endsWith(`/${REV1}/manifest.json`)) return new Response(manifestBefore);
      if (url.endsWith(`/${REV2}/manifest.json`)) return new Response(manifestEntryChanged);
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  assert.equal(obsMixedEntry.plugins[basePlugin.id].recheck.versionOnly, false);
  const tamperedMixed = structuredClone(obsMixedEntry);
  tamperedMixed.plugins[basePlugin.id].manifestNonVersionKeys = [];
  tamperedMixed.plugins[basePlugin.id].recheck.nonVersionKeys = [];
  tamperedMixed.plugins[basePlugin.id].recheck.manifestChanges = [];
  const rankedMixedTampered = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: tamperedMixed, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedMixedTampered.rankings.types[0].winner, null, "clearing manifest key arrays on mixed entryPoints+QML change must fail closed");
  const forgedMixed = structuredClone(validGraceSnapshot);
  forgedMixed.types[0].winner.taskFit.evidenceObservation = tamperedMixed.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedMixed, m200), /Invalid recommendation observation/);

  // Control: genuine version-only manifest bump + Main.qml change records recheck.versionOnly === true and receives grace.
  const obsMixedVersionOnly = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : mixedTree));
      if (url.endsWith(`/${REV1}/manifest.json`)) return new Response(manifestBefore);
      if (url.endsWith(`/${REV2}/manifest.json`)) return new Response(manifestVersionOnlyAfter);
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  assert.equal(obsMixedVersionOnly.plugins[basePlugin.id].recheck.versionOnly, true);
  assert.equal(obsMixedVersionOnly.plugins[basePlugin.id].manifestVersionOnly, false);
  const rankedMixedLegit = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsMixedVersionOnly, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedMixedLegit.rankings.types[0].winner?.taskFit?.evidenceStatus, "recheck-pending");
  assertTaskQualifiedSnapshot(rankedMixedLegit.rankings, m200);

  // 3. Contradictory file classifications (sensitive path inside nonManifestImplementationChanges or docMediaChanges) fail closed.
  const forgedQmlObs = structuredClone(validGraceObs);
  forgedQmlObs.plugins[basePlugin.id].nonManifestImplementationChanges = ["docs/Package.swift"];
  const rankedForgedQml = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: forgedQmlObs, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedForgedQml.rankings.types[0].winner, null, "sensitive path disguised in nonManifestImplementationChanges must fail closed");
  const forgedQmlSnap = structuredClone(validGraceSnapshot);
  forgedQmlSnap.types[0].winner.taskFit.evidenceObservation = forgedQmlObs.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedQmlSnap, m200), /Invalid recommendation observation/);

  const docOnlyTree = { truncated: false, tree: [...baseTree.tree, { path: "docs/notes.md", type: "blob", mode: "100644", sha: "9".repeat(40) }] };
  const obsDocOnly = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => new Response(JSON.stringify(url.includes(REV1) ? baseTree : docOnlyTree))
  });
  const validNonMatSnap = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsDocOnly, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;
  assert.equal(validNonMatSnap.types[0].winner?.taskFit?.evidenceStatus, "revalidated-non-material");

  const forgedDocObs = structuredClone(obsDocOnly);
  forgedDocObs.plugins[basePlugin.id].docMediaChanges = ["docs/Package.swift"];
  const rankedForgedDoc = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: forgedDocObs, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedForgedDoc.rankings.types[0].winner, null, "sensitive path disguised in docMediaChanges must fail closed");
  const forgedDocSnap = structuredClone(validNonMatSnap);
  forgedDocSnap.types[0].winner.taskFit.evidenceObservation = forgedDocObs.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedDocSnap, m200), /Invalid recommendation observation/);

  // 4. Future-dated review or profile (Dec 22 vs Monday Dec 21 publication) reports leavesNext: true and matches Monday ranking.
  const futureReview = reviewA(basePlugin, "2026-12-22");
  const futureProfile = { ...makeProfile(basePlugin), reviewedAt: "2026-12-22" };
  const mondayDec21 = new Date("2026-12-21T06:17:00Z");
  const rankedFutureReview = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [futureReview] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: { ...obsDocOnly, plugins: { [basePlugin.id]: { ...obsDocOnly.plugins[basePlugin.id], checkedAt: mondayDec21.toISOString() } } },
    previous: prevPublished, now: mondayDec21, methodology: m200
  });
  assert.equal(rankedFutureReview.rankings.types[0].winner, null);
  assert.deepEqual(
    recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "stale-source" }, {
      previous: prevPublished, observation: obsDocOnly.plugins[basePlugin.id], grace: m200.eligibility.recheckGrace,
      plugin: basePlugin, review: futureReview, profile: makeProfile(), now: NOW.toISOString()
    }),
    { published: true, leavesNext: true },
    "future-dated task review must report leavesNext: true"
  );
  assert.deepEqual(
    recheckUrgency({ pluginId: basePlugin.id, typeId: "capture", status: "stale-source" }, {
      previous: prevPublished, observation: obsDocOnly.plugins[basePlugin.id], grace: m200.eligibility.recheckGrace,
      plugin: basePlugin, review: reviewA(), profile: futureProfile, now: NOW.toISOString()
    }),
    { published: true, leavesNext: true },
    "future-dated plugin profile must report leavesNext: true"
  );
});

test("build* source basenames, canonical manifestPath validation, and generated-queue future-dated departures fail closed", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };
  const validCodeTree = { truncated: false, tree: baseTree.tree.map((e) => e.path === "Main.qml" ? { ...e, sha: "7".repeat(40) } : e) };
  const validGraceObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : validCodeTree));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  const validGraceSnapshot = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: validGraceObs, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;

  // 1. All build* source basenames without separators (buildscript.rs, buildRelease.zig, etc.) block grace end-to-end.
  for (const buildPath of ["buildscript.rs", "buildRelease.zig", "buildtools.go", "buildapp.c", "buildApp.cpp"]) {
    const afterTree = { truncated: false, tree: [...baseTree.tree, { path: buildPath, type: "blob", mode: "100644", sha: "9".repeat(40) }] };
    const obs = await captureEvidence({
      catalog: [basePlugin],
      taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
      fetchImpl: async (url) => {
        if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : afterTree));
        if (url.endsWith("/README.md")) return new Response(README);
        return new Response("", { status: 404 });
      }
    });
    assert.deepEqual(obs.plugins[basePlugin.id].sensitiveChanges, [buildPath]);
    const ranked = rankPlugins({
      catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
      taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
      pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
      evidenceObservations: obs, previous: prevPublished, now: NOW, methodology: m200
    });
    assert.equal(ranked.rankings.types[0].winner, null, `${buildPath} must block grace`);
    const forged = structuredClone(validGraceSnapshot);
    forged.types[0].winner.taskFit.evidenceObservation = obs.plugins[basePlugin.id];
    assert.throws(() => assertTaskQualifiedSnapshot(forged, m200), /Invalid recommendation observation/);
  }

  // 2. Manifest-path hardening: package.json and scripts/manifest.json cannot be treated as canonical manifests,
  //    and snapshots independently record candidate.manifestPath.
  assert.equal(isValidManifestPath("manifest.json"), true);
  assert.equal(isValidManifestPath("nested/manifest.json"), true);
  assert.equal(isValidManifestPath("package.json"), false);
  assert.equal(isValidManifestPath("scripts/manifest.json"), false);
  assert.equal(isValidManifestPath(".github/manifest.json"), false);
  assert.equal(canonicalManifestPath({ manifestPath: "package.json" }), "manifest.json");
  assert.equal(canonicalManifestPath({ manifestPath: "scripts/manifest.json" }), "manifest.json");

  const pkgPlugin = { ...basePlugin, manifestPath: "package.json" };
  const pkgBeforeTree = { truncated: false, tree: [...baseTree.tree, { path: "package.json", type: "blob", mode: "100644", sha: "5".repeat(40) }] };
  const pkgAfterTree = { truncated: false, tree: [...baseTree.tree, { path: "package.json", type: "blob", mode: "100644", sha: "6".repeat(40) }] };
  const obsPkg = await captureEvidence({
    catalog: [pkgPlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(pkgPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [pkgPlugin.id]: makeProfile(pkgPlugin) } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? pkgBeforeTree : pkgAfterTree));
      if (url.endsWith("/package.json")) return new Response(JSON.stringify({ version: url.includes(REV1) ? "1.0.0" : "1.0.1" }));
      if (url.endsWith("/README.md")) return new Response(README);
      return new Response("", { status: 404 });
    }
  });
  assert.deepEqual(obsPkg.plugins[pkgPlugin.id].sensitiveChanges, ["package.json"], "package.json must never be treated as canonical manifestPath");
  assert.equal(obsPkg.plugins[pkgPlugin.id].manifestVersionOnly, false);

  // Tampering a version-only manifest observation to scripts/manifest.json fails both ranking (even without catalog manifestPath) and snapshot validation.
  const manifestChangedTree = { truncated: false, tree: baseTree.tree.map((e) => e.path === "manifest.json" ? { ...e, sha: "8".repeat(40) } : e) };
  const obsVersionOnly = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : manifestChangedTree));
      if (url.endsWith(`/${REV1}/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.0", entryPoints: { barWidget: "Main.qml" } }));
      if (url.endsWith(`/${REV2}/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Main.qml" } }));
      return new Response("", { status: 404 });
    }
  });
  const validVersionOnlySnap = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsVersionOnly, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;
  assert.equal(validVersionOnlySnap.types[0].winner?.manifestPath, "manifest.json");
  assertTaskQualifiedSnapshot(validVersionOnlySnap, m200);

  const forgedScriptsManifest = structuredClone(obsVersionOnly);
  forgedScriptsManifest.plugins[basePlugin.id].manifestPath = "scripts/manifest.json";
  forgedScriptsManifest.plugins[basePlugin.id].recheck.manifestPath = "scripts/manifest.json";
  const pluginNoManifestField = { ...basePlugin };
  delete pluginNoManifestField.manifestPath;
  const rankedNoManifest = rankPlugins({
    catalog: [pluginNoManifestField], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(pluginNoManifestField)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(pluginNoManifestField) } },
    evidenceObservations: forgedScriptsManifest, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedNoManifest.rankings.types[0].winner, null, "scripts/manifest.json observation must be rejected even when plugin omits manifestPath");
  const forgedSnapScripts = structuredClone(validVersionOnlySnap);
  forgedSnapScripts.types[0].winner.taskFit.evidenceObservation = forgedScriptsManifest.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedSnapScripts, m200), /Invalid recommendation observation/);
  forgedSnapScripts.types[0].winner.manifestPath = "scripts/manifest.json";
  assert.throws(() => assertTaskQualifiedSnapshot(forgedSnapScripts, m200), /valid canonical manifestPath/);

  // Control: genuine monorepo plugin with nested/manifest.json passes capture -> rank -> assertTaskQualifiedSnapshot.
  const nestedPlugin = { ...basePlugin, manifestPath: "nested/manifest.json" };
  const nestedBefore = { truncated: false, tree: baseTree.tree.map((e) => e.path === "manifest.json" ? { ...e, path: "nested/manifest.json" } : e) };
  const nestedAfter = { truncated: false, tree: nestedBefore.tree.map((e) => e.path === "nested/manifest.json" ? { ...e, sha: "8".repeat(40) } : e) };
  const obsNested = await captureEvidence({
    catalog: [nestedPlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(nestedPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [nestedPlugin.id]: makeProfile(nestedPlugin) } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? nestedBefore : nestedAfter));
      if (url.endsWith(`/${REV1}/nested/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.0", entryPoints: { barWidget: "Main.qml" } }));
      if (url.endsWith(`/${REV2}/nested/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Main.qml" } }));
      return new Response("", { status: 404 });
    }
  });
  const rankedNested = rankPlugins({
    catalog: [nestedPlugin], stats: { [nestedPlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(nestedPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [nestedPlugin.id]: makeProfile(nestedPlugin) } },
    evidenceObservations: obsNested, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedNested.rankings.types[0].winner?.manifestPath, "nested/manifest.json");
  assertTaskQualifiedSnapshot(rankedNested.rankings, m200);

  // 3. Future-dated departures through auditClassifications -> updateTaskReviewQueue -> selectRechecks (standard & recover, QML & docs-only).
  const docOnlyTree = { truncated: false, tree: [...baseTree.tree, { path: "docs/notes.md", type: "blob", mode: "100644", sha: "9".repeat(40) }] };
  const obsDocOnly = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => new Response(JSON.stringify(url.includes(REV1) ? baseTree : docOnlyTree))
  });
  for (const [label, obs] of [["qml", validGraceObs], ["docs-only", obsDocOnly]]) {
    for (const [dateLabel, revObj, profObj] of [
      ["future-review", reviewA(basePlugin, "2026-12-22"), makeProfile()],
      ["future-profile", reviewA(basePlugin, "2026-12-01"), { ...makeProfile(), reviewedAt: "2026-12-22" }]
    ]) {
      const audit = auditClassifications({
        catalog: [basePlugin],
        stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
        taxonomy,
        taskReviews: { schemaVersion: 2, assignments: [revObj] },
        pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: profObj } },
        evidenceObservations: obs,
        previous: prevPublished,
        now: NOW,
        methodology: m200
      });
      const generatedQueue = updateTaskReviewQueue(audit.reviewQueue, null, NOW.toISOString());
      assert.equal(generatedQueue.assignments[0]?.status, "pending-source", `${label}/${dateLabel} queues as pending-source`);
      for (const recover of [false, true]) {
        const selected = selectRechecks({
          catalog: [basePlugin],
          taskReviews: { assignments: [revObj] },
          pluginProfiles: { plugins: { [basePlugin.id]: profObj } },
          evidenceObservations: obs,
          queue: generatedQueue,
          limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover
        });
        assert.deepEqual(selected.map((g) => g.plugin.id), [basePlugin.id], `${label}/${dateLabel} (recover=${recover}) must be selected from generated queue`);
        assert.equal(selected[0].queued[0].leavesNext, true, `${label}/${dateLabel} (recover=${recover}) must report leavesNext: true`);
      }
    }
  }
});

test("future-dated unverified transfers stay blocked across selection/prepare/apply and missing manifestPath fails closed", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, taskFit: { evidenceStatus: "current", reviewedAt: "2026-10-10", profileReviewedAt: "2026-10-10" } }, runnerUp: null, alternatives: [] }
    ]
  };

  // 1. Unverified cross-owner transfer with a future-dated review (Dec 22) MUST NOT be selected, prepared, or applied.
  const transferredRepo = "https://github.com/newowner/multi";
  const transferredPlugin = { ...basePlugin, repo: transferredRepo };
  const futureRev = reviewA(basePlugin, "2026-12-22");
  const futureProf = { ...makeProfile(basePlugin), reviewedAt: "2026-12-22" };
  const registry = {
    status: "available",
    retiredPluginIds: [],
    repositoryMigrations: [{
      pluginIds: [basePlugin.id],
      fromRepository: "example/multi",
      toRepository: "newowner/multi",
      nodeId: "R_kgDOMulti1",
      databaseId: 101,
      observedAt: "2026-12-15T00:00:00Z"
    }],
    sourceIdentities: {
      [basePlugin.id]: {
        repo: transferredRepo,
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDOMulti1", databaseId: 101, previousRepositories: ["example/multi"] }
      }
    }
  };
  const failedTransferObs = await captureEvidence({
    catalog: [transferredPlugin],
    taskReviews: { schemaVersion: 2, assignments: [futureRev] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: futureProf } },
    taxonomy, registry, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      // Simulate GitHub repository identity mismatch -> verified: false, reason: "github-identity-mismatch".
      if (url.includes("/repos/newowner/multi")) return new Response(JSON.stringify({ id: 999, node_id: "R_kgDOMismatch", full_name: "newowner/multi" }));
      return new Response("", { status: 404 });
    }
  });
  assert.equal(failedTransferObs.plugins[basePlugin.id].status, "unavailable");
  assert.equal(failedTransferObs.plugins[basePlugin.id].migration.verified, false);
  assert.equal(failedTransferObs.plugins[basePlugin.id].migration.reason, "github-identity-mismatch");
  assert.equal(failedTransferObs.plugins[basePlugin.id].migration.ownerChanged, true);

  const transferAudit = auditClassifications({
    catalog: [transferredPlugin],
    stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy,
    taskReviews: { schemaVersion: 2, assignments: [futureRev] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: futureProf } },
    evidenceObservations: failedTransferObs,
    previous: prevPublished, now: NOW, methodology: m200
  });
  const transferQueue = updateTaskReviewQueue(transferAudit.reviewQueue, null, NOW.toISOString());
  for (const queueArg of [transferQueue, undefined, { assignments: [] }]) {
    for (const recover of [false, true]) {
      const selected = selectRechecks({
        catalog: [transferredPlugin],
        taskReviews: { assignments: [futureRev] },
        pluginProfiles: { plugins: { [basePlugin.id]: futureProf } },
        evidenceObservations: failedTransferObs,
        queue: queueArg,
        limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover
      });
      assert.deepEqual(selected, [], `unverified transfer must stay excluded even with future date (recover=${recover})`);
    }
  }
  await assert.rejects(() => prepareRecheck({
    plugin: transferredPlugin,
    observation: failedTransferObs.plugins[basePlugin.id],
    profile: futureProf,
    reviews: [futureRev],
    queued: [{ typeId: "capture", previousPick: true, published: true, leavesNext: true }]
  }, {
    fetchText: async () => Buffer.from(README),
    compare: async () => ({ commits: 0, truncated: false, files: [] })
  }), /unverified repository migration/);

  // applyRecheck rejects inconsistent item.repository, stripped repository/migration metadata, and non-boolean allowTransfer.
  const bogusProposal = {
    plugins: [{
      pluginId: basePlugin.id,
      repository: transferredRepo,
      mechanicalStatus: "passages-unchanged",
      profile: { ok: true, originalHash: evidenceHash(futureProf), sources: futureProf.sources },
      reviews: [{ typeId: "capture", originalHash: evidenceHash(futureRev), review: futureRev }]
    }]
  };
  assert.throws(() => applyRecheck(bogusProposal, [basePlugin.id], { assignments: [structuredClone(futureRev)] }, { plugins: { [basePlugin.id]: structuredClone(futureProf) } }, "2026-12-16"), /disagrees with proposed citation repository/);

  // 2. Removing observation.manifestPath and observation.recheck.manifestPath from a nested-manifest observation
  //    MUST fail closed against a root-manifest plugin in both rankPlugins and assertTaskQualifiedSnapshot.
  const dualTreeBefore = {
    truncated: false,
    tree: [...baseTree.tree, { path: "nested/manifest.json", type: "blob", mode: "100644", sha: "5".repeat(40) }]
  };
  const dualTreeAfter = {
    truncated: false,
    tree: [...baseTree.tree, { path: "nested/manifest.json", type: "blob", mode: "100644", sha: "6".repeat(40) }]
  };
  const nestedPlugin = { ...basePlugin, manifestPath: "nested/manifest.json" };
  const obsNestedDual = await captureEvidence({
    catalog: [nestedPlugin],
    taskReviews: { schemaVersion: 2, assignments: [reviewA(nestedPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(nestedPlugin) } },
    taxonomy, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? dualTreeBefore : dualTreeAfter));
      if (url.endsWith(`/${REV1}/nested/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.0", entryPoints: { barWidget: "Main.qml" } }));
      if (url.endsWith(`/${REV2}/nested/manifest.json`)) return new Response(JSON.stringify({ version: "1.0.1", entryPoints: { barWidget: "Main.qml" } }));
      return new Response("", { status: 404 });
    }
  });
  const strippedManifestPaths = structuredClone(obsNestedDual);
  delete strippedManifestPaths.plugins[basePlugin.id].manifestPath;
  delete strippedManifestPaths.plugins[basePlugin.id].recheck.manifestPath;

  const rankedStrippedPaths = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: strippedManifestPaths, previous: prevPublished, now: NOW, methodology: m200
  });
  assert.equal(rankedStrippedPaths.rankings.types[0].winner, null, "missing manifestPath must fail closed in rankPlugins");

  const validRootSnap = rankPlugins({
    catalog: [nestedPlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA(nestedPlugin)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(nestedPlugin) } },
    evidenceObservations: obsNestedDual, previous: prevPublished, now: NOW, methodology: m200
  }).rankings;
  const forgedRootSnap = structuredClone(validRootSnap);
  forgedRootSnap.types[0].winner.manifestPath = "manifest.json";
  forgedRootSnap.types[0].winner.taskFit.evidenceObservation = strippedManifestPaths.plugins[basePlugin.id];
  assert.throws(() => assertTaskQualifiedSnapshot(forgedRootSnap, m200), /Invalid recommendation observation/);
});

test("future-dated profiles never hide exact-name round trips and applyRecheck validates actual citation repositories and boolean allowTransfer", async () => {
  const m200 = methodologyFor("2.0.0");
  const prevPublished = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-14T06:17:00Z",
    types: [
      { id: "capture", name: "Capture", winner: { id: basePlugin.id, name: basePlugin.name, repository: REPO, upstreamObservedCommit: REV1, taskFit: { evidenceStatus: "current", reviewedAt: "2026-12-22", profileReviewedAt: "2026-12-22", source: makeSource("README.md", "3-3", "Captures screenshots cleanly.", REV1, REPO, README) } }, runnerUp: null, alternatives: [] }
    ]
  };

  // 1. Exact-name round-trip transfer (example/multi -> other/renamed -> example/multi on Dec 13-14)
  //    MUST still be detected on Dec 16 even when review/profile is future-dated Dec 22.
  const roundTripRegistry = {
    status: "available",
    retiredPluginIds: [],
    repositoryMigrations: [
      { pluginIds: [basePlugin.id], fromRepository: "example/multi", toRepository: "other/renamed", nodeId: "R_kgDORound1", databaseId: 202, observedAt: "2026-12-13T00:00:00Z" },
      { pluginIds: [basePlugin.id], fromRepository: "other/renamed", toRepository: "example/multi", nodeId: "R_kgDORound1", databaseId: 202, observedAt: "2026-12-14T00:00:00Z" }
    ],
    sourceIdentities: {
      [basePlugin.id]: {
        repo: REPO,
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDORound1", databaseId: 202, previousRepositories: ["other/renamed"] }
      }
    }
  };
  const futureRev = reviewA(basePlugin, "2026-12-22");
  const futureProf = { ...makeProfile(basePlugin), reviewedAt: "2026-12-22" };
  const docOnlyTree = { truncated: false, tree: [...baseTree.tree, { path: "docs/notes.md", type: "blob", mode: "100644", sha: "9".repeat(40) }] };

  // Mismatched GitHub identity -> unavailable (NOT revalidated-non-material!), excluded from both selection modes.
  const roundTripMismatchObs = await captureEvidence({
    catalog: [basePlugin],
    taskReviews: { schemaVersion: 2, assignments: [futureRev] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: futureProf } },
    taxonomy, registry: roundTripRegistry, now: NOW, version: 2, recheck: m200.eligibility.recheckGrace,
    fetchImpl: async (url) => {
      if (url.includes("/repos/example/multi") && !url.includes("/git/trees/")) {
        return new Response(JSON.stringify({ id: 999, node_id: "R_kgDOWrong", full_name: "example/multi" }));
      }
      if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : docOnlyTree));
      return new Response("", { status: 404 });
    }
  });
  assert.equal(roundTripMismatchObs.plugins[basePlugin.id].status, "unavailable");
  assert.equal(roundTripMismatchObs.plugins[basePlugin.id].migration.verified, false);
  assert.equal(roundTripMismatchObs.plugins[basePlugin.id].migration.reason, "github-identity-mismatch");
  assert.equal(roundTripMismatchObs.plugins[basePlugin.id].migration.ownerChanged, true);
  for (const recover of [false, true]) {
    assert.deepEqual(selectRechecks({
      catalog: [basePlugin],
      taskReviews: { assignments: [futureRev] },
      pluginProfiles: { plugins: { [basePlugin.id]: futureProf } },
      evidenceObservations: roundTripMismatchObs,
      queue: { assignments: [] },
      limit: 10, previous: prevPublished, grace: m200.eligibility.recheckGrace, now: NOW.toISOString(), recover
    }), [], `future-dated round-trip transfer mismatch must not be selected (recover=${recover})`);
  }

  // Daily availability also holds future-dated round-trip transfer as unknown (repository-migrated-review).
  const avail = availabilityFor(
    prevPublished,
    { stateSchemaVersion: 2, generatedAt: NOW.toISOString(), plugins: [basePlugin] },
    { now: NOW, minimumCatalogSize: 1, registry: roundTripRegistry }
  );
  assert.equal(avail.plugins[basePlugin.id].status, "unknown");
  assert.equal(avail.plugins[basePlugin.id].reason, "repository-migrated-review");

  // 2. applyRecheck validates actual proposed citation URLs against existing citations and requires boolean allowTransfer === true.
  const transferredRepo = "https://github.com/newowner/multi";
  const movedPlugin = { ...basePlugin, repo: transferredRepo };
  const origReview = reviewA(basePlugin, "2026-12-01");
  const origProfile = makeProfile(basePlugin);
  const transferMigration = {
    verified: true,
    kind: "cross-owner-transfer",
    fromRepository: REPO,
    toRepository: transferredRepo,
    ownerChanged: true,
    nodeId: "R_kgDOMove1",
    databaseId: 303
  };
  const validObs = {
    schemaVersion: 2,
    status: "migration-pending",
    repository: transferredRepo,
    reviewRevision: REV1,
    currentRevision: REV2,
    migration: transferMigration
  };
  const preparedItem = await prepareRecheck({
    plugin: movedPlugin,
    observation: validObs,
    profile: origProfile,
    reviews: [origReview],
    queued: [{ typeId: "capture", previousPick: true, published: true, leavesNext: true }]
  }, {
    fetchText: async (_repo, _rev, file) => file === "manifest.json" ? Buffer.from(JSON.stringify({ version: "1.0.0" })) : Buffer.from(README),
    compare: async () => ({ commits: 1, truncated: false, files: [] })
  });
  assert.equal(preparedItem.mechanicalStatus, "passages-unchanged");
  assert.equal(preparedItem.migration.ownerChanged, true);

  // Tamper A: remove item.repository and item.migration while keeping destination citations -> MUST reject.
  const strippedItem = structuredClone(preparedItem);
  delete strippedItem.repository;
  delete strippedItem.migration;
  assert.throws(
    () => applyRecheck({ plugins: [strippedItem] }, [basePlugin.id], { assignments: [structuredClone(origReview)] }, { plugins: { [basePlugin.id]: structuredClone(origProfile) } }, "2026-12-16"),
    /verified Stage 4 migration/
  );

  // Tamper B: falsify item.repository back to original REPO while keeping destination citations -> MUST reject.
  const spoofedItem = structuredClone(preparedItem);
  spoofedItem.repository = REPO;
  delete spoofedItem.migration;
  assert.throws(
    () => applyRecheck({ plugins: [spoofedItem] }, [basePlugin.id], { assignments: [structuredClone(origReview)] }, { plugins: { [basePlugin.id]: structuredClone(origProfile) } }, "2026-12-16"),
    /disagrees with proposed citation repository/
  );

  // Tamper C: string "false" for allowTransfer MUST NOT count as approval.
  assert.throws(
    () => applyRecheck({ plugins: [preparedItem] }, [basePlugin.id], { assignments: [structuredClone(origReview)] }, { plugins: { [basePlugin.id]: structuredClone(origProfile) } }, "2026-12-16", { allowTransfer: "false" }),
    /cross-owner repository transfer/
  );

  // Control: boolean allowTransfer: true on genuine verified cross-owner proposal succeeds.
  const applied = applyRecheck({ plugins: [preparedItem] }, [basePlugin.id], { assignments: [structuredClone(origReview)] }, { plugins: { [basePlugin.id]: structuredClone(origProfile) } }, "2026-12-16", { allowTransfer: true });
  assert.deepEqual(applied.applied, [basePlugin.id]);
  assert.equal(applied.profiles.plugins[basePlugin.id].repository, transferredRepo);
});
