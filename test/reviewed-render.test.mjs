import assert from "node:assert/strict";
import test from "node:test";
import { availabilityFor } from "../build/availability.mjs";
import {
  renderFixtureBadge, renderFixtureChangelog, renderFixtureFeed, renderFixtureHome,
  renderFixtureMethodology, renderFixtureType, withAvailability
} from "../build/render.mjs";

const revision = "a".repeat(40);
function candidate(id = "forecast") {
  const source = {
    url: "https://github.com/example/weather", revision, path: "docs/Weather setup.md",
    evidence: "Shows current conditions and a forecast. <script>untrusted()</script>"
  };
  return {
    id, name: `Forecast ${id}`, author: "Example", description: "Weather and forecast",
    repository: "https://github.com/example/weather", detailUrl: `https://plugins.omarchy.org/plugin.html?id=${id}`,
    installCommand: `omarchy plugin add https://github.com/example/${id}.git`,
    verificationCoverage: "snapshot-verified", score: 0.8, metrics: { copies: 12, hearts: 4, views: 40, stars: 7 },
    normalized: { freshness: 0.8 },
    taskFit: {
      qualified: true, role: "core", provenance: "repository-evidence", reviewedAt: "2026-10-26",
      reason: "Shows local conditions and a multi-day forecast.", constraints: ["Requires a weather API key."],
      pluginRequirements: ["Requires a weather API key.", "Requires Omarchy 4."], requirementsStatus: "reviewed",
      source, sources: [source], profileSources: [{ ...source, evidence: "Requires Omarchy 4 and a weather API key." }],
      lastValidatedAt: "2026-10-28T06:00:00Z", evidenceStatus: "current"
    }
  };
}

function snapshot() {
  return {
    methodologyVersion: "1.3.0", week: "2026-W44", generatedAt: "2026-10-26T06:00:00Z",
    types: [{ id: "weather", name: "Weather", description: "Current conditions and forecasts", eligibleCount: 3,
      pendingCount: 8, winner: candidate(), runnerUp: { ...candidate("rain"), score: 0.7 },
      alternatives: [candidate("snow")],
      builtIns: [{ id: "omarchy.weather", name: "Weather pill", description: "Displays current conditions", sourceUrl: "https://github.com/omacom/omarchy" }]
    }]
  };
}

function observation(rankings, plugins) {
  return { schemaVersion: 1, generatedAt: "2026-10-29T06:00:00Z", rankingsGeneratedAt: rankings.generatedAt,
    catalogGeneratedAt: "2026-10-29T05:00:00Z", plugins };
}

test("reviewed shortlists foreground requirements, pinned evidence and honest coverage before popularity", () => {
  const rankings = snapshot();
  const type = rankings.types[0];
  const html = renderFixtureType(type, rankings);
  assert.match(html, /01 Leading reviewed option/);
  assert.match(html, /02 Another reviewed option/);
  assert.match(html, /3 qualified options/);
  assert.match(html, /8 pending research leads/);
  assert.match(html, /Pending matches have not been established as suitable alternatives/);
  assert.match(html, /Repository evidence reviewed · Reviewed 2026-10-26/);
  assert.match(html, /Evidence checked October 28, 2026/);
  assert.match(html, /Known installation requirements reviewed/);
  assert.match(html, /Requires a weather API key\. Requires Omarchy 4\./);
  assert.doesNotMatch(html, /Requires a weather API key\. Requires a weather API key\./);
  assert.match(html, /<details class="capability-evidence"><summary>Read the supporting evidence/);
  assert.ok(html.includes(`/blob/${revision}/docs/Weather%20setup.md`));
  assert.match(html, /Requirements evidence/);
  assert.match(html, /&lt;script&gt;untrusted\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>untrusted/);
  assert.match(html, /Installation and task completion have not been tested/);
  assert.match(html, /Compare the documented built-in capabilities/);
  assert.ok(html.indexOf("More choices for this task") < html.indexOf('id="comparison-heading"'));
  assert.match(html, /not a quality grade, confidence percentage, or measure of task success/);
  assert.doesNotMatch(html, /01 Champion|02 Runner-up|class="why-won"|It won mainly/);
  const home = renderFixtureHome(rankings);
  assert.match(home, /Find your next/);
  assert.match(home, /Reviewed options for/);
  assert.doesNotMatch(home, /Best <a|Compare champion and runner-up/);
  assert.match(renderFixtureMethodology(rankings), /Requirements establish suitability/);
});

test("missing requirements and evidence that needs review remain explicit", () => {
  const rankings = snapshot();
  const fit = rankings.types[0].winner.taskFit;
  delete fit.requirementsStatus;
  delete fit.pluginRequirements;
  fit.evidenceStatus = "changed";
  fit.sources[0].url = "javascript:alert(1)";
  const html = renderFixtureType(rankings.types[0], rankings);
  assert.match(html, /Installation requirements have not been fully reviewed/);
  assert.match(html, /Source evidence changed; re-review is pending/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test("related scope keeps setup disclosures and review evidence without claiming task qualification", () => {
  const rankings = snapshot();
  const related = candidate("related");
  related.taskFit = { ...related.taskFit, qualified: false, status: "related", role: "integration", reason: "Only displays reports from a separate weather service.", pluginRequirements: ["Requires a paid service account."] };
  rankings.types[0].relatedTools = [related];
  const html = renderFixtureType(rankings.types[0], rankings);
  assert.match(html, /Narrower scope:<\/strong> Only displays reports/);
  assert.match(html, /Requires a paid service account/);
});

test("current availability suppresses only unavailable installs, without changing weekly selection or badges", () => {
  const rankings = snapshot();
  const before = structuredClone(rankings);
  const badge = renderFixtureBadge(rankings.types[0], rankings);
  const catalog = { stateSchemaVersion: 2, generatedAt: "2026-10-29T05:00:00Z", plugins: ["forecast", "rain"].map((id) => ({
    id, repo: candidate(id).repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: candidate(id).installCommand,
    upstreamCheckStatus: id === "forecast" ? "unreachable" : "passed", verificationCoverage: "update-unverified",
    omarchyCompat: { status: "ready" }
  })) };
  const current = withAvailability(rankings, availabilityFor(rankings, catalog, { now: new Date("2026-10-29T06:00:00Z"), minimumCatalogSize: 0 }));
  assert.deepEqual(rankings, before);
  assert.equal(current.types[0].winner.id, rankings.types[0].winner.id);
  assert.equal(current.types[0].winner.score, rankings.types[0].winner.score);
  assert.equal(renderFixtureBadge(current.types[0], current), badge);
  const html = renderFixtureType(current.types[0], current);
  assert.match(html, /Current availability observed <time datetime="2026-10-29T06:00:00\.000Z">October 29, 2026<\/time>/);
  assert.match(html, /Currently unavailable/);
  assert.match(html, /Weekly selection is unchanged/);
  assert.match(html, /Verified snapshot; update unverified/);
  assert.doesNotMatch(html, /<code>omarchy plugin add https:\/\/github\.com\/example\/forecast\.git<\/code>/);
  assert.match(html, /<code>omarchy plugin add https:\/\/github\.com\/example\/rain\.git<\/code>/);
  assert.match(html, /This plugin is no longer listed in the marketplace/);
  assert.match(html, /The marketplace could not reach the repository/);
  const home = renderFixtureHome(current);
  assert.match(home, /<span class="match">Forecast forecast · Example<\/span>/);
  assert.match(home, /<small class="warn">[^<]*currently unavailable/);
});

test("availability producer reason codes render as readable explanations", () => {
  const rankings = snapshot();
  const plugin = { id: "forecast", repo: candidate().repository, installAvailable: true, installCommand: candidate().installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } };
  for (const [patch, expected] of [
    [null, "This plugin is no longer listed in the marketplace"],
    [{ repo: "https://github.com/other/weather" }, "The listing now points to a different repository"],
    [{ upstreamCheckStatus: "failed" }, "The latest marketplace compatibility check failed"],
    [{ upstreamCheckStatus: "unreachable" }, "The marketplace could not reach the repository"],
    [{ omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } }, "Static QML check reported Omarchy 4.5 / 4.6+ compatibility issues"],
    [{ omarchyCompat: undefined }, "Static Omarchy compatibility check is unavailable for this listing"],
    [{ status: "retired" }, "The marketplace has retired this plugin"],
    [{ installAvailable: false }, "The marketplace no longer provides an install command"],
    [{ sourceType: "builtin" }, "This plugin is now included with Omarchy"],
    [{ upstreamCheckStatus: undefined }, "The marketplace has not reported a current check"]
  ]) {
    const availability = availabilityFor(rankings, { stateSchemaVersion: 2, generatedAt: "2026-10-29T05:00:00Z", plugins: patch ? [{ ...plugin, ...patch }] : [] },
      { now: new Date("2026-10-29T06:00:00Z"), minimumCatalogSize: 0 });
    const current = withAvailability(rankings, availability);
    const html = renderFixtureType(current.types[0], current);
    assert.ok(html.includes(expected), availability.plugins.forecast.reason);
    assert.ok(!html.includes(` ${availability.plugins.forecast.reason}. `));
  }
  const unknown = withAvailability(rankings, observation(rankings, { forecast: { status: "unknown", reason: "new-internal-code", checkedAt: "2026-10-29T05:00:00Z" } }));
  const html = renderFixtureType(unknown.types[0], unknown);
  assert.match(html, /No additional availability details are available/);
  assert.doesNotMatch(html, /new-internal-code/);
});

test("mismatched, absent or malformed observations cannot masquerade as current passed checks", () => {
  const rankings = snapshot();
  const passed = { status: "available", checkedAt: "2026-10-29T05:00:00Z", verificationCoverage: "snapshot-verified" };
  const stale = { ...observation(rankings, { forecast: passed }), rankingsGeneratedAt: "2026-10-19T06:00:00Z" };
  for (const artifact of [null, stale, observation(rankings, {}), observation(rankings, { forecast: { ...passed, checkedAt: "bad date" } })]) {
    const current = withAvailability(rankings, artifact);
    assert.equal(current.types[0].winner.availability.status, "unknown");
    const html = renderFixtureType(current.types[0], current);
    assert.match(html, /Current availability unknown/);
    assert.doesNotMatch(html, /Marketplace check passed/);
  }
});

test("history keeps its original labels and never acquires a current availability overlay", () => {
  const legacy = { ...snapshot(), methodologyVersion: "1.2.0", week: "2026-W43", changes: [
    { typeId: "weather", typeName: "Weather", current: { id: "old", name: "Old Pick" }, previous: null }
  ] };
  const modern = { ...snapshot(), changes: [
    { typeId: "weather", typeName: "Weather", current: { id: "new", name: "New Pick" }, previous: { id: "old", name: "Old Pick" } }
  ] };
  const projected = withAvailability(legacy, observation(legacy, { forecast: { status: "unavailable", checkedAt: "2026-10-29T05:00:00Z" } }));
  assert.deepEqual(projected, legacy);
  assert.match(renderFixtureBadge(legacy.types[0], legacy), /Weather champion:/);
  assert.match(renderFixtureBadge(modern.types[0], modern), /Weather leading reviewed option:/);
  assert.match(renderFixtureChangelog([modern, legacy]), /1 category received its first champion/);
  const { page, rss } = renderFixtureFeed([modern, legacy]);
  assert.match(page, /Weekly selection changes/);
  for (const output of [page, rss]) {
    assert.match(output, /Old Pick became the Weather champion/);
    assert.match(output, /New Pick became the Weather leading reviewed option/);
  }
});

test("retained modern history describes qualification holds at their publication, not as current state", () => {
  const rankings = snapshot();
  rankings.runnerUpChanges = [
    { typeId: "weather", typeName: "Weather", kind: "displaced", previous: { id: "rain", name: "Rain" }, current: { id: "other", name: "Other" }, reason: "awaiting-task-qualification" },
    { typeId: "weather", typeName: "Weather", kind: "displaced", previous: { id: "other", name: "Other" }, current: { id: "rain", name: "Rain" } }
  ];
  const html = renderFixtureChangelog([rankings]);
  assert.match(html, /At that publication, Rain was awaiting task qualification before it could compete/);
  assert.doesNotMatch(html, /Rain is awaiting/);
  assert.match(html, /Rain<\/strong> replaced Other/);
});

test("reviewed popularity is compact, ranked and secondary to capabilities", () => {
  const modern = snapshot();
  const type = modern.types[0];
  type.winner.name = 'OmaStats <script>bad()</script>';
  type.winner.score = 0.941225;
  type.runnerUp.score = 0.779123;
  const before = structuredClone(modern);
  const html = renderFixtureType(type, modern);
  assert.deepEqual(modern, before, "presentation must not mutate stored scores or ordering");
  assert.match(html, /Popularity index · 0–100/);
  assert.match(html, /Popularity among reviewed Weather options/);
  assert.match(html, /Top 2 of 3 qualified options · 2026-W44/);
  assert.match(html, /#1<\/span> OmaStats &lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(html, /class="popularity-value">94 <span>\/ 100/);
  assert.match(html, /class="popularity-value">78 <span>\/ 100/);
  assert.match(html, /aria-hidden="true"><span class="popularity-fill" style="width:94\.1225%"/);
  assert.match(html, /Relative popularity for this category and week; not a quality rating or success percentage/);
  assert.match(html, /<details class="popularity-details">\s*<summary>Why this order\? <svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg><\/summary>/);
  assert.match(html, /<code>0\.941225<\/code>/);
  assert.match(html, /<code>0\.779123<\/code>/);
  assert.match(html, /Install-command copies<\/th>/);
  assert.doesNotMatch(html, /class="dial"|scoreboard|score-num|score-apart|class="meter"|<script>bad/);
  const champion = html.indexOf('pick-card first champion"');
  const other = html.indexOf('pick-card"');
  const comparison = html.indexOf('class="glass popularity-comparison"');
  assert.ok(champion > -1 && champion < other && other < comparison);
  assert.ok(html.indexOf("More choices for this task") < comparison);
  assert.ok(html.indexOf('class="popularity-details"') < html.indexOf('class="comparison-table"'));
});

test("rounded ties retain stored precision and single or empty shortlists stay honest", () => {
  const rankings = snapshot();
  const type = rankings.types[0];
  type.winner.score = 0.800001;
  type.runnerUp.score = 0.8;
  const html = renderFixtureType(type, rankings);
  assert.equal([...html.matchAll(/class="popularity-value">80 /g)].length, 2);
  assert.match(html, /<code>0\.800001<\/code>/);
  assert.match(html, /Equal displayed numbers can hide small score differences/);
  assert.match(html, /exact ties are broken by install-command copies, hearts, GitHub stars, then plugin ID/);
  type.winner.score = 0;
  type.runnerUp = null;
  type.eligibleCount = 1;
  const single = renderFixtureType(type, rankings);
  assert.match(single, /1 qualified option · 2026-W44/);
  assert.match(single, /class="popularity-value">0 <span>\/ 100/);
  assert.doesNotMatch(single, /Top 2|#2<\/span>|score-vs|score-apart|class="dial"/);
  type.winner = null;
  type.eligibleCount = 0;
  assert.doesNotMatch(renderFixtureType(type, rankings), /class="glass popularity-comparison"/);
});

test("popularity index rounds decimal half-points up without rounding the bars or stored scores", () => {
  const rankings = snapshot();
  const type = rankings.types[0];
  type.runnerUp = null;
  type.eligibleCount = 1;
  for (const [score, expected] of [[0.145, 15], [0.285, 29], [0.565, 57], [0.575, 58], [0.144999, 14], [0.145001, 15], [1, 100]]) {
    type.winner.score = score;
    const html = renderFixtureType(type, rankings);
    assert.ok(html.includes(`class="popularity-value">${expected} <span>/ 100`), `score ${score}`);
    assert.ok(html.includes(`class="popularity-fill" style="width:${score * 100}%"`));
    assert.ok(html.includes(`<code>${score}</code>`));
    assert.equal(type.winner.score, score);
  }
});

test("historical snapshots keep their original score presentation", () => {
  const legacy = { ...snapshot(), methodologyVersion: "1.2.0", week: "2026-W43" };
  const old = renderFixtureType(legacy.types[0], legacy);
  assert.match(old, /aria-label="Combined popularity score 0\.800"/);
  assert.match(old, /<span class="score-apart"><b>14\.3%<\/b> apart<\/span>/);
  assert.match(old, /aria-label="Forecast forecast holds 53\.3% of the combined score"/);
  assert.match(old, /<span class="score-count">3 plugins competed<\/span>/);
  assert.doesNotMatch(old, /popularity-comparison|popularity-details|score-note/);
});

test("withAvailability projection displays a dated fallback banner without relabeling weekly slot 01", () => {
  const rankings = snapshot();
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-10-29T05:00:00Z",
    plugins: [
      { id: "forecast", repo: candidate("forecast").repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: candidate("forecast").installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } },
      { id: "rain", repo: candidate("rain").repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: candidate("rain").installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } }
    ]
  };
  const current = withAvailability(rankings, availabilityFor(rankings, catalog, { now: new Date("2026-10-29T06:00:00Z"), minimumCatalogSize: 0 }));
  assert.equal(current.types[0].winner.id, "forecast");
  assert.equal(current.types[0].projection.fallback.availableId, "rain");
  assert.equal(current.types[0].projection.fallback.availableRank, 2);
  const html = renderFixtureType(current.types[0], current);
  assert.match(html, /data-availability-fallback/);
  assert.match(html, /This week's first choice is currently unavailable\.<\/strong> The highest-ranked currently available option is <a href="#option-rain">Forecast rain<\/a>, ranked second this week\./);
  assert.match(html, /data-option-rank="1" data-option-id="forecast"/);
  assert.match(html, /data-option-rank="2" data-option-id="rain"/);
});

test("methodology 2.0.0 renders 3 full cards, At a Glance table, manual setup, non-material note, and unique #option anchors", () => {
  const first = { ...candidate("alpha"), freshnessDays: 2, omarchyCompat: { status: "ready" } };
  const second = {
    ...candidate("beta"),
    score: 0.72,
    freshnessDays: 5,
    omarchyCompat: { status: "ready" },
    taskFit: { ...candidate("beta").taskFit, role: "substantial-secondary", evidenceStatus: "revalidated-non-material" }
  };
  const gammaUrl = `https://github.com/example/gamma/blob/${revision}/README.md`;
  const third = {
    ...candidate("gamma"),
    score: 0.65,
    freshnessDays: 1,
    installCommand: null,
    installation: { mode: "manual", instructionsUrl: gammaUrl },
    omarchyCompat: { status: "ready" },
    taskFit: {
      ...candidate("gamma").taskFit,
      installationMode: "manual",
      installationSource: { url: gammaUrl, revision, path: "README.md", sha256: "f".repeat(64), evidence: "README.md lines 1-1:\nClone to plugins." }
    }
  };
  const fourth = { ...candidate("delta"), score: 0.55, omarchyCompat: { status: "ready" } };
  const v2 = {
    methodologyVersion: "2.0.0",
    week: "2026-W51",
    generatedAt: "2026-12-16T06:00:00Z",
    types: [{
      id: "weather", name: "Weather", description: "Current conditions and forecasts",
      eligibleCount: 4, pendingCount: 2,
      winner: first, runnerUp: second, alternatives: [third, fourth]
    }]
  };
  const catalog = {
    stateSchemaVersion: 2,
    generatedAt: "2026-12-16T06:00:00Z",
    plugins: [
      { id: "alpha", repo: first.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: first.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } },
      { id: "beta", repo: second.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: second.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } },
      { id: "gamma", repo: third.repository, upstreamObservedCommit: revision, repositoryLayout: "root-plugin", installAvailable: false, installCommand: "", manifestPath: "manifest.json", upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } },
      { id: "delta", repo: fourth.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: fourth.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } }
    ]
  };
  const current = withAvailability(v2, availabilityFor(v2, catalog, { now: new Date("2026-12-16T07:00:00Z"), minimumCatalogSize: 0 }));
  const html = renderFixtureType(current.types[0], current);
  assert.match(html, /class="podium three-options"/);
  assert.match(html, /03 Third reviewed option/);
  assert.match(html, /class="glance-table"/);
  assert.match(html, /Substantial secondary/);
  assert.match(html, /Omarchy ready/);
  assert.match(html, /Manual setup required/);
  assert.match(html, /Non-material repository update auto-revalidated/);
  assert.match(html, /More choices for this task/);
  assert.match(html, /Top 3 of 4 qualified options/);
  assert.match(html, /base quality, hearts, GitHub stars, then plugin ID/);
  // Strictly ONE #option-<id> anchor per weekly placement across summary/cards/alternatives.
  for (const id of ["alpha", "beta", "gamma", "delta"]) {
    assert.equal([...html.matchAll(new RegExp(`id="option-${id}"`, "g"))].length, 1, `single anchor for ${id}`);
  }

  // Finding #16: absent metrics (null) render explicitly as unavailable rather than 0, while observed 0 stays 0.
  const nullSignals = structuredClone(current);
  nullSignals.types[0].winner.metrics = { hearts: null, copies: null, stars: null, views: null };
  nullSignals.types[0].runnerUp.metrics = { hearts: 0, copies: 0, stars: 0, views: 0 };
  const nullHtml = renderFixtureType(nullSignals.types[0], nullSignals);
  assert.match(nullHtml, /Hearts unavailable · Copies unavailable/);
  assert.match(nullHtml, /0 hearts · 0 copies/);

  // Finding #14: featuredTypes excludes a category when displayed runnerUp is unavailable even if slot 3 is available.
  const brokenRunnerUp = structuredClone(current);
  brokenRunnerUp.types[0].runnerUp.availability = { status: "unavailable", reason: "omarchy-incompatible", checkedAt: "2026-12-16T07:00:00Z", compatibility: { status: "needs-fixes" } };
  const homeHtml = renderFixtureHome(brokenRunnerUp);
  assert.doesNotMatch(homeHtml, /class="showdown"/);
});

test("card copy follows the reviewed plugin and falls back when its requirements change", () => {
  const rankings = snapshot();
  const type = rankings.types[0];
  type.id = "notes";
  type.runnerUp = candidate("io.github.weedwhitesandwine.omascratch");
  const fit = type.runnerUp.taskFit;
  fit.reason = "Captures notes in an autosaving scratchpad and restores the saved text when reopened.";
  fit.constraints = [];
  fit.pluginRequirements = ["Uses standard Python and shell tools. Applying or clearing a shortcut writes a managed block in Hyprland bindings.lua."];
  const html = renderFixtureType(type, rankings);
  const title = '<h3 class="purpose">One autosaving scratchpad</h3>';
  assert.ok(html.includes(title));
  assert.ok(html.indexOf(title) > html.indexOf('id="option-io.github.weedwhitesandwine.omascratch"'));
  fit.pluginRequirements = ["Needs new <tools>."];
  const changed = renderFixtureType(type, rankings);
  assert.ok(!changed.includes(title));
  assert.ok(changed.includes(`<h3 class="purpose">${fit.reason}</h3><p>Needs new &lt;tools&gt;.</p>`));
});

test("updated repositories explain the withheld setup before and after expanding a card", () => {
  const rankings = snapshot();
  const type = rankings.types[0];
  type.winner.availability = { status: "unknown", reason: "revision-changed" };
  type.winner.author = "Reviewer <person@example.org>";
  const html = renderFixtureType(type, rankings);
  const card = html.split('id="option-forecast"')[1].split("</article>")[0];
  assert.match(card.split('<details class="inspect"')[0], /The repository has changed since review/);
  assert.match(card, /Setup is withheld because the repository revision changed after review/);
  assert.doesNotMatch(card, /Current Omarchy compatibility has not been confirmed|data-install-copy/);
  assert.match(card, /<small>Reviewer<\/small>/);
  assert.doesNotMatch(html + renderFixtureHome(rankings), /person@example.org/);
});

test("omit empty image rows and combine shared scoring advantages", () => {
  const rankings = { ...snapshot(), methodologyVersion: "2.0.0" };
  const type = rankings.types[0];
  const third = type.alternatives[0];
  type.winner.contributions = { hearts: 0.3 };
  type.runnerUp.contributions = { hearts: 0.2 };
  third.contributions = { hearts: 0.15 };
  third.score = 0.6;
  type.alternatives.push(candidate("wind"), candidate("clouds"));
  type.eligibleCount = 5;
  type.winner.localImage = "assets/plugins/forecast.webp";
  const html = renderFixtureType(type, rankings);
  assert.equal(html.match(/class="noPreview"/g).length, 2);
  assert.doesNotMatch(html.split("More choices for this task")[1], /class="noPreview"/);
  assert.match(html, /Marketplace hearts gave Forecast forecast 10.0 more points than Forecast rain and 15.0 more points than Forecast snow/);
});

test("setup skips grace, invalid manual instructions and missing observations without moving weekly picks", () => {
  const rankings = snapshot();
  rankings.methodologyVersion = "2.0.0";
  const type = rankings.types[0];
  type.winner.taskFit.evidenceStatus = "recheck-pending";
  type.runnerUp.installation = { mode: "manual", instructionsUrl: "https://github.com/example/rain" };
  const ready = { status: "available", checkedAt: "2026-10-29T06:00:00Z", observedCommit: revision,
    installationMode: "command", compatibility: { status: "ready" } };
  const observations = { ...observation(rankings, { forecast: ready, rain: { ...ready, installationMode: "manual" }, snow: ready }), schemaVersion: 2 };
  const current = withAvailability(rankings, observations);
  const projected = current.types[0];
  assert.equal(projected.projection.setupCount, 1);
  assert.equal(projected.projection.availableCount, 3);
  assert.equal(projected.projection.fallback.availableRank, 3);
  const html = renderFixtureType(projected, current);
  assert.match(html, /paused for review.*href="#option-snow"/);
  assert.match(html, /data-option-rank="1" data-option-id="forecast"/);
  const home = renderFixtureHome(current);
  assert.match(home, /<span class="match">Forecast snow · Example/);
  assert.doesNotMatch(home, /class="showcase"/);
  delete observations.plugins.snow;
  const partial = withAvailability(rankings, observations);
  assert.equal(partial.types[0].projection.setupCount, 0);
  assert.equal(partial.types[0].projection.fallback, null);
  assert.doesNotMatch(renderFixtureHome(partial), /data-suggested|data-scope=|class="showcase"/);
  type.runnerUp.taskFit.installationSource = { url: type.runnerUp.installation.instructionsUrl, sha256: "b".repeat(64) };
  const restored = withAvailability(rankings, observations);
  assert.equal(restored.types[0].projection.fallback.availableRank, 2);
  assert.match(renderFixtureHome(restored), /With setup \(1\)/);
  assert.match(renderFixtureType(restored.types[0], restored), /Read setup instructions for Forecast rain/);
});

test("stock guides explain limits only on current task pages and never supply a community setup", () => {
  const rankings = snapshot();
  const solo = { ...rankings.types[0], id: "calendar", name: "Calendar", runnerUp: null, alternatives: [], eligibleCount: 1, builtIns: [] };
  assert.doesNotMatch(renderFixtureType(solo, rankings), /Left-click the clock/);
  rankings.methodologyVersion = "2.0.0";
  rankings.types = [solo];
  const missing = withAvailability(rankings, null);
  const home = renderFixtureHome(missing);
  assert.match(home, /No community setup is currently confirmed/);
  assert.match(home, /data-type-id="calendar"/);
  assert.doesNotMatch(home, /data-scope=|data-suggested|starter-card/);
  const page = renderFixtureType(missing.types[0], missing);
  assert.match(page, /Left-click the clock.*browse your events/);
  assert.match(page, /88171d0507e8d63e6f3069ac84e434e41f6bf23d\/shell\/plugins\/panels\/clock\/BarWidget.qml#L8-L17/);
  assert.doesNotMatch(page, /class="score"|data-install-copy/);
  for (const [id, text] of [["audio", /speaker and microphone/], ["idle-sleep", /does not set up automatic suspend/],
    ["firewall", /inspect, add and remove/], ["app-network-blocking", /block and unblock an individual app/]]) {
    const empty = { ...solo, id, eligibleCount: 0, winner: null };
    const html = renderFixtureType(empty, rankings);
    assert.match(html, text);
    assert.match(html, /No community pick this week/);
    assert.doesNotMatch(html, /data-install-copy|class="pick-card"/);
  }
});
