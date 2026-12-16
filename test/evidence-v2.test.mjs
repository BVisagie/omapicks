import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { canShowInstallControl } from "../build/compatibility.mjs";
import {
  canonicalManifestPath,
  captureEvidence,
  checkPassages,
  diffTrees,
  evaluateSourceObservation,
  isSensitiveEntry
} from "../build/evidence.mjs";
import { deriveMethodology, methodologyFor } from "../build/methodology.mjs";
import { rankPlugins } from "../build/rank.mjs";
import { assertTaskQualifiedSnapshot, graceHistoryKey, taskMetadataHash, updateTaskReviewQueue } from "../build/task-fit.mjs";
import { collectCitations } from "../scripts/capture-review-evidence.mjs";
import { applyRecheck, classifyRiskTier, parseArgs, prepareRecheck, selectRechecks } from "../scripts/recheck-reviews.mjs";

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
    { path: "nested/manifest.json", mode: "100644", type: "blob" }
  ]) {
    assert.equal(isSensitiveEntry(entry, "manifest.json"), true, `${entry.path} (${entry.mode}/${entry.type}) must be sensitive`);
  }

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
  const fetchTree = (after) => async (url) => {
    if (url.includes("/git/trees/")) return new Response(JSON.stringify(url.includes(REV1) ? baseTree : after));
    return new Response("", { status: 404 });
  };

  // Week 0: clean current snapshot at REV1.
  const pluginW0 = { ...basePlugin, upstreamObservedCommit: REV1 };
  const obsW0 = await captureEvidence({
    catalog: [pluginW0], taskReviews: { schemaVersion: 2, assignments: [reviewA(pluginW0)] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile(pluginW0) } },
    taxonomy, now: week0, fetchImpl: fetchTree(baseTree), version: 2, recheck: V2_METHOD.eligibility.recheckGrace
  });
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
  const runW1 = rankPlugins({
    catalog: [basePlugin], stats: { [basePlugin.id]: { copies: 20, hearts: 5, views: 50 } },
    taxonomy, taskReviews: { schemaVersion: 2, assignments: [reviewA()] },
    pluginProfiles: { schemaVersion: 1, plugins: { [basePlugin.id]: makeProfile() } },
    evidenceObservations: obsW1, previous: runW0.rankings, now: week1, methodology: V2_METHOD
  });
  const gracedWinner = runW1.rankings.types[0].winner;
  assert.equal(gracedWinner.id, basePlugin.id);
  assert.equal(gracedWinner.taskFit.evidenceStatus, "recheck-pending");
  assert.equal(canShowInstallControl({ ...gracedWinner, availability: { status: "available", compatibility: { status: "ready" } } }, V2_METHOD), false);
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
  const brokenPlugin = { ...basePlugin, id: "example.broken", omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } };
  const installSource = makeSource("INSTALL.md", "3-3", "Copy files into ~/.config/omarchy/plugins/example.multi.", REV1, movedRepo, INSTALL_DOC);
  const profileMoved = makeProfile(movedPlugin, { installationSource: installSource });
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
    taskReviews: { assignments: [reviewA(movedPlugin), reviewA(brokenPlugin)] },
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
  const reviewsDoc = { schemaVersion: 2, assignments: [reviewA(movedPlugin)] };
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
