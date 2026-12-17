import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { availabilityFor, refreshAvailability } from "../build/availability.mjs";
import { canShowInstallControl } from "../build/compatibility.mjs";
import { withAvailability } from "../build/render.mjs";

const now = new Date("2026-10-29T12:00:00Z");
const pick = { id: "example.tool", repository: "https://github.com/example/tool" };
const rankings = { generatedAt: "2026-10-26T06:00:00Z", source: { catalog: { count: 1 } }, types: [{ winner: pick, runnerUp: null, alternatives: [] }] };
const plugin = { id: pick.id, repo: pick.repository, installAvailable: true, installCommand: "omarchy plugin add tool", upstreamCheckStatus: "passed", verificationCoverage: "snapshot-verified", omarchyCompat: { status: "ready" } };
const catalog = (plugins = [plugin]) => ({ stateSchemaVersion: 2, generatedAt: "2026-10-29T11:00:00Z", plugins });
const options = { now, minimumCatalogSize: 0 };

test("current availability isolates health from weekly scores and covers displayed alternatives", () => {
  const snapshot = structuredClone(rankings);
  snapshot.types[0].alternatives = [{ id: "other", repository: "https://github.com/other/tool" }];
  const before = JSON.stringify(snapshot);
  const result = availabilityFor(snapshot, catalog(), options);
  assert.equal(result.plugins[pick.id].status, "available");
  assert.equal(result.plugins.other.reason, "missing-from-catalog");
  assert.equal(result.rankingsGeneratedAt, snapshot.generatedAt);
  assert.equal(JSON.stringify(snapshot), before);
});

test("availability distinguishes failed, missing, changed and unknown checks", () => {
  for (const [patch, status, reason] of [
    [{ upstreamCheckStatus: "failed" }, "unavailable", "compatibility-failed"],
    [{ upstreamCheckStatus: "unreachable" }, "unavailable", "repository-unreachable"],
    [{ installAvailable: false }, "unavailable", "not-installable"],
    [{ status: "retired" }, "unavailable", "retired"],
    [{ status: "delisted" }, "unavailable", "retired"],
    [{ sourceType: "builtin" }, "unavailable", "built-in"],
    [{ repositoryLayout: "suite", kind: "Suite" }, "unavailable", "suite"],
    [{ omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } }, "unavailable", "omarchy-incompatible"],
    [{ omarchyCompat: undefined }, "unknown", "compatibility-unchecked"],
    [{ repo: "https://github.com/other/repository" }, "unavailable", "repository-changed"],
    [{ upstreamCheckStatus: undefined }, "unknown", "check-unavailable"]
  ]) {
    assert.deepEqual(Object.values(availabilityFor(rankings, catalog([{ ...plugin, ...patch }]), options).plugins).map(({ status, reason }) => ({ status, reason })), [{ status, reason }]);
  }
  assert.equal(availabilityFor(rankings, catalog([{ ...plugin, verificationCoverage: "update-unverified" }]), options).plugins[pick.id].verificationCoverage, "update-unverified");
});

test("availability marks commit drift/missing commits and command<->manual switches as unknown", () => {
  const rev1 = "a".repeat(40);
  const rev2 = "b".repeat(40);
  const reviewedRankings = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-10-26T06:00:00Z",
    source: { catalog: { count: 1 } },
    types: [{
      winner: {
        ...pick,
        upstreamObservedCommit: rev1,
        installCommand: "omarchy plugin add tool",
        installation: { mode: "command", command: "omarchy plugin add tool" }
      },
      runnerUp: null,
      alternatives: []
    }]
  };
  const revMatch = availabilityFor(reviewedRankings, catalog([{ ...plugin, upstreamObservedCommit: rev1 }]), options);
  assert.equal(revMatch.plugins[pick.id].status, "available");

  const revChanged = availabilityFor(reviewedRankings, catalog([{ ...plugin, upstreamObservedCommit: rev2 }]), options);
  assert.equal(revChanged.plugins[pick.id].status, "unknown");
  assert.equal(revChanged.plugins[pick.id].reason, "revision-changed");

  const revMissing = availabilityFor(reviewedRankings, catalog([{ ...plugin, upstreamObservedCommit: undefined }]), options);
  assert.equal(revMissing.plugins[pick.id].status, "unknown");
  assert.equal(revMissing.plugins[pick.id].reason, "revision-missing");

  const switchedToManual = availabilityFor(reviewedRankings, catalog([{
    ...plugin,
    upstreamObservedCommit: rev1,
    installAvailable: false,
    installCommand: "",
    repositoryLayout: "root-plugin",
    manifestPath: "manifest.json"
  }]), options);
  assert.equal(switchedToManual.plugins[pick.id].status, "unknown");
  assert.equal(switchedToManual.plugins[pick.id].reason, "install-mode-changed");

  const lostInstall = availabilityFor(reviewedRankings, catalog([{
    ...plugin,
    upstreamObservedCommit: rev1,
    installAvailable: false,
    installCommand: ""
  }]), options);
  assert.equal(lostInstall.plugins[pick.id].status, "unavailable");
  assert.equal(lostInstall.plugins[pick.id].reason, "not-installable");
});

test("availability rejects truncated, duplicate and stale upstream catalogs", () => {
  assert.throws(() => availabilityFor(rankings, catalog([]), options), /at least/);
  assert.throws(() => availabilityFor(rankings, catalog([plugin, plugin]), options), /duplicate/);
  assert.throws(() => availabilityFor(rankings, { ...catalog(), generatedAt: "2026-10-20" }, options), /stale/);
  assert.throws(() => availabilityFor(rankings, { ...catalog(), stateSchemaVersion: 3 }, options), /Unsupported/);
});

test("failed availability refresh preserves prior files and identical observations are no-ops", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "omapicks-availability-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "data"));
  await writeFile(path.join(root, "data/rankings.json"), JSON.stringify(rankings));
  const fetchImpl = async () => new Response(JSON.stringify(catalog()));
  const result = await refreshAvailability({ root, ...options, fetchImpl, summaryFile: null });
  assert.equal(result.changed, true);
  const previous = await readFile(path.join(root, "data/availability.json"), "utf8");
  assert.equal((await refreshAvailability({ root, ...options, now: new Date(now.getTime() + 60000), fetchImpl, summaryFile: null })).changed, false);
  await assert.rejects(refreshAvailability({ root, ...options, fetchImpl: async () => new Response(JSON.stringify(catalog([]))), summaryFile: null }));
  assert.equal(await readFile(path.join(root, "data/availability.json"), "utf8"), previous);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "data/rankings.json"), "utf8")), rankings);
});

test("availability aggregates migration review dates across all categories regardless of order", () => {
  const rev = "a".repeat(40);
  const checkNow = new Date("2026-12-22T06:00:00Z");
  const livePlugin = {
    ...plugin,
    upstreamObservedCommit: rev,
    omarchyCompat: { status: "ready", issues: [] }
  };
  const liveCatalog = { stateSchemaVersion: 2, generatedAt: "2026-12-22T05:30:00Z", plugins: [livePlugin] };
  const roundTripRegistry = {
    status: "available",
    retiredPluginIds: [],
    repositoryMigrations: [
      { pluginIds: [pick.id], fromRepository: "example/tool", toRepository: "other/renamed", nodeId: "R_kgDOAvail1", databaseId: 404, observedAt: "2026-12-13T00:00:00Z" },
      { pluginIds: [pick.id], fromRepository: "other/renamed", toRepository: "example/tool", nodeId: "R_kgDOAvail1", databaseId: 404, observedAt: "2026-12-14T00:00:00Z" }
    ],
    sourceIdentities: {
      [pick.id]: {
        repo: pick.repository,
        repositoryIdentity: { schemaVersion: 1, nodeId: "R_kgDOAvail1", databaseId: 404, previousRepositories: ["other/renamed"] }
      }
    }
  };
  const makeEntry = (reviewedAt, profileReviewedAt = "2026-12-15") => ({
    ...pick,
    upstreamObservedCommit: rev,
    installCommand: plugin.installCommand,
    installation: { mode: "command", command: plugin.installCommand },
    taskFit: { evidenceStatus: "current", reviewedAt, profileReviewedAt }
  });
  const olderType = { id: "alpha", winner: makeEntry("2026-12-01"), runnerUp: null, alternatives: [] };
  const newerType = { id: "beta", winner: makeEntry("2026-12-15"), runnerUp: null, alternatives: [] };

  for (const orderedTypes of [[olderType, newerType], [newerType, olderType]]) {
    const snap = {
      methodologyVersion: "2.0.0",
      generatedAt: "2026-12-21T06:17:00Z",
      source: { catalog: { count: 1 } },
      types: orderedTypes
    };
    const avail = availabilityFor(snap, liveCatalog, { now: checkNow, minimumCatalogSize: 0, registry: roundTripRegistry });
    assert.equal(avail.plugins[pick.id].status, "unknown");
    assert.equal(avail.plugins[pick.id].reason, "repository-migrated-review");
    const projected = withAvailability(snap, avail);
    for (const type of projected.types) {
      assert.equal(canShowInstallControl(type.winner), false);
    }
  }

  // Control: when both categories are reviewed after the Dec 13-14 round trip, availability stays available.
  const bothReviewedSnap = {
    methodologyVersion: "2.0.0",
    generatedAt: "2026-12-21T06:17:00Z",
    source: { catalog: { count: 1 } },
    types: [
      { id: "alpha", winner: makeEntry("2026-12-15"), runnerUp: null, alternatives: [] },
      { id: "beta", winner: null, runnerUp: null, alternatives: [makeEntry("2026-12-15")] }
    ]
  };
  const availClean = availabilityFor(bothReviewedSnap, liveCatalog, { now: checkNow, minimumCatalogSize: 0, registry: roundTripRegistry });
  assert.equal(availClean.plugins[pick.id].status, "available");
  const projectedClean = withAvailability(bothReviewedSnap, availClean);
  assert.equal(canShowInstallControl(projectedClean.types[0].winner), true);
  assert.equal(canShowInstallControl(projectedClean.types[1].alternatives[0]), true);
});
