import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseBatch, reviewBatch, scopeHint, writeBatch } from "../scripts/review-batch.mjs";

const now = "2026-12-23T12:00:00.000Z";
const revision = "a".repeat(40);
const plugin = (id) => ({ id, name: id, repo: "https://github.com/test/" + id,
  upstreamObservedCommit: revision, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" },
  installAvailable: true, installCommand: "install " + id });
const candidate = (id) => ({ ...plugin(id), taskFit: { evidenceStatus: "current" } });
const entry = (pluginId, typeId, extra = {}) => ({ pluginId, typeId, name: pluginId, repository: plugin(pluginId).repo,
  firstSeenAt: now, status: "pending", previousPick: false, wouldEnterPodium: true, ...extra });

test("staged setup counts, vacancies and displacements stay separate from weekly slots", async () => {
  const grace = candidate("paused");
  grace.taskFit.evidenceStatus = "recheck-pending";
  const rankings = { types: [
    { id: "idle-sleep", winner: grace },
    { id: "single", winner: candidate("one"), runnerUp: candidate("missing") },
    { id: "two", winner: candidate("one"), runnerUp: candidate("two") },
    { id: "full", winner: candidate("one"), runnerUp: candidate("two"), alternatives: [candidate("three")] }
  ] };
  const availability = { plugins: Object.fromEntries(["one", "two", "three", "paused"].map((id) =>
    [id, { status: "available", observedCommit: revision, compatibility: { status: "ready" }, installationMode: "command" }])) };
  const reviewQueue = [
    entry("multi", "single"), entry("full-lead", "full"), entry("two-lead", "two"),
    entry("multi", "idle-sleep"), entry("inactive", "single"), entry("three", "full"), entry("other", "single")
  ];
  const plugins = [...new Set(reviewQueue.map((q) => q.pluginId))].map(plugin);
  plugins.find((p) => p.id === "inactive").omarchyCompat.status = "unchecked";
  const inputs = { now, methodologyVersion: "2.0.0", catalog: { body: { plugins } },
    taxonomy: { types: rankings.types.map(({ id }) => ({ id, task: "Read this", contract: { version: 1 } })) },
    taskReviews: { assignments: [{ pluginId: "other", typeId: "single", decision: "qualified" }] } };
  const report = reviewBatch(inputs, { rankings, reviewQueue }, availability, 2);
  assert.deepEqual(report.coverage.map((t) => t.setupCount), [0, 1, 2, 3]);
  assert.equal(report.batch.length, 2);
  assert.equal(report.batch[0].pluginId, "multi");
  assert.equal(report.batch[0].revision, revision);
  assert.equal(report.batch[0].assignments.length, 2);
  const items = [...report.batch, ...report.backlog].flatMap((p) => p.assignments.map((task) => ({ ...task, pluginId: p.pluginId })));
  const keys = (rows) => rows.map((r) => r.pluginId + "/" + r.typeId).sort();
  assert.deepEqual(keys([...items, ...report.inactiveWatchlist]), keys(reviewQueue));
  assert.deepEqual(keys(items.filter((t) => t.displacement)), ["full-lead/full"]);
  assert.equal(report.inactiveWatchlist[0].inactiveReason, "omarchy-unchecked");
  assert.deepEqual(reviewBatch(inputs, { rankings, reviewQueue: reviewQueue.toReversed() }, availability, 2), report);
  const restored = reviewBatch({ ...inputs, previousInactiveReviewedKeys: ["other/single"] }, { rankings, reviewQueue }, availability, 2);
  assert.equal(restored.batch[0].pluginId, "other");
  assert.ok(restored.batch[0].assignments[0].returning);
  assert.equal(restored.batch[0].assignments[0].priorityTier, 2);
  const dir = await mkdtemp(join(tmpdir(), "omapicks-batch-"));
  await writeBatch(dir, report);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "priorities.json"), "utf8")), JSON.parse(JSON.stringify(report.batch)));
});

test("published reviews can exceed the budget and old low-scoring leads rotate independently of popularity", () => {
  const urgent = ["a", "b", "c"].map((id) => entry(id, "same", { published: true }));
  assert.deepEqual([...chooseBatch(urgent, now, 2).keys()], ["a", "b", "c"]);
  const older = { firstSeenAt: "2026-10-30T00:00:00.000Z", prospectiveScore: 0 };
  const queue = [entry("x", "first"), entry("repeat", "first"), entry("y", "second"),
    entry("old1", "last", older), entry("old2", "last", older)];
  const selected = chooseBatch(queue, now, 3);
  assert.deepEqual([...selected.keys()].slice(0, 2), ["x", "y"]);
  assert.equal([...selected.values()][2].reason, "oldest");
  assert.notDeepEqual(chooseBatch(queue, "2026-12-30T12:00:00.000Z", 3), selected);
  assert.throws(() => chooseBatch(queue, now, 0), /positive/);
});

test("report hints distinguish targets without vetoing secondary features", () => {
  const fit = (id, description) => scopeHint(id, { ...plugin("new.listing"), description }).fit;
  assert.equal(fit("idle-sleep", "Podcast player with a sleep timer"), -1);
  assert.equal(fit("idle-sleep", "Set keyboard idle timeout"), -1);
  assert.equal(fit("idle-sleep", "Music sleep timer. Set idle timeouts and suspend after inactivity."), 1);
  assert.equal(fit("audio", "Earbuds and Bluetooth codec settings"), -1);
  assert.equal(fit("audio", "Earbuds, plus a mixer with input and output volume and a default switch"), 1);
  assert.equal(fit("calendar", "Clock with date and month grid"), -1);
  assert.equal(fit("calendar", "Clock with date and an upcoming events list"), 1);
  assert.equal(fit("battery", "Keyboard battery percentage"), -1);
  assert.equal(fit("battery", "Laptop and keyboard battery percentages"), 0);
});
