import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { availabilityFor } from "../build/availability.mjs";
import { canShowInstallControl, isManualRootCandidate, isSuiteListing, normalizeCompatibility, normalizeInstallation } from "../build/compatibility.mjs";
import { deriveMethodology, methodologyFor } from "../build/methodology.mjs";
import { eligibilityReason } from "../build/rank.mjs";
import { renderFixtureType, withAvailability } from "../build/render.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/qa-policy-2026-12-16.json", import.meta.url), "utf8"));

test("normalizeCompatibility preserves explicit tri-state status and issue summaries", () => {
  const ready = normalizeCompatibility(fixture.plugins.readyCommand, { observedAt: fixture.capturedAt });
  assert.equal(ready.status, "ready");
  assert.deepEqual(ready.issues, []);

  const broken = normalizeCompatibility(fixture.plugins.needsFixes, { observedAt: fixture.capturedAt });
  assert.equal(broken.status, "needs-fixes");
  assert.deepEqual(broken.issues, ["qt612-unqualified-color", "third-party-service-restricted"]);
  assert.deepEqual(broken.issueSummaries, ["Qt 6.12 unqualified Color.*", "restricted serviceFor() lookup"]);

  const omitted = normalizeCompatibility(fixture.plugins.compatOmitted, { observedAt: fixture.capturedAt });
  assert.equal(omitted.status, "unchecked");
  assert.deepEqual(omitted.issues, []);
});

test("installation normalization and structural eligibility distinguish command, manual root, monorepo, and suite", () => {
  assert.equal(normalizeInstallation(fixture.plugins.readyCommand).mode, "command");
  assert.equal(normalizeInstallation(fixture.plugins.manualRootReady, { instructionsUrl: "https://github.com/example/manual-root/blob/4444/README.md" }).mode, "manual");
  assert.equal(isManualRootCandidate(fixture.plugins.manualRootReady), true);
  assert.equal(isManualRootCandidate(fixture.plugins.manualMonorepo), false);
  assert.equal(isManualRootCandidate(fixture.plugins.shellSuite), false);
  assert.equal(isSuiteListing(fixture.plugins.shellSuite), true);

  const strictMethod = deriveMethodology(methodologyFor("1.5.0"), {
    eligibility: { omarchyCompat: true, requireHealthPassed: true, allowManualRoot: true }
  }, "compat-check");
  assert.equal(eligibilityReason(fixture.plugins.readyCommand, strictMethod), null);
  assert.equal(eligibilityReason(fixture.plugins.manualRootReady, strictMethod), null);
  assert.equal(eligibilityReason(fixture.plugins.needsFixes, strictMethod), "omarchy-incompatible");
  assert.equal(eligibilityReason(fixture.plugins.compatOmitted, strictMethod), "compatibility-unchecked");
  assert.equal(eligibilityReason(fixture.plugins.manualMonorepo, strictMethod), "not-installable");
  assert.equal(eligibilityReason(fixture.plugins.shellSuite, strictMethod), "suite");
  assert.equal(eligibilityReason({ ...fixture.plugins.readyCommand, upstreamCheckStatus: undefined }, strictMethod), "health-check-missing");
});

test("affirmative install predicate suppresses commands for legacy v1, unknown, needs-fixes, unchecked, and grace", () => {
  const revision = "1".repeat(40);
  const rankings = {
    methodologyVersion: "1.5.0",
    week: "2026-W51",
    generatedAt: "2026-12-15T02:00:00Z",
    source: { catalog: { count: 1 } },
    types: [{
      id: "system-monitor",
      name: "System Monitor",
      description: "Monitor host CPU and memory",
      eligibleCount: 1,
      winner: {
        id: fixture.plugins.readyCommand.id,
        name: fixture.plugins.readyCommand.name,
        author: "Example",
        description: fixture.plugins.readyCommand.description,
        repository: fixture.plugins.readyCommand.repo,
        detailUrl: "https://plugins.omarchy.org/plugin.html?id=example.ready-cmd",
        installCommand: fixture.plugins.readyCommand.installCommand,
        verificationCoverage: "snapshot-verified",
        score: 0.85,
        metrics: { copies: 50, hearts: 10, stars: 20, views: 200 },
        normalized: { freshness: 0.9 },
        taskFit: {
          qualified: true, role: "core", provenance: "repository-evidence", reviewedAt: "2026-12-01",
          reason: "Displays host CPU and memory usage.", constraints: [], pluginRequirements: [],
          requirementsStatus: "reviewed", evidenceStatus: "current",
          source: { url: `${fixture.plugins.readyCommand.repo}/blob/${revision}/README.md`, revision, path: "README.md", evidence: "Shows CPU and RAM." },
          sources: [{ url: `${fixture.plugins.readyCommand.repo}/blob/${revision}/README.md`, revision, path: "README.md", evidence: "Shows CPU and RAM." }],
          profileSources: [{ url: `${fixture.plugins.readyCommand.repo}/blob/${revision}/README.md`, revision, path: "README.md", evidence: "No extra dependencies." }]
        }
      },
      runnerUp: null,
      alternatives: []
    }]
  };

  // Transition state 1: legacy v1 availability (no compatibility object) -> unknown + command suppressed
  const legacyAvail = {
    schemaVersion: 1,
    generatedAt: "2026-12-16T03:00:00Z",
    catalogGeneratedAt: "2026-12-16T02:30:00Z",
    rankingsGeneratedAt: rankings.generatedAt,
    plugins: { [fixture.plugins.readyCommand.id]: { status: "available", reason: null, checkedAt: "2026-12-16T03:00:00Z", verificationCoverage: "snapshot-verified" } }
  };
  const legacyProj = withAvailability(rankings, legacyAvail);
  assert.equal(legacyProj.types[0].winner.availability.status, "unknown");
  assert.equal(legacyProj.types[0].winner.availability.reason, "compatibility-unobserved");
  assert.equal(canShowInstallControl(legacyProj.types[0].winner), false);
  const legacyHtml = renderFixtureType(legacyProj.types[0], legacyProj);
  assert.match(legacyHtml, /predates Omarchy compatibility checks/);
  assert.doesNotMatch(legacyHtml, /data-install-copy/);

  // Transition state 2: v2 availability with ready -> affirmative install command shown
  const readyAvail = availabilityFor(rankings, { stateSchemaVersion: 2, generatedAt: "2026-12-16T12:00:00Z", plugins: [fixture.plugins.readyCommand] }, { now: new Date("2026-12-16T12:30:00Z"), minimumCatalogSize: 0 });
  const readyProj = withAvailability(rankings, readyAvail);
  assert.equal(readyProj.types[0].winner.availability.status, "available");
  assert.equal(canShowInstallControl(readyProj.types[0].winner), true);
  const readyHtml = renderFixtureType(readyProj.types[0], readyProj);
  assert.match(readyHtml, /Marketplace compatibility check passed/);
  assert.match(readyHtml, /data-install-copy/);

  // Needs-fixes -> unavailable + issue summary + install suppressed
  const brokenCatalog = { stateSchemaVersion: 2, generatedAt: "2026-12-16T12:00:00Z", plugins: [{ ...fixture.plugins.readyCommand, omarchyCompat: fixture.plugins.needsFixes.omarchyCompat }] };
  const brokenProj = withAvailability(rankings, availabilityFor(rankings, brokenCatalog, { now: new Date("2026-12-16T12:30:00Z"), minimumCatalogSize: 0 }));
  assert.equal(brokenProj.types[0].winner.availability.status, "unavailable");
  assert.equal(brokenProj.types[0].winner.availability.reason, "omarchy-incompatible");
  const brokenHtml = renderFixtureType(brokenProj.types[0], brokenProj);
  assert.match(brokenHtml, /Qt 6\.12 unqualified Color\.\*/);
  assert.doesNotMatch(brokenHtml, /data-install-copy/);

  // Unchecked -> unknown + install suppressed
  const uncheckedCatalog = { stateSchemaVersion: 2, generatedAt: "2026-12-16T12:00:00Z", plugins: [{ ...fixture.plugins.readyCommand, omarchyCompat: undefined }] };
  const uncheckedProj = withAvailability(rankings, availabilityFor(rankings, uncheckedCatalog, { now: new Date("2026-12-16T12:30:00Z"), minimumCatalogSize: 0 }));
  assert.equal(uncheckedProj.types[0].winner.availability.status, "unknown");
  assert.equal(uncheckedProj.types[0].winner.availability.reason, "compatibility-unchecked");
  assert.equal(canShowInstallControl(uncheckedProj.types[0].winner), false);
  assert.doesNotMatch(renderFixtureType(uncheckedProj.types[0], uncheckedProj), /data-install-copy/);

  // Affirmative install predicate fails closed on missing observations, revision drift/absence,
  // grace-pending picks (across 1.5.0 and 2.0.0), and unhashed or unbound manual install links.
  assert.equal(canShowInstallControl({ ...rankings.types[0].winner, availability: null }, methodologyFor("1.5.0")), false);
  assert.equal(canShowInstallControl({ ...rankings.types[0].winner, availability: undefined }, methodologyFor("2.0.0")), false);
  assert.equal(canShowInstallControl({
    ...readyProj.types[0].winner,
    taskFit: { ...readyProj.types[0].winner.taskFit, evidenceStatus: "recheck-pending" }
  }, methodologyFor("1.5.0")), false);
  assert.equal(canShowInstallControl({
    ...readyProj.types[0].winner,
    availability: { ...readyProj.types[0].winner.availability, observedCommit: "f".repeat(40) }
  }, methodologyFor("2.0.0")), false);
  const manualUrl = `https://github.com/example/root/blob/${fixture.plugins.readyCommand.upstreamObservedCommit}/README.md`;
  const validManual = {
    id: "example.root",
    installCommand: null,
    upstreamObservedCommit: fixture.plugins.readyCommand.upstreamObservedCommit,
    installation: { mode: "manual", instructionsUrl: manualUrl },
    taskFit: {
      evidenceStatus: "current",
      installationSource: { url: manualUrl, revision: fixture.plugins.readyCommand.upstreamObservedCommit, path: "README.md", sha256: "a".repeat(64), evidence: "README.md lines 1-1:\nInstall" }
    },
    availability: { status: "available", installationMode: "manual", observedCommit: fixture.plugins.readyCommand.upstreamObservedCommit, compatibility: { status: "ready" } }
  };
  assert.equal(canShowInstallControl(validManual, methodologyFor("2.0.0")), true);
  assert.equal(canShowInstallControl({ ...validManual, availability: { ...validManual.availability, installationMode: undefined } }, methodologyFor("2.0.0")), false);
  assert.equal(canShowInstallControl({ ...readyProj.types[0].winner, availability: { ...readyProj.types[0].winner.availability, installationMode: undefined } }, methodologyFor("1.5.0")), false);
  assert.equal(canShowInstallControl({ ...validManual, taskFit: { ...validManual.taskFit, installationSource: { ...validManual.taskFit.installationSource, sha256: undefined } } }, methodologyFor("2.0.0")), false);
  assert.equal(canShowInstallControl({ ...validManual, installation: { mode: "manual", instructionsUrl: "https://example.org/other" } }, methodologyFor("2.0.0")), false);
});
