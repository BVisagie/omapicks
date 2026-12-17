import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import {
  PALETTE,
  escapeHtml,
  featuredDayIndex,
  featuredTypes,
  hiddenGems,
  render,
  renderFixtureCategoryBridge,
  renderFixtureChangelog,
  renderFixtureFeed,
  renderFixtureHome,
  renderFixtureMethodology,
  renderFixtureType,
  suggestedTypes,
  weekLabel,
  winningReason,
  withAvailability
} from "../build/render.mjs";
import { changesBetween, runnerUpChangesBetween } from "../build/rank.mjs";
import { publicationReference } from "../build/publication-history.mjs";
import { methodologyFor, snapshotMethodology } from "../build/methodology.mjs";
import { CATEGORY_MIGRATIONS, migrationsForSnapshot } from "../build/category-migrations.mjs";

function fixtureCandidate(values = {}) {
  return {
    id: "safe.plugin",
    name: "Safe Plugin",
    description: "A useful plugin",
    author: "Author",
    repository: "https://github.com/example/safe",
    detailUrl: "https://plugins.omarchy.org/plugin.html?id=safe.plugin",
    installCommand: "omarchy plugin add https://github.com/example/safe.git",
    verificationStatus: "verified",
    localImage: null,
    metrics: { copies: 10, hearts: 4, stars: 3, views: 30 },
    normalized: { copies: 0.8, hearts: 0.7, stars: 0.6, views: 0.5, freshness: 0.9, verified: 1 },
    score: 0.77,
    ...values
  };
}

function fixtureRankings(candidate = fixtureCandidate()) {
  return {
    schemaVersion: 1,
    methodologyVersion: "1.0.0",
    week: "2026-W36",
    generatedAt: "2026-09-01T09:00:00Z",
    types: [
      {
        id: "weather",
        name: "Weather",
        description: "Forecasts",
        eligibleCount: 1,
        winner: candidate,
        runnerUp: null
      }
    ]
  };
}

test("HTML escaping covers text and attribute delimiters", () => {
  assert.equal(escapeHtml(`<script a="'">&</script>`), "&lt;script a=&quot;&#39;&quot;&gt;&amp;&lt;/script&gt;");
});

test("featured types favor category depth while keeping winners unique", () => {
  const featured = featuredTypes({
    types: [
      { id: "mail", name: "Mail", eligibleCount: 30, winner: { id: "a", score: 0.2, name: "A" } },
      { id: "vpn", name: "VPN", winner: null },
      { id: "weather", name: "Weather", eligibleCount: 2, winner: { id: "b", score: 0.99, name: "B" } },
      { id: "clock", name: "Clock", eligibleCount: 10, winner: { id: "c", score: 0.4, name: "C" } },
      { id: "focus", name: "Focus", eligibleCount: 40, winner: { id: "b", score: 0.9, name: "B" } }
    ]
  }, 3);
  assert.deepEqual(featured.map((type) => type.id), ["focus", "mail", "clock"]);
});

test("featured day index rotates by UTC date without depending on local timezone", () => {
  assert.equal(featuredDayIndex(0), 0);
  assert.equal(featuredDayIndex(5, new Date("1970-01-01T00:00:00Z")), 0);
  assert.equal(featuredDayIndex(5, new Date("1970-01-02T00:00:00Z")), 1);
  assert.equal(featuredDayIndex(5, new Date("1970-01-06T00:00:00Z")), 0);
  assert.equal(featuredDayIndex(5, new Date("1970-01-08T12:00:00Z")), 2);
  const pacificEvening = new Date("2026-09-03T23:00:00-07:00");
  const utcNextDay = new Date("2026-09-04T06:00:00Z");
  const pacificSameCalendarDay = new Date("2026-09-03T12:00:00-07:00");
  assert.equal(featuredDayIndex(5, pacificEvening), featuredDayIndex(5, utcNextDay));
  assert.notEqual(featuredDayIndex(5, pacificSameCalendarDay), featuredDayIndex(5, pacificEvening));
  const today = featuredDayIndex(5);
  assert.ok(today >= 0 && today < 5);
});

test("readable week labels retain the machine-readable snapshot date", () => {
  assert.equal(
    weekLabel("2026-W36", "2026-09-01T09:00:00Z"),
    '<time datetime="2026-09-01T09:00:00Z">Week of September 1, 2026 <span>(2026-W36)</span></time>'
  );
});

test("fixture rendering escapes remote data and rejects unsafe links", () => {
  const attack = `<img src=x onerror=alert(1)>`;
  const html = renderFixtureHome(
    fixtureRankings(
      fixtureCandidate({
        name: attack,
        description: attack,
        repository: "javascript:alert(1)",
        detailUrl: "http://insecure.example/plugin",
        installCommand: `install ${attack}`
      })
    )
  );
  assert.ok(!html.includes("<img src=x onerror=alert(1)>"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(!html.includes("http://insecure.example"));
  assert.ok(!html.includes("</script><script>"));
  assert.match(html, /catalog-row/);
  assert.match(html, /showdown/);
  assert.match(html, /<article class="showdown" data-slot="0">/);
  assert.match(html, /Featured today/);
  assert.doesNotMatch(html, /Featured this week/);
  assert.doesNotMatch(html, /dataset\.featuredIndex/);
  assert.equal([...html.matchAll(/<article class="showdown" data-slot="/g)].length, 1);
  assert.equal([...html.matchAll(/data-feature data-slot="/g)].length, 0);
  assert.match(html, /01 Champion/);
  assert.match(html, /02 Runner-up/);
  assert.match(html, /No runner-up this week/);
  assert.match(html, /Find a category/);
  assert.match(html, /Browse 1 category/);
  assert.match(html, /alt="&lt;img src=x onerror=alert\(1\)&gt; preview"/);
  const pick = renderFixtureType(
    fixtureRankings(fixtureCandidate({ name: attack })).types[0],
    fixtureRankings(fixtureCandidate({ name: attack }))
  );
  assert.ok(!pick.includes("<img src=x onerror=alert(1)>"));
  assert.ok(pick.includes(xShareHref(`${attack} is this week's Weather champion on OmaPicks.`, "https://omapicks.com/picks/weather/")));
});

function catalogNames(html) {
  return [...html.matchAll(/class="catalog-row"[^>]*>\s*<span class="type">([^<]*)<\/span>/g)].map((match) => match[1]);
}

function xShareHref(text, url) {
  return `https://x.com/intent/post?${new URLSearchParams({ text: `${text} ${url}` })}`;
}

test("homepage discovery chrome follows the ranking taxonomy", () => {
  const two = renderFixtureHome({
    ...fixtureRankings(),
    types: [
      {
        id: "weather",
        name: "Weather",
        description: "Forecasts",
        eligibleCount: 4,
        winner: fixtureCandidate({ id: "rain.plugin", name: "Rain" }),
        runnerUp: null
      },
      {
        id: "vpn",
        name: "VPN",
        description: "Tunnels",
        eligibleCount: 9,
        winner: fixtureCandidate({ id: "vpn.plugin", name: "Tunnel" }),
        runnerUp: null
      }
    ]
  });
  assert.match(two, /Find the best Omarchy plugin for the job/);
  assert.match(two, /\$<\/span> omapicks rank --week 2026-W36/);
  assert.match(two, /# no votes\. no sponsorships\. just a reproducible weekly snapshot from omarchy plugins/);
  assert.match(two, /rescored every Monday from Omarchy Plugins/);
  assert.match(two, /data-filter-status data-total="2"/);
  assert.match(two, /Browse 2 categories/);
  assert.match(two, /Browse all 2 categories/);
  assert.match(two, /href="\/methodology\/">How rankings work/);
  assert.match(two, /Compare champion and runner-up/);
  assert.match(two, /Best <a href="\/picks\/vpn\/">VPN<\/a> plugin this week/);
  assert.match(two, /Best <a href="\/picks\/weather\/">Weather<\/a> plugin this week/);
  assert.match(two, /Featured today/);
  assert.doesNotMatch(two, /Featured this week/);
  assert.match(two, /A different category each day\. Rankings refresh Monday\./);
  assert.match(two, /dataset\.featuredIndex/);
  assert.match(two, /html\[data-featured-index="0"\]/);
  assert.match(two, /html\[data-featured-index="1"\]/);
  assert.deepEqual(
    [...two.matchAll(/<article class="showdown" data-slot="(\d+)">[\s\S]*?Best <a href="\/picks\/([^/]+)\/">/g)].map((match) => [match[1], match[2]]),
    [["0", "vpn"], ["1", "weather"]]
  );
  assert.equal([...two.matchAll(/<article class="showdown" data-slot="/g)].length, 2);
  assert.equal([...two.matchAll(/data-feature data-slot="/g)].length, 2);
  assert.match(two, /alt="Tunnel preview"/);
  assert.equal([...two.matchAll(/data-catalog-row/g)].length, 2);
  assert.equal([...two.matchAll(/data-finder-item/g)].length, 2);
  assert.equal([...two.matchAll(/data-suggested/g)].length, 2);
  assert.equal([...two.matchAll(/data-pick-section/g)].length, 0);
  assert.deepEqual(catalogNames(two), ["VPN", "Weather"]);

  const one = renderFixtureHome(fixtureRankings());
  assert.match(one, /Browse 1 category/);
  assert.match(one, /Browse all 1 category/);
  assert.match(one, /<article class="showdown" data-slot="0">/);
  assert.doesNotMatch(one, /dataset\.featuredIndex/);
  assert.equal([...one.matchAll(/data-catalog-row/g)].length, 1);
  assert.equal([...one.matchAll(/data-finder-item/g)].length, 1);
  assert.deepEqual(catalogNames(one), ["Weather"]);

  const three = renderFixtureHome({
    ...fixtureRankings(),
    types: [
      {
        id: "weather",
        name: "Weather",
        description: "Forecasts",
        eligibleCount: 2,
        winner: fixtureCandidate({ id: "rain.plugin", name: "Rain" }),
        runnerUp: null
      },
      {
        id: "clipboard",
        name: "Clipboard",
        description: "Paste history",
        eligibleCount: 0,
        winner: null,
        runnerUp: null
      },
      {
        id: "vpn",
        name: "VPN",
        description: "Tunnels",
        eligibleCount: 9,
        winner: fixtureCandidate({ id: "vpn.plugin", name: "Tunnel" }),
        runnerUp: null
      }
    ]
  });
  assert.match(three, /Browse 3 categories/);
  assert.match(three, /Browse all 3 categories/);
  assert.equal([...three.matchAll(/data-catalog-row/g)].length, 3);
  assert.equal([...three.matchAll(/data-finder-item/g)].length, 3);
  assert.equal([...three.matchAll(/data-suggested/g)].length, 2);
  assert.match(three, /data-finder-item data-search="[^"]*Paste history[^"]*"[^>]* hidden>/);
  assert.equal([...three.matchAll(/<article class="showdown" data-slot="/g)].length, 2);
  assert.deepEqual(catalogNames(three), ["Clipboard", "VPN", "Weather"]);
});

test("homepage client script filters the finder and catalog without touching featured picks", async () => {
  const js = await readFile(new URL("../site/app.js", import.meta.url), "utf8");
  assert.match(js, /data-finder-item/);
  assert.match(js, /data-catalog-row/);
  assert.match(js, /data-suggested/);
  assert.doesNotMatch(js, /data-pick-section/);
});

test("winning reasons describe the score gap in plain language", () => {
  const winner = fixtureCandidate({
    verificationStatus: "unverified",
    contributions: { copies: 0.3, hearts: 0.1, stars: 0.05, views: 0.02, freshness: 0.1, verified: 0 }
  });
  const runnerUp = fixtureCandidate({
    id: "runner.plugin",
    verificationStatus: "unverified",
    contributions: { copies: 0.12, hearts: 0.12, stars: 0.08, views: 0.04, freshness: 0.1, verified: 0 }
  });
  assert.equal(winningReason(winner, runnerUp, null, methodologyFor("1.0.0")), "It won mainly because more people copied the install command.");
  assert.equal(winningReason(winner, null, null, methodologyFor("1.0.0")), "It was the only eligible plugin in this category this week.");
  const close = fixtureCandidate({
    contributions: { copies: 0.2, hearts: 0.2, stars: 0.1, views: 0.05, freshness: 0.1, verified: 0.05 }
  });
  const closeRunner = fixtureCandidate({
    id: "runner.plugin",
    verificationStatus: "unverified",
    contributions: { copies: 0.2, hearts: 0.2, stars: 0.1, views: 0.05, freshness: 0.1, verified: 0 }
  });
  assert.equal(
    winningReason(close, closeRunner, null, methodologyFor("1.0.0")),
    "The two were close on public activity; a verified listing tipped this week's score."
  );
  assert.equal(
    winningReason(close, closeRunner, null, methodologyFor("1.1.0")),
    "The two were close on public activity; stronger verification evidence tipped this week's score."
  );
});

test("type rendering explains the ranking in plain language", () => {
  const winner = fixtureCandidate({
    id: "winner",
    name: "Winner",
    score: 0.75,
    metrics: { copies: 0, hearts: 8, stars: 0, views: 20 },
    normalized: { copies: 0.9, hearts: 0.8, stars: 0.7, views: 0.6, freshness: 0, verified: 1 },
    contributions: { copies: 0.3, hearts: 0.1, stars: 0.05, views: 0.02, freshness: 0.1, verified: 0.05 }
  });
  const runnerUp = fixtureCandidate({
    id: "runner",
    name: "Runner",
    score: 0.6,
    metrics: { copies: 12, hearts: 4, stars: 6, views: 0 },
    normalized: { copies: 0.2, hearts: 0.3, stars: 0.4, views: 0.5, freshness: 0.5, verified: 0 },
    contributions: { copies: 0.12, hearts: 0.12, stars: 0.1, views: 0.04, freshness: 0.1, verified: 0 }
  });
  const rankings = fixtureRankings(winner);
  rankings.types[0].eligibleCount = 2;
  rankings.types[0].runnerUp = runnerUp;
  const html = renderFixtureType(rankings.types[0], rankings);

  assert.match(html, /2 plugins competed this week/);
  assert.match(html, /This page shows the champion and runner-up/);
  assert.match(html, /It won mainly because more people copied the install command/);
  assert.match(html, /25\.0% apart/);
  assert.match(html, /These bars are raw public counts/);
  assert.match(html, /Install-command copies count most/);
  assert.match(html, /style="width:0%"><\/span><\/span>\s*<span>—<\/span>/);
  assert.doesNotMatch(html, /Score 0\.750 of 1\.00 within Weather/);
  assert.match(html, /How we pick/);
  assert.match(html, /A ranking is not an endorsement or a safety review/);
  assert.match(html, /href="\/methodology\/#safety"/);
  assert.match(html, /For plugin authors/);
  assert.match(html, /Copy this markdown into your README/);
  assert.match(html, /src="\/badges\/2026-W36\/weather\/winner\.svg"/);
  assert.doesNotMatch(html, /Winner badge/);
  assert.doesNotMatch(html, /href="#winner-badge"/);
  assert.doesNotMatch(html, /href="\/badges\/[^"]+"/);
  assert.match(html, /Explore more categories/);
  assert.match(
    html,
    /<a href="https:\/\/plugins\.omarchy\.org\/plugin\.html\?id=safe\.plugin" target="_blank" rel="noopener noreferrer">Winner<\/a>/
  );
  assert.match(
    html,
    /<a href="https:\/\/plugins\.omarchy\.org\/plugin\.html\?id=safe\.plugin" target="_blank" rel="noopener noreferrer">Original listing<\/a>/
  );
  assert.match(
    html,
    /<a href="https:\/\/github\.com\/example\/safe" target="_blank" rel="noopener noreferrer">github\.com\/example\/safe<\/a>/
  );
});

test("home and champion pick pages expose X intent links without third-party scripts", () => {
  const rankings = fixtureRankings();
  const home = renderFixtureHome(rankings);
  const pick = renderFixtureType(rankings.types[0], rankings);
  const vacantRankings = fixtureRankings();
  vacantRankings.types[0] = { ...vacantRankings.types[0], winner: null, runnerUp: null, eligibleCount: 0 };
  const vacant = renderFixtureType(vacantRankings.types[0], vacantRankings);

  assert.ok(
    home.includes(
      xShareHref(
        "This week's Omarchy plugin rankings, independently scored from Omarchy Plugins.",
        "https://omapicks.com/"
      )
    )
  );
  assert.match(home, /Share this week on X/);
  assert.ok(
    pick.includes(
      xShareHref("Safe Plugin is this week's Weather champion on OmaPicks.", "https://omapicks.com/picks/weather/")
    )
  );
  assert.match(pick, /Share this ranking on X/);
  assert.doesNotMatch(vacant, /Share this ranking on X/);
  assert.doesNotMatch(vacant, /x\.com\/intent\/post/);
  for (const html of [home, pick, vacant]) {
    assert.doesNotMatch(html, /platform\.twitter\.com/);
    assert.doesNotMatch(html, /widgets\.js/);
    assert.doesNotMatch(html, /beacon\.min\.js/);
  }
});

test("rejected plugin URLs stay as inert in-page hashes", () => {
  const rankings = fixtureRankings(
    fixtureCandidate({
      repository: "javascript:alert(1)",
      detailUrl: "http://insecure.example/plugin"
    })
  );
  const html = renderFixtureType(rankings.types[0], rankings);
  assert.match(html, /<a href="#">Original listing<\/a>/);
  assert.match(html, /<a href="#">Repository<\/a>/);
  assert.doesNotMatch(html, /href="#" target="_blank"/);
});

test("production render emits the offline site, SEO files, RSS, and immutable badges", async () => {
  const rankings = JSON.parse(await readFile(new URL("../data/rankings.json", import.meta.url), "utf8"));
  const method = snapshotMethodology(rankings);
  const modern = method.eligibility.repositoryEvidence === true;
  const isV2 = method.scoring?.model === "v2";
  if (process.env.OMAPICKS_DIST_BUILT === "1") {
    assert.ok((await stat(new URL("../dist/index.html", import.meta.url))).isFile(), "OMAPICKS_DIST_BUILT=1 requires a built dist/index.html");
    const builtRankings = await readFile(new URL("../dist/rankings.json", import.meta.url), "utf8");
    assert.equal(builtRankings, JSON.stringify(rankings, null, 2) + "\n", "dist/rankings.json must match data/rankings.json");
  } else {
    const result = await render();
    assert.equal(result.typeCount, rankings.types.length);
  }
  const pickType = rankings.types.find((type) => type.id === "weather" && type.winner) ?? rankings.types.find((type) => type.winner) ?? rankings.types[0];
  const [home, methodology, changelog, feedPage, privacy, pick, sitemap, feed, headers, routes, manifestSource, badge] = await Promise.all([
    readFile(new URL("../dist/index.html", import.meta.url), "utf8"),
    readFile(new URL("../dist/methodology/index.html", import.meta.url), "utf8"),
    readFile(new URL("../dist/changelog/index.html", import.meta.url), "utf8"),
    readFile(new URL("../dist/feed/index.html", import.meta.url), "utf8"),
    readFile(new URL("../dist/privacy/index.html", import.meta.url), "utf8"),
    readFile(new URL(`../dist/picks/${pickType.id}/index.html`, import.meta.url), "utf8"),
    readFile(new URL("../dist/sitemap.xml", import.meta.url), "utf8"),
    readFile(new URL("../dist/feed.xml", import.meta.url), "utf8"),
    readFile(new URL("../dist/_headers", import.meta.url), "utf8"),
    readFile(new URL("../dist/_routes.json", import.meta.url), "utf8"),
    readFile(new URL("../dist/site.webmanifest", import.meta.url), "utf8"),
    pickType.winner ? readFile(new URL(`../dist/badges/${rankings.week}/${pickType.id}/${encodeURIComponent(pickType.winner.id)}.svg`, import.meta.url), "utf8") : Promise.resolve("")
  ]);
  const manifestColours = JSON.parse(manifestSource);
  for (const change of migrationsForSnapshot(rankings).flatMap((migration) => migration.changes).filter((change) => change.retired)) {
    const bridge = await readFile(new URL(`../dist/picks/${change.from.id}/index.html`, import.meta.url), "utf8");
    assert.ok(sitemap.includes(`/picks/${change.from.id}/`));
    assert.match(bridge, /now has separate tasks/);
    for (const successor of change.to) {
      assert.ok(bridge.includes(`href="/picks/${successor.id}/"`));
      assert.ok((await stat(new URL(`../dist/picks/${successor.id}/index.html`, import.meta.url))).isFile());
    }
  }
  assert.equal(manifestColours.background_color, PALETTE.bg);
  assert.equal(manifestColours.theme_color, PALETTE.bg);
  const typeCount = rankings.types.length;
  let availability = null;
  try { availability = JSON.parse(await readFile(new URL("../data/availability.json", import.meta.url), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const currentRankings = withAvailability(rankings, availability);
  const featured = featuredTypes(currentRankings, 5);
  const suggested = suggestedTypes(currentRankings, featured, 5);
  assert.match(home, /rel="icon" href="\/assets\/icon\.svg" type="image\/svg\+xml" sizes="any"/);
  assert.match(home, /rel="icon" href="\/assets\/icon-192\.png" type="image\/png" sizes="192x192"/);
  assert.match(home, /rel="icon" href="\/favicon\.ico" sizes="48x48"/);
  assert.match(home, /rel="apple-touch-icon" href="\/apple-touch-icon\.png" sizes="180x180"/);
  assert.match(feedPage, /rel="icon" href="\/assets\/icon-192\.png" type="image\/png" sizes="192x192"/);
  assert.match(feedPage, /rel="icon" href="\/favicon\.ico" sizes="48x48"/);
  assert.match(feedPage, /rel="apple-touch-icon" href="\/apple-touch-icon\.png" sizes="180x180"/);
  assert.match(home, modern ? /Find an Omarchy plugin that fits your task/ : /Find the best Omarchy plugin for the job/);
  assert.match(home, /Find a category/);
  assert.match(home, new RegExp(`Browse ${typeCount} categories`));
  assert.match(home, new RegExp(`Browse all ${typeCount} categories`));
  if (featured.length) assert.match(home, modern ? /Compare reviewed options/ : /Compare champion and runner-up/);
  assert.match(home, /data-pick-filter/);
  assert.match(home, /catalog-row/);
  if (featured.length) assert.match(home, /showdown/);
  if (featured.length) assert.match(home, /Featured today/);
  assert.doesNotMatch(home, /Featured this week/);
  if (featured.length) assert.match(home, /A different category each day\. Rankings refresh Monday\./);
  if (featured.length) assert.match(home, modern ? /01 Leading reviewed option/ : /01 Champion/);
  if (featured.some((type) => type.runnerUp) || (!modern && featured.length)) assert.match(home, modern ? /02 Another reviewed option/ : /02 Runner-up/);
  if (featured.length > 1 && featured.some((type) => type.runnerUp)) assert.match(home, modern ? /alternative / : /runner-up /);
  assert.match(home, /Week of [A-Z][a-z]+ \d{1,2}, \d{4}/);
  assert.match(home, snapshotMethodology(rankings).eligibility.reviewedTaskEvidence ? /Reviewed category entries/ : /Category entries/);
  assert.equal([...home.matchAll(/data-catalog-row/g)].length, typeCount);
  assert.equal([...home.matchAll(/data-finder-item/g)].length, typeCount);
  assert.equal([...home.matchAll(/data-suggested/g)].length, suggested.length);
  assert.equal([...home.matchAll(/<article class="showdown" data-slot="/g)].length, featured.length);
  assert.equal([...home.matchAll(/data-feature data-slot="/g)].length, featured.length > 1 ? featured.length : 0);
  if (featured.length > 1) assert.match(home, /dataset\.featuredIndex/);
  if (featured.length > 1) assert.match(home, /html\[data-featured-index="0"\]/);
  assert.doesNotMatch(methodology, /dataset\.featuredIndex/);
  assert.doesNotMatch(methodology, /html\[data-featured-index/);
  assert.doesNotMatch(changelog, /dataset\.featuredIndex/);
  assert.doesNotMatch(privacy, /dataset\.featuredIndex/);
  assert.doesNotMatch(pick, /dataset\.featuredIndex/);
  assert.doesNotMatch(pick, /<article class="showdown"/);
  if (featured.length) assert.ok(home.includes(`<article class="showdown" data-slot="0">`));
  if (featured.length) assert.ok(home.includes(modern ? `Reviewed options for <a href="/picks/${featured[0].id}/">${escapeHtml(featured[0].name)}</a>` : `Best <a href="/picks/${featured[0].id}/">${escapeHtml(featured[0].name)}</a> plugin this week`));
  const expectedNames = rankings.types
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .map((type) => escapeHtml(type.name));
  assert.deepEqual(catalogNames(home).slice().sort(), expectedNames.slice().sort());
  const finderNames = [...home.matchAll(/data-finder-item[^>]*>\s*<a[^>]*>\s*<span>([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(finderNames, expectedNames);
  assert.equal([...home.matchAll(/data-domain-section="/g)].length, 9);
  if (featured.length) assert.ok(home.includes(`alt="${escapeHtml(featured[0].winner.name)} preview"`));
  assert.match(home, /og:image" content="https:\/\/omapicks\.com\/og\/terminal\.jpg"/);
  assert.ok(pick.includes(`og:image" content="https://omapicks.com/og/${rankings.week}/${pickType.id}.png"`));
  await stat(new URL(`../dist/og/${rankings.week}/${pickType.id}.png`, import.meta.url));
  assert.match(home, /Plugin metadata, engagement signals, and previews come from/);
  assert.match(home, /target="_blank" rel="noopener noreferrer">Open-source code<\/a>/);
  assert.match(feedPage, /target="_blank" rel="noopener noreferrer">Open-source code<\/a>/);
  assert.match(home, /href="https:\/\/github\.com\/sponsors\/BVisagie" target="_blank" rel="noopener noreferrer">Sponsor on GitHub<\/a>/);
  assert.match(feedPage, /href="https:\/\/github\.com\/sponsors\/BVisagie" target="_blank" rel="noopener noreferrer">Sponsor on GitHub<\/a>/);
  assert.match(home, /href="\/privacy\/"/);
  assert.match(methodology, /class="page-section prose"/);
  assert.match(methodology, /aria-current="page">Method/);
  assert.match(methodology, /In plain terms/);
  assert.match(methodology, isV2 ? /Marketplace hearts and recent maintenance count most/ : /Copying the install command counts most/);
  assert.match(methodology, /weight-track/);
  assert.match(methodology, /id="data-sources"/);
  assert.match(methodology, /id="safety"/);
  assert.match(methodology, modern ? /not an installation test or warranty/ : /not an endorsement/);
  assert.match(methodology, /https:\/\/plugins\.omarchy\.org\/catalog\.json/);
  assert.match(methodology, /https:\/\/api\.omarchyplugins\.com\/v1\/stats/);
  assert.match(changelog, /class="page-section"/);
  assert.match(changelog, /aria-current="page">Changes/);
  assert.match(changelog, /first-champions/);
  assert.match(changelog, /href="\/feed\/">Subscribe via RSS/);
  assert.doesNotMatch(home, /aria-current="page"/);
  assert.match(privacy, /How OmaPicks treats visitors/);
  assert.match(privacy, /does not receive an analytics script/);
  assert.match(privacy, /does not load an X script/);
  assert.match(privacy, /one-way identifier that is salted for that day/);
  assert.match(privacy, /href="https:\/\/github\.com\/BVisagie\/omapicks\/issues\/new" target="_blank" rel="noopener noreferrer"/);
  assert.match(privacy, /Do not post sensitive personal information/);
  assert.doesNotMatch(privacy, /beacon\.min\.js/);
  assert.doesNotMatch(privacy, /cookie (popup|banner|consent)/i);
  assert.ok(
    home.includes(
      xShareHref(
        "This week's Omarchy plugin rankings, independently scored from Omarchy Plugins.",
        "https://omapicks.com/"
      )
    )
  );
  assert.match(home, /Share this week on X/);
  if (pickType.winner) assert.ok(
    pick.includes(
      xShareHref(
        modern ? `Compare ${pickType.winner.name} and other reviewed ${pickType.name} options on OmaPicks.` : `${pickType.winner.name} is this week's ${pickType.name} champion on OmaPicks.`,
        `https://omapicks.com/picks/${pickType.id}/`
      )
    )
  );
  if (pickType.winner) assert.match(pick, /Share this ranking on X/);
  assert.doesNotMatch(methodology, /x\.com\/intent\/post/);
  assert.doesNotMatch(privacy, /x\.com\/intent\/post/);
  assert.doesNotMatch(changelog, /x\.com\/intent\/post/);
  assert.doesNotMatch(home, /platform\.twitter\.com/);
  assert.doesNotMatch(pick, /platform\.twitter\.com/);
  assert.doesNotMatch(home, /widgets\.js/);
  if (pickType.winner) assert.match(pick, isV2 ? /Quality and adoption score among reviewed/ : modern ? /Popularity among reviewed/ : /How they compare/);
  if (pickType.winner) assert.match(pick, /These bars are raw public counts/);
  // The live Weather race may be a clear win, a close race, or a champion held by the
  // stability rule; each sentence has its own fixture test above.
  if (modern) assert.doesNotMatch(pick, /class="why-won"/);
  else if (pickType.winner) assert.ok(pick.includes(`<p class="why-won">${escapeHtml(winningReason(pickType.winner, pickType.runnerUp, pickType.topScorer, snapshotMethodology(rankings)))}</p>`));
  assert.match(pick, /How we pick/);
  if (pickType.winner) assert.match(pick, modern ? /01 Leading reviewed option/ : /01 Champion/);
  if (pickType.winner) assert.match(pick, /target="_blank" rel="noopener noreferrer">Original listing<\/a>/);
  if (pickType.winner) assert.ok(pick.includes(`target="_blank" rel="noopener noreferrer">${escapeHtml(new URL(pickType.winner.repository).href.slice(8))}</a>`));
  if (pickType.winner) assert.match(pick, /For plugin authors/);
  if (pickType.winner) assert.match(pick, /Copy this markdown into your README/);
  assert.doesNotMatch(pick, /Winner badge/);
  assert.doesNotMatch(pick, /href="#winner-badge"/);
  assert.doesNotMatch(pick, /<a href="\/badges\//);
  assert.match(pick, /og:image:type" content="image\/png"/);
  if (pickType.winner) assert.match(pick, /A ranking is not an endorsement or a safety review/);
  assert.match(sitemap, /https:\/\/omapicks\.com\/privacy\//);
  assert.doesNotMatch(feed, /<\?xml-stylesheet/);
  assert.match(feed, /<rss version="2.0">/);
  assert.match(feed, /<\/channel><\/rss>/);
  assert.match(feedPage, modern ? /Weekly selection changes/ : /Weekly champion changes/);
  assert.match(feedPage, /class="page-section"/);
  assert.match(feedPage, /class="page-lede"/);
  assert.match(feedPage, /class="page-wrap"/);
  assert.match(feedPage, /href="\/assets\/styles-[a-f0-9]{10}\.css"/);
  assert.match(feedPage, /href="\/feed\/" aria-current="page">RSS/);
  assert.match(feedPage, /href="\/feed\.xml">https:\/\/omapicks\.com\/feed\.xml<\/a>/);
  assert.match(feedPage, /data-theme-toggle/);
  assert.match(feedPage, /<article class="glass">/);
  const rssTitles = [...feed.matchAll(/<item><title>(.*?)<\/title>/g)].map((match) => match[1]);
  const pageTitles = [...feedPage.matchAll(/<article class="glass">\s*<time[^>]*>.*?<\/time>\s*<div><h2><a[^>]*>(.*?)<\/a><\/h2>/g)].map((match) => match[1]);
  assert.deepEqual(pageTitles, rssTitles);
  assert.ok(rssTitles.length > 0);
  assert.match(home, /href="\/feed\/">RSS<\/a>/);
  assert.doesNotMatch(home, /href="\/feed\.xml">Subscribe/);
  assert.match(sitemap, /https:\/\/omapicks\.com\/feed\//);
  assert.doesNotMatch(headers, /\/feed\.xsl/);
  assert.match(headers, /^\/\*\.xml\n  Content-Type: application\/xml; charset=utf-8$/m);
  assert.match(headers, /immutable/);

  // Cache busting: styles.css and app.js ship under content-hashed names so they can be
  // served immutable without ever pinning a returning visitor to stale CSS/JS.
  const stylesHref = home.match(/href="(\/assets\/styles-[a-f0-9]{10}\.css)"/)?.[1];
  const appSrc = home.match(/src="(\/assets\/app-[a-f0-9]{10}\.js)"/)?.[1];
  assert.ok(stylesHref, "home should link a fingerprinted stylesheet");
  assert.ok(appSrc, "home should load a fingerprinted script");

  // The hash must be derived from the file's bytes, otherwise it cannot bust anything.
  const digestOf = async (file) =>
    createHash("sha256")
      .update(await readFile(new URL(`../site/${file}`, import.meta.url)))
      .digest("hex")
      .slice(0, 10);
  assert.equal(stylesHref, `/assets/styles-${await digestOf("styles.css")}.css`);
  assert.equal(appSrc, `/assets/app-${await digestOf("app.js")}.js`);

  // The hashed files are the ones actually published, and the unhashed names are gone.
  await stat(new URL(`../dist${stylesHref}`, import.meta.url));
  await stat(new URL(`../dist${appSrc}`, import.meta.url));
  await assert.rejects(() => stat(new URL("../dist/assets/styles.css", import.meta.url)));
  await assert.rejects(() => stat(new URL("../dist/assets/app.js", import.meta.url)));

  assert.ok(feedPage.includes(stylesHref));
  assert.ok(feedPage.includes(appSrc));
  assert.doesNotMatch(feedPage, /\/assets\/(styles\.css|app\.js)/);

  assert.match(headers, /\/assets\/styles-\*\.css\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.match(headers, /\/assets\/app-\*\.js\n  Cache-Control: public, max-age=31536000, immutable/);
  // Cloudflare merges every matching rule's headers instead of taking the most specific one,
  // so a broad /assets/* rule would attach a second Cache-Control to the immutable files.
  assert.doesNotMatch(headers, /^\/assets\/\*$/m);
  const publishedRoutes = JSON.parse(routes);
  assert.deepEqual(publishedRoutes.include, ["/*"]);
  assert.ok(publishedRoutes.exclude.includes("/assets/*"));
  assert.ok(publishedRoutes.exclude.includes("/favicon.ico"));
  assert.ok(publishedRoutes.exclude.includes("/apple-touch-icon.png"));
  assert.match(headers, /\/favicon\.ico\n  Cache-Control: public, max-age=604800/);
  assert.match(headers, /\/apple-touch-icon\.png\n  Cache-Control: public, max-age=604800/);
  const manifest = JSON.parse(manifestSource);
  assert.deepEqual(manifest.icons, [
    { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/assets/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
  ]);
  assert.doesNotMatch(home, /beacon\.min\.js/);
  assert.doesNotMatch(home, /cookie (popup|banner|consent)/i);
  if (pickType.winner) assert.ok(badge.includes(escapeHtml(pickType.winner.name)));
  if (pickType.winner) assert.match(badge, /height="20"/);
  await stat(new URL("../dist/og/home.jpg", import.meta.url));
  await stat(new URL("../dist/og/terminal.jpg", import.meta.url));
  await assert.rejects(() => stat(new URL("../dist/feed.xsl", import.meta.url)));
  await stat(new URL("../dist/favicon.ico", import.meta.url));
  await stat(new URL("../dist/apple-touch-icon.png", import.meta.url));
  await stat(new URL("../dist/assets/icon-192.png", import.meta.url));
  await stat(new URL("../dist/assets/icon-512.png", import.meta.url));
  await stat(new URL("../dist/assets/icon-maskable-512.png", import.meta.url));
  for (const output of [home, methodology, changelog, feedPage, privacy, pick, sitemap, feed, badge]) {
    assert.ok(!output.includes("undefined"));
  }

  const pages = [home, methodology, changelog, feedPage, privacy, pick];
  for (const html of pages) {
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, "Generated page contains duplicate IDs");
    const localTargets = [...html.matchAll(/(?:href|src)="(\/[^"#?]*)"/g)].map((match) => match[1]);
    for (const href of localTargets) {
      const target = href.endsWith("/") ? `${href}index.html` : href;
      assert.ok((await stat(new URL(`../dist${target}`, import.meta.url))).isFile(), `Missing local target: ${href}`);
    }
  }
});

test("retained champions disclose the real gap and stability rule", () => {
  const rankings = fixtureRankings(fixtureCandidate({ id: "incumbent", name: "Incumbent", score: 0.9 }));
  rankings.types[0].runnerUp = fixtureCandidate({ id: "challenger", name: "Challenger", score: 0.945 });
  const pick = renderFixtureType(rankings.types[0], rankings);
  const home = renderFixtureHome(rankings);
  assert.match(pick, /5\.0% apart/);
  assert.match(pick, /Challenger scored 5\.0% more/);
  assert.match(pick, /keeps the title under the stability rule/);
  assert.match(home, /5\.0% behind on score/);
  assert.doesNotMatch(pick, /It won mainly because|0\.0% apart/);
  assert.match(pick, /<table class="comparison-table">/);
  assert.match(pick, /<th scope="col">Challenger<\/th>/);
  assert.match(pick, /<th scope="row" class="comparison-metric">Copies<\/th>/);
  rankings.types[0].runnerUp.score = 0.9;
  assert.match(renderFixtureHome(rankings), /Equal combined scores/);
  rankings.types[0].runnerUp.score = 0.945;
  rankings.types[0].topScorer = { id: "newcomer", name: "Newcomer", score: 0.99 };
  const hiddenPick = renderFixtureType(rankings.types[0], rankings);
  assert.match(hiddenPick, /Newcomer scored 10\.0% more/);
  assert.match(hiddenPick, /The top score this week was Newcomer at 0\.990/);
  assert.match(renderFixtureHome(rankings), /10\.0% behind this week's top score/);
  delete rankings.types[0].topScorer;
  rankings.types[0].runnerUp.score = 0.900001;
  assert.match(renderFixtureType(rankings.types[0], rankings), /less than 0.1% apart/);
});

test("weekly summary compares snapshots and handles unchanged and vacant picks", () => {
  const current = fixtureRankings(fixtureCandidate({ name: "New", id: "new" }));
  const previous = { ...fixtureRankings(), week: "2026-W35" };
  const changed = renderFixtureHome(current, [previous]);
  assert.match(changed, /1 category has a champion change/);
  assert.match(changed, /<b>New<\/b> <em>replaces Safe Plugin\.<\/em>/);
  assert.match(changed, /<dt>Champion changes<\/dt><dd data-count="1">1<\/dd>/);
  assert.match(changed, /New to Omarchy/);
  assert.match(changed, /See all weekly changes/);
  const unchanged = renderFixtureHome(fixtureRankings(), [previous]);
  assert.match(unchanged, /No champion changes/);
  current.types[0].winner = null;
  assert.match(renderFixtureHome(current, [previous]), /the champion spot is vacant/);
});

test("homepage uses recorded same-week events even when a previous-week comparison disagrees", () => {
  const current = { ...fixtureRankings(fixtureCandidate({ name: "Client", id: "client" })), methodologyVersion: "1.4.0" };
  current.types[0].id = "network";
  current.types[0].name = "Network Connections";
  const previous = { ...structuredClone(current), week: "2026-W35" };
  // The previous week had the same leader, but this migration replaces a same-week hotspot pick.
  const event = { typeId: "network", typeName: "Network Connections", kind: "displaced", reason: "task-definition-changed",
    previous: { id: "hotspot", name: "Hotspot" }, current: { id: "client", name: "Client" } };
  const history = [previous, { ...current, changes: [event] }];
  const html = renderFixtureHome(current, history);
  assert.match(html, /1 category has a leading-option change/);
  assert.match(html, /<b>Client<\/b> <em>is selected under the updated task definition/);
  assert.match(html, /<dt>Leading-option changes<\/dt><dd data-count="1">1<\/dd>/);
  // An explicitly empty event set must not revive an earlier week's displacement.
  previous.types[0].winner = fixtureCandidate({ id: "old", name: "Old" });
  history[1].changes = [];
  const unchanged = renderFixtureHome(current, history);
  assert.match(unchanged, /The leading reviewed options are unchanged/);
  assert.match(unchanged, /<dt>Leading-option changes<\/dt><dd data-count="0">0<\/dd>/);
});

test("weekly highlights compare final leaders with the exact archived baseline after republishes", () => {
  const snapshot = (id, generatedAt) => ({
    ...fixtureRankings(id ? fixtureCandidate({ id, name: id }) : null),
    generatedAt, methodologyVersion: "1.5.0"
  });
  const earlier = snapshot("Earlier", "2026-08-24T08:00:00Z");
  earlier.week = "2026-W35";
  const baseline = snapshot("Explorer", "2026-09-01T07:00:00Z");
  baseline.methodologyVersion = "1.4.0";
  for (const interim of ["Designs", null]) {
    const first = snapshot(interim, "2026-09-01T08:00:00Z");
    for (const final of ["Explorer", "New", null]) {
      const current = snapshot(final, "2026-09-01T09:00:00Z");
      current.publicationBaseline = publicationReference(baseline);
      const recorded = { ...current, supersededPublications: [baseline],
        changes: [...changesBetween(baseline, first), ...changesBetween(first, current)] };
      const html = renderFixtureHome(current, [earlier, recorded]);
      const count = final === "Explorer" ? 0 : 1;
      assert.ok(html.includes(`<dt>Leading-option changes</dt><dd data-count="${count}">${count}</dd>`));
      assert.match(html, /href="\/changelog\/#publication-2026-W36-20260901T070000Z"/);
      if (!count) {
        assert.match(html, /The leading reviewed options are unchanged/);
        assert.doesNotMatch(html, /<ol class="changes">/);
      } else {
        assert.match(html, /1 category has a leading-option change/);
        const list = html.match(/<ol class="changes">(.*?)<\/ol>/)[1];
        assert.match(list, /href="\/picks\/weather\/"/);
        assert.equal(list.match(/<li>/g).length, count);
        if (final) {
          assert.match(list, /<b>New<\/b> <em>replaces Explorer\./);
        } else {
          assert.match(list, /has no leading reviewed option/);
        }
      }
    }
  }

  const current = snapshot("New", "2026-09-01T09:00:00Z");
  current.publicationBaseline = publicationReference(baseline);
  baseline.types[0].taskContract = { version: 1, capabilitySets: [["old"]], outcome: "Old task" };
  current.types[0].taskContract = { version: 2, capabilitySets: [["new"]], outcome: "New task" };
  const corrected = renderFixtureHome(current, [{ ...current, supersededPublications: [baseline] }]);
  assert.match(corrected, /New<\/b> <em>is selected under the updated task definition/);

  // The timestamp is absent from history. Comparing with any other snapshot would invent a change.
  const otherPublication = { ...baseline, generatedAt: "2026-09-01T06:00:00Z" };
  const missing = renderFixtureHome(current, [earlier, { ...current, changes: [], supersededPublications: [otherPublication] }]);
  assert.match(missing, /The leading reviewed options are unchanged/);
  assert.doesNotMatch(missing, /class="publication-baseline"/);
});

test("changelog and RSS keep each transition in order, including returns to the same slot", () => {
  const runs = ["Alpha", null, "Bravo", "Alpha", "Bravo"].map((name) => {
    const rankings = fixtureRankings(name && fixtureCandidate({ id: name, name }));
    rankings.methodologyVersion = "1.5.0";
    rankings.types[0].runnerUp = name && fixtureCandidate({ id: name + "-second", name: name + " II" });
    return rankings;
  });
  const week = { ...runs.at(-1),
    changes: runs.slice(1).flatMap((run, index) => changesBetween(runs[index], run)),
    runnerUpChanges: runs.slice(1).flatMap((run, index) => runnerUpChangesBetween(runs[index], run)) };
  const log = renderFixtureChangelog([week]);
  assert.match(log, /In an earlier update that week, Weather had no leading reviewed option/);
  assert.match(log, /In an earlier update that week, <strong>Bravo II<\/strong> became the Weather second reviewed option/);
  assert.ok(log.indexOf("Weather had no leading reviewed option") < log.indexOf("Bravo</strong> became the Weather leading reviewed option"));
  assert.doesNotMatch(log, /first leading reviewed option/);
  const { rss } = renderFixtureFeed([week]);
  const titles = [...rss.matchAll(/<item><title>(.*?)<\/title>/g)].map((match) => match[1]);
  assert.equal(titles.length, 8);
  assert.equal(titles[1], "Bravo became the Weather leading reviewed option (changed again that week)");
  assert.equal(titles[3], "Bravo became the Weather leading reviewed option");
  assert.equal(titles[5], "Bravo II became the Weather second reviewed option (changed again that week)");
  const guids = [...rss.matchAll(/<guid[^>]*>(.*?)<\/guid>/g)].map((match) => match[1]);
  assert.equal(new Set(guids).size, titles.length);
  assert.equal(guids[1], "2026-W36:weather:Bravo");
  assert.equal(guids[5], "2026-W36:runner-up:weather:Bravo-second");
  assert.match(rss, /<link>https:\/\/omapicks.com\/changelog\/#week-2026-W36<\/link>/);
  assert.match(log, /id="week-2026-W36"/);
});

test("feed keeps the newest 100 changes, words vacancies plainly, and skips bad dates", () => {
  const change = (i) => ({ typeId: `type-${i}`, typeName: `Type ${i}`, current: { id: `p${i}`, name: `Plugin ${i}` }, previous: null });
  const history = [
    { week: "2026-W30", generatedAt: "2026-07-20T06:00:00Z", changes: Array.from({ length: 60 }, (_, i) => change(i)) },
    { week: "2026-W31", changes: [{ typeId: "music", typeName: "Music", current: null, previous: { id: "old", name: "Old Player" } }] },
    { week: "2026-W32", generatedAt: "2026-08-03T06:00:00Z", changes: Array.from({ length: 60 }, (_, i) => change(i + 60)) }
  ];
  const { page, rss } = renderFixtureFeed(history);
  assert.equal([...rss.matchAll(/<item>/g)].length, 100);
  assert.equal([...page.matchAll(/<article class="glass">/g)].length, 100);
  assert.match(rss, /<title>Plugin 60 became the Type 60 champion<\/title>/);
  assert.match(rss, /<description>Music had no champion at that point\.<\/description>/);
  assert.match(page, /Music had no champion at that point\./);
  assert.doesNotMatch(page, /No plugin/);
  assert.doesNotMatch(page + rss, /Invalid Date/);
  assert.equal([...rss.matchAll(/<pubDate>/g)].length, 99);
});

test("discovery metadata uses taxonomy categories and related navigation stays compact", async () => {
  const discovery = JSON.parse(await readFile(new URL("../site/discovery.json", import.meta.url)));
  const taxonomy = JSON.parse(await readFile(new URL("../data/app-types.json", import.meta.url)));
  const rankings = JSON.parse(await readFile(new URL("../data/rankings.json", import.meta.url)));
  const ids = new Set(taxonomy.types.map((type) => type.id));
  for (const id of [...Object.keys(discovery.aliases), ...discovery.relatedGroups.flat(), ...discovery.collections.flatMap((c) => c.types)]) {
    assert.ok(ids.has(id), `Unknown discovery category: ${id}`);
  }
  const music = rankings.types.find((type) => type.id === "music");
  const html = renderFixtureType(music, rankings);
  const directory = html.match(/<div class="category-grid">([\s\S]*?)<\/div>/)[1];
  assert.ok([...directory.matchAll(/<a href=/g)].length <= 6);
  assert.match(directory, /\/picks\/audio\//);
  assert.match(directory, /\/picks\/radio\//);
  assert.match(directory, /\/picks\/music-players\//);
  for (const [id, sibling] of [["brightness", "night-light"], ["network", "network-diagnostics"], ["screenshots", "screen-recording"]]) {
    const page = renderFixtureType(rankings.types.find((type) => type.id === id), rankings);
    const links = page.match(/<div class="category-grid">([\s\S]*?)<\/div>/)[1];
    assert.match(links, new RegExp(`/picks/${sibling}/`));
  }
  assert.match(html, /href="\/#catalog">Browse all categories/);
});

test("copy/view rows show capped ratios, distinguish unrated and missing data, and skip historical snapshots", () => {
  const row = (html) => html.match(/<th scope="row" class="comparison-metric">Copies per detail view \(capped\)<\/th>([\s\S]*?)<\/tr>/)?.[1] ?? null;
  const values = (html) => [...row(html).matchAll(/<\/span>\s*<span>([^<]*)<\/span>/g)].map((match) => match[1]);
  const rankings = fixtureRankings(fixtureCandidate({ metrics: { copies: 17, hearts: 4, stars: 3, views: 64, copyViewRatio: 0.2656, installRateLowerBound: 0.173 } }));
  rankings.methodologyVersion = "1.1.0";
  const type = rankings.types[0];
  type.runnerUp = fixtureCandidate({ id: "runner", name: "Runner", score: 0.5, metrics: { copies: 0, hearts: 1, stars: 1, views: 25, copyViewRatio: 0, installRateLowerBound: 0 } });
  let html = renderFixtureType(type, rankings);
  assert.deepEqual(values(html), ["26.6%", "0%"]);
  assert.match(html, /not a measured install rate/);
  assert.doesNotMatch(html, /Copy\/view lower-bound score/);
  type.runnerUp.metrics = { copies: 5, hearts: 1, stars: 1, views: 5, copyViewRatio: 1, installRateLowerBound: null };
  html = renderFixtureType(type, rankings);
  assert.deepEqual(values(html), ["26.6%", "Not rated (under 20 views)"]);
  type.runnerUp.metrics = { copies: 5, hearts: 1, stars: 1, views: 0, copyViewRatio: null, installRateLowerBound: null };
  assert.deepEqual(values(renderFixtureType(type, rankings)), ["26.6%", "No detail views"]);
  // Snapshots from before the signal existed show no invented row or explanation.
  const historical = fixtureRankings();
  historical.types[0].runnerUp = fixtureCandidate({ id: "runner", name: "Runner", score: 0.5 });
  const old = renderFixtureType(historical.types[0], historical);
  assert.equal(row(old), null);
  assert.doesNotMatch(old, /not a measured install rate/);
  assert.match(old, /<th scope="row" class="comparison-metric">Views<\/th>/);
});

test("the byline shows version and a distinct release tag when present", () => {
  const html = (values) => renderFixtureType(fixtureRankings(fixtureCandidate(values)).types[0], fixtureRankings(fixtureCandidate(values))).match(/<p class="byline">([^<]*)<\/p>/)[1];
  assert.equal(html({ license: "MIT" }), "Author · MIT");
  assert.equal(html({ license: "MIT", version: "1.2.2", releaseTag: "v1.2.2" }), "Author · v1.2.2 · MIT");
  assert.equal(html({ license: "MIT", version: "1.2.2", releaseTag: "nightly" }), "Author · v1.2.2 · release nightly · MIT");
  assert.equal(html({ license: "MIT", releaseTag: "v0.3.0" }), "Author · release v0.3.0 · MIT");
  assert.equal(html({ name: "X", author: "<b>", version: "<1>" }), "&lt;b&gt; · v&lt;1&gt; · license unknown");
});

test("methodology 1.1.0 explains graded verification, copy/view scoring and deferred shipping bonus", () => {
  const rankings = { ...fixtureRankings(), methodologyVersion: "1.1.0" };
  const page = renderFixtureMethodology(rankings);
  assert.match(page, /Methodology v1\.1\.0/);
  assert.match(page, /<span>Views<\/span>.*?<span class="pct">3%<\/span>/s);
  assert.match(page, /<span>Copy\/view lower-bound score<\/span>.*?<span class="pct">5%<\/span>/s);
  assert.match(page, /earns 60% of it/);
  assert.match(page, /exact listed commit/);
  assert.match(page, /omarchy-plugin-marketplace\/blob\/main\/VERIFICATION\.md/);
  assert.match(page, /Wilson interval/);
  assert.match(page, /rewards stronger install-command-copy evidence relative to detail views/);
  assert.doesNotMatch(page, /visitors often copy/);
  assert.match(page, /fewer than 20 views are not rated/);
  assert.match(page, /nothing measures actual installations/);
  assert.match(page, /Releases and version changes do not affect freshness/);
  assert.match(page, /could not reach its repository/);
  assert.match(page, /not bound to the commit the marketplace verified/);
  // The published 1.0.0 explanation (lede through stability rule) describes none of the new rules.
  const legacy = renderFixtureMethodology(fixtureRankings());
  const explanation = legacy.slice(legacy.indexOf('class="page-lede"'), legacy.indexOf('id="data-sources"'));
  assert.ok(explanation.length > 1000);
  assert.doesNotMatch(explanation, /Wilson|copy-per-view|earns 60%|could not reach its repository|built-ins/);
  assert.match(explanation, /A verified listing is a small bonus/);
});

test("category pages show built-ins and snapshot-relative listing age", () => {
  const rankings = fixtureRankings(fixtureCandidate({ listedAt: "2026-08-20T09:00:00Z" }));
  rankings.types[0].builtIns = [{ id: "omarchy.weather", name: "Weather", description: "Weather pill <b>", officialCommand: "omarchy bar plugin add omarchy.weather", sourceUrl: "https://github.com/omacom/omarchy/tree/main" }];
  const html = renderFixtureType(rankings.types[0], rankings);
  assert.match(html, /<h2 id="builtin-heading">Included with Omarchy<\/h2>/);
  assert.match(html, /Built into Omarchy Quattro; not ranked\./);
  assert.match(html, /<code>omarchy bar plugin add omarchy\.weather<\/code>/);
  assert.match(html, /Weather pill &lt;b&gt;/);
  assert.ok(html.indexOf("builtin-heading") < html.indexOf('class="podium"'));
  assert.match(html, /Listed 12 days before this snapshot/);
  const older = fixtureRankings(fixtureCandidate({ listedAt: "2026-06-01T00:00:00Z" }));
  const plain = renderFixtureType(older.types[0], older);
  assert.doesNotMatch(plain, /listing-age|Included with Omarchy/);
  const sameDay = fixtureRankings(fixtureCandidate({ listedAt: "2026-09-01T01:00:00Z" }));
  assert.match(renderFixtureType(sameDay.types[0], sameDay), /Listed less than a day before this snapshot/);
});

test("weekly highlights show new listings with their interval and omit the claim without a baseline", () => {
  const rankings = fixtureRankings();
  // Neither ranked slot: the fixture's picks are safe.plugin and nobody.
  rankings.newListings = [{ id: "fresh.plugin/x", name: "Fresh <Plugin>", typeIds: ["weather", "unknown-type"] }];
  rankings.newListingsInterval = { since: "2026-08-25T06:17:00Z", until: "2026-09-01T09:00:00Z", baselineWeek: "2026-W35" };
  const html = renderFixtureHome(rankings, [{ ...fixtureRankings(), week: "2026-W35" }]);
  assert.match(html, /New listings in ranked categories since the previous snapshot: <strong>1<\/strong>/);
  assert.match(html, /August 25, 2026<\/time> to <time datetime="2026-09-01T09:00:00Z">September 1, 2026/);
  assert.match(html, /<li><a href="https:\/\/plugins\.omarchy\.org\/plugin\.html\?id=fresh\.plugin%2Fx" target="_blank" rel="noopener noreferrer">Fresh &lt;Plugin&gt;<\/a> \(<a href="\/picks\/weather\/">Weather<\/a>\)<\/li>/);
  assert.doesNotMatch(html, /<a href="\/picks\/weather\/">Fresh/);
  assert.doesNotMatch(renderFixtureHome(fixtureRankings()), /New listings in ranked categories/);
});

test("the changelog words removal reasons plainly and keeps older entries unchanged", () => {
  const html = renderFixtureChangelog([{
    week: "2026-W40",
    generatedAt: "2026-09-28T06:17:00Z",
    changes: [
      { typeId: "weather", typeName: "Weather", kind: "displaced", reason: "retired", previous: { id: "old", name: "Old <One>" }, current: { id: "new", name: "New" } },
      { typeId: "music", typeName: "Music", kind: "vacated", reason: "repository-unreachable", previous: { id: "yt", name: "YouTube Music" }, current: null },
      { typeId: "clock", typeName: "Clock", kind: "displaced", previous: { id: "a", name: "A" }, current: { id: "b", name: "B" } }
    ]
  }]);
  assert.match(html, /<strong>New<\/strong> replaced Old &lt;One&gt; in Weather\. Old &lt;One&gt; was retired by the marketplace\./);
  assert.match(html, /Music had no champion\. YouTube Music could not be reached in the latest marketplace check\./);
  assert.match(html, /<strong>B<\/strong> replaced A in Clock\.<\/li>/);
});

test("the changelog lists runner-up events separately and older weeks without them stay unchanged", () => {
  const html = renderFixtureChangelog([
    { week: "2026-W40", generatedAt: "2026-09-28T06:17:00Z", changes: [], runnerUpChanges: [
      { typeId: "music", typeName: "Music", kind: "vacated", reason: "repository-unreachable", previous: { id: "yt", name: "YouTube <Music>" }, current: null },
      { typeId: "clock", typeName: "Clock", kind: "new-runner-up", previous: null, current: { id: "b", name: "B" } }
    ] },
    { week: "2026-W39", generatedAt: "2026-09-21T06:17:00Z", changes: [{ typeId: "clock", typeName: "Clock", kind: "displaced", previous: { id: "a", name: "A" }, current: { id: "c", name: "C" } }] }
  ]);
  const [w40, w39] = html.split('<section class="glass reveal"').slice(-2);
  assert.match(w40, /No champion changes\./);
  assert.match(w40, /<h3 class="timeline-subhead">Runner-up changes<\/h3>/);
  assert.match(w40, /Music had no runner-up\. YouTube &lt;Music&gt; could not be reached in the latest marketplace check\./);
  assert.match(w40, /<strong>B<\/strong> became the Clock runner-up\./);
  assert.doesNotMatch(w39, /Runner-up changes/);
  assert.match(w39, /<strong>C<\/strong> replaced A in Clock\./);
});

test("reviewed shortlists show one real card or a clear abstention without a second-place placeholder", () => {
  const rankings = { ...fixtureRankings(), methodologyVersion: "1.4.0" };
  rankings.types[0].taskContract = { outcome: "Read the current conditions and forecast for a location" };
  const one = renderFixtureType(rankings.types[0], rankings);
  assert.equal([...one.matchAll(/class="glass tilt pick-card/g)].length, 1);
  assert.match(one, /class="podium single-option"/);
  assert.match(one, /One option currently qualifies for this task/);
  assert.match(one, /<strong>Shared task:<\/strong> Read the current conditions/);
  assert.doesNotMatch(one, /pick-card empty|02 Another reviewed option|and other reviewed Weather options/);
  const home = renderFixtureHome(rankings);
  assert.equal([...home.matchAll(/class="glass tilt card showdown-entry/g)].length, 1);
  assert.match(home, /showdown-pair single-option/);
  assert.doesNotMatch(home, /showdown-entry empty/);
  rankings.types[0].winner = null;
  rankings.types[0].eligibleCount = 0;
  const empty = renderFixtureType(rankings.types[0], rankings);
  assert.match(empty, /<h2 id="shortlist-empty-heading">No reviewed option yet<\/h2>/);
  assert.doesNotMatch(empty, /class="podium|pick-card|data-copy-command|02 Another reviewed option/);
  assert.match(empty, /"numberOfItems":0/);
});

test("retired category pages explain every successor instead of choosing a redirect", () => {
  const migration = CATEGORY_MIGRATIONS[0];
  const rankings = { ...fixtureRankings(), methodologyVersion: migration.methodologyVersion, types: [] };
  for (const change of migration.changes.filter((entry) => entry.retired)) {
    rankings.types = change.to.map((type) => ({ ...type, description: `Complete the ${type.name} task`, eligibleCount: 0, winner: null, runnerUp: null }));
    const html = renderFixtureCategoryBridge(change, rankings);
    assert.match(html, /now has separate tasks/);
    assert.ok(html.includes(`<link rel="canonical" href="https://omapicks.com/picks/${change.from.id}/">`));
    for (const type of change.to) assert.ok(html.includes(`href="/picks/${type.id}/"`), type.id);
    assert.match(html, /Earlier snapshots retain their original category definitions/);
    assert.doesNotMatch(html, /http-equiv="refresh"|class="podium"/);
    assert.throws(() => renderFixtureCategoryBridge(change, { ...rankings, types: rankings.types.slice(1) }), /Missing category successor/);
  }
  assert.equal(migrationsForSnapshot({ methodologyVersion: "1.3.0" }).length, 0);
});

test("category corrections and requalification do not masquerade as competitive displacement", () => {
  const migration = CATEGORY_MIGRATIONS[0];
  const correction = { ...migration.changes.find((change) => change.from.id === "network"), migrationId: migration.id };
  const old = { methodologyVersion: "1.3.0", week: "2026-W43", generatedAt: "2026-10-19T06:00:00Z", changes: [{ typeId: "network", typeName: "Network Connections", kind: "displaced", previous: { id: "former", name: "Former" }, current: { id: "hotspot", name: "Hotspot" } }] };
  const current = { methodologyVersion: "1.4.0", week: "2026-W44", generatedAt: "2026-10-30T06:00:00Z", categoryChanges: [correction], changes: [{ typeId: "network", typeName: "Network Connections", kind: "displaced", reason: "task-definition-changed", previous: { id: "hotspot", name: "Hotspot" }, current: { id: "client", name: "Client" } }], runnerUpChanges: [{ typeId: "network", typeName: "Network Connections", kind: "vacated", reason: "task-definition-changed", previous: { id: "former", name: "Former" }, current: null }] };
  const page = renderFixtureChangelog([old, current]);
  assert.match(page, /Category corrections/);
  assert.match(page, /href="\/picks\/hotspots\/"/);
  assert.match(page, /Client<\/strong> was the Network Connections leading reviewed option under the updated task definition/);
  assert.match(page, /This is a category correction\. A plugin with the same capabilities can qualify under one definition and fall outside the other\./);
  assert.match(page, /Network Connections had no second reviewed option under the updated task definition/);
  assert.doesNotMatch(page, /Client<\/strong> replaced Hotspot/);
  assert.match(page, /Hotspot<\/strong> replaced Former in Network Connections/);
  const historicalSection = page.split('<section class="glass reveal"').at(-1);
  assert.doesNotMatch(historicalSection, /Category corrections|updated task definition/);
  const { rss } = renderFixtureFeed([old, current]);
  assert.match(rss, /Network Connections: category tasks updated/);
  assert.match(rss, /Client was selected under the updated Network Connections task definition/);
  assert.doesNotMatch(rss, /Client replaced Hotspot/);
  assert.match(rss, /Hotspot replaced Former/);
  assert.match(rss, /Network Connections second reviewed option spot became vacant/);
  assert.match(rss, /No second reviewed option was selected under the updated Network Connections task definition/);
  assert.match(rss, /2026-W44:runner-up:network:vacant/);
  const sameCandidate = renderFixtureFeed([{ ...current, runnerUpChanges: [{ ...current.changes[0] }] }]);
  assert.match(sameCandidate.rss, /Client was selected as the second reviewed option under the updated Network Connections task definition/);
  const guids = [...sameCandidate.rss.matchAll(/<guid[^>]*>(.*?)<\/guid>/g)].map((match) => match[1]);
  assert.equal(new Set(guids).size, guids.length);
  const onlyCorrection = renderFixtureFeed([{ ...current, changes: [], runnerUpChanges: [] }]);
  assert.equal([...onlyCorrection.rss.matchAll(/<item>/g)].length, 1);
});

test("methodology explains common outcomes without rewriting earlier policy copy", () => {
  const current = renderFixtureMethodology({ ...fixtureRankings(), methodologyVersion: "1.4.0" });
  assert.match(current, /same action on the same target/);
  assert.match(current, /does that capability complete the shared task/);
  assert.match(current, /one reviewed option or none/);
  assert.doesNotMatch(current, /Audio codecs belong under Audio/);
  const old = renderFixtureMethodology({ ...fixtureRankings(), methodologyVersion: "1.3.0" });
  assert.doesNotMatch(old, /same action on the same target/);
  assert.match(old, /Audio codecs belong under Audio/);
});

test("superseded same-week publications remain dated and independently visible in history and RSS", () => {
  const old = { methodologyVersion: "1.3.0", week: "2026-W44", generatedAt: "2026-10-29T19:35:18.101Z",
    changes: [{ typeId: "shortcut-guides", typeName: "Shortcut Guides", previous: { id: "which", name: "Which Key" }, current: { id: "promoter", name: "Key Promoter" }, kind: "displaced" }],
    runnerUpChanges: [{ typeId: "containers", typeName: "Containers", previous: { id: "control", name: "Control Docker" }, current: { id: "docker", name: "Docker" }, kind: "displaced" }] };
  const current = { methodologyVersion: "1.4.0", week: "2026-W44", generatedAt: "2026-10-30T12:00:00.000Z", supersededPublications: [old],
    publicationBaseline: { week: old.week, generatedAt: old.generatedAt, methodologyVersion: old.methodologyVersion },
    changes: [], runnerUpChanges: [{ typeId: "containers", typeName: "Containers", previous: { id: "docker", name: "Docker" }, current: { id: "monitor", name: "Docker Monitor" }, kind: "displaced", reason: "task-definition-changed" }] };
  const page = renderFixtureChangelog([current]);
  const index = page.match(/<nav class="chips" aria-label="Publications">([\s\S]*?)<\/nav>/)[1];
  assert.match(index, /href="#publication-2026-W44-20261029T193518101Z">2026-W44 · October 29, 2026 · Superseded/);
  assert.match(index, /href="#publication-2026-W44-20261030T120000000Z">2026-W44 · October 30, 2026<\/a>/);
  assert.match(page, /Superseded publication · October 29, 2026 · methodology 1\.3\.0/);
  assert.match(page, /Key Promoter<\/strong> replaced Which Key in Shortcut Guides/);
  assert.match(page, /Docker<\/strong> replaced Control Docker as the Containers second reviewed option/);
  assert.match(page, /Docker Monitor<\/strong> was the Containers second reviewed option under the updated task definition/);
  assert.match(page, /id="publication-2026-W44-20261029T193518101Z"/);
  assert.match(page, /href="\/changelog\/#publication-2026-W44-20261029T193518101Z"/);
  const { rss } = renderFixtureFeed([current]);
  assert.match(rss, /Key Promoter became the Shortcut Guides leading reviewed option \(superseded publication\)/);
  assert.match(rss, /Recorded at the superseded October 29, 2026 publication under methodology 1\.3\.0/);
  assert.match(rss, /Docker Monitor became the Containers second reviewed option/);
  const grouped = renderFixtureFeed([{ ...current, changes: [], runnerUpChanges: [], supersededPublications: [], categoryChanges: CATEGORY_MIGRATIONS[0].changes }]);
  assert.equal([...grouped.rss.matchAll(/<item>/g)].length, 1);
  assert.match(grouped.rss, /7 category updates: 7 splits/);
  assert.match(grouped.rss, /\/changelog\/#publication-2026-W44-20261030T120000000Z/);
});

test("site/discovery.json domains form an exact 1-to-1 partition of all categories in data/app-types.json", async () => {
  const discovery = JSON.parse(await readFile(new URL("../site/discovery.json", import.meta.url), "utf8"));
  const taxonomy = JSON.parse(await readFile(new URL("../data/app-types.json", import.meta.url), "utf8"));
  assert.equal(discovery.domains.length, 9);
  const mapped = discovery.domains.flatMap((domain) => domain.types);
  assert.equal(new Set(mapped).size, mapped.length, "no category may appear in more than one domain");
  assert.deepEqual(new Set(mapped), new Set(taxonomy.types.map((type) => type.id)));
});

test("v2 availability gates featured comparisons to >= 2 compatible picks while keeping suggestions decoupled", () => {
  const mk = (id, status, extra = {}) => ({
    ...fixtureCandidate({ id, name: id, score: 0.7, metrics: { copies: 40, hearts: 6, stars: 5, views: 50 }, normalized: { freshness: 0.85 }, ...extra }),
    availability: { status, checkedAt: "2026-12-16T06:00:00Z", compatibility: { status: status === "available" ? "ready" : "needs-fixes" } }
  });
  const base = {
    schemaVersion: 1,
    methodologyVersion: "2.0.0",
    week: "2026-W51",
    generatedAt: "2026-12-16T06:00:00Z",
    currentAvailability: { generatedAt: "2026-12-16T07:00:00Z", catalogGeneratedAt: "2026-12-16T06:30:00Z", schemaVersion: 2 }
  };
  // 0 featured categories: only 1 available pick per category; suggestions remain populated.
  const zero = {
    ...base,
    types: [
      { id: "weather", name: "Weather", description: "Forecasts", eligibleCount: 2, winner: mk("w1", "available"), runnerUp: mk("w2", "unavailable") },
      { id: "notes", name: "Notes", description: "Notes", eligibleCount: 1, winner: mk("n1", "available"), runnerUp: null }
    ]
  };
  assert.deepEqual(featuredTypes(zero, 5), []);
  assert.deepEqual(suggestedTypes(zero, [], 5).map((t) => t.id), ["weather", "notes"]);
  const zeroHtml = renderFixtureHome(zero);
  assert.doesNotMatch(zeroHtml, /class="showcase"/);
  assert.equal([...zeroHtml.matchAll(/data-suggested/g)].length, 2);

  // 1 featured category: renders single showdown without rotation script or supporting tiles.
  const one = {
    ...base,
    types: [
      { id: "weather", name: "Weather", description: "Forecasts", eligibleCount: 2, winner: mk("w1", "available"), runnerUp: mk("w2", "available") },
      { id: "notes", name: "Notes", description: "Notes", eligibleCount: 1, winner: mk("n1", "available"), runnerUp: null }
    ]
  };
  assert.deepEqual(featuredTypes(one, 5).map((t) => t.id), ["weather"]);
  const oneHtml = renderFixtureHome(one);
  assert.equal([...oneHtml.matchAll(/<article class="showdown" data-slot="/g)].length, 1);
  assert.equal([...oneHtml.matchAll(/data-feature data-slot="/g)].length, 0);
  assert.doesNotMatch(oneHtml, /dataset\.featuredIndex/);
  assert.doesNotMatch(oneHtml, /alternative /);

  // Multiple featured categories diversify across domains before taking a second from the same domain.
  const multi = {
    ...base,
    types: [
      { id: "notes", name: "Notes", description: "Notes", eligibleCount: 5, winner: mk("n1", "available"), runnerUp: mk("n2", "available") },
      { id: "tasks", name: "Tasks", description: "Tasks", eligibleCount: 4, winner: mk("t1", "available"), runnerUp: mk("t2", "available") },
      { id: "vpn", name: "VPN", description: "VPN", eligibleCount: 3, winner: mk("v1", "available"), runnerUp: mk("v2", "available") }
    ]
  };
  assert.deepEqual(featuredTypes(multi, 2).map((t) => t.id), ["notes", "vpn"]);
  const multiHtml = renderFixtureHome(multi);
  assert.equal([...multiHtml.matchAll(/data-feature data-slot="/g)].length, 3);
  assert.match(multiHtml, /alternative /);
});

test("hiddenGems highlights compatible low-copy or manual-setup picks on 2.0.0 without repeating featured winners", () => {
  const mk = (id, overrides = {}) => ({
    ...fixtureCandidate({ id, name: id, score: 0.62, metrics: { copies: 40, hearts: 7, stars: 8, views: 50 }, normalized: { freshness: 0.88 }, ...overrides }),
    availability: { status: "available", checkedAt: "2026-12-16T06:00:00Z", compatibility: { status: "ready" }, verificationCoverage: "snapshot-verified" }
  });
  const rankings = {
    schemaVersion: 1,
    methodologyVersion: "2.0.0",
    week: "2026-W51",
    generatedAt: "2026-12-16T06:00:00Z",
    currentAvailability: { generatedAt: "2026-12-16T07:00:00Z", catalogGeneratedAt: "2026-12-16T06:30:00Z", schemaVersion: 2 },
    types: [
      { id: "notes", name: "Notes", description: "Notes", eligibleCount: 2, winner: mk("featured.win", { metrics: { copies: 800, hearts: 30, stars: 40, views: 2000 } }), runnerUp: mk("alt.pick") },
      { id: "ocr", name: "OCR", description: "OCR", eligibleCount: 1, winner: mk("manual.gem", { installation: { mode: "manual", instructionsUrl: "https://github.com/example/ocr" }, metrics: { copies: 0, hearts: 4, stars: 10, views: 20 } }), runnerUp: null },
      { id: "vpn", name: "VPN", description: "VPN", eligibleCount: 1, winner: mk("lowcopy.gem", { metrics: { copies: 35, hearts: 8, stars: 6, views: 40 } }), runnerUp: null },
      { id: "radio", name: "Radio", description: "Radio", eligibleCount: 1, winner: { ...mk("broken.pick"), availability: { status: "unavailable", checkedAt: "2026-12-16T06:00:00Z", compatibility: { status: "needs-fixes" } } }, runnerUp: null }
    ]
  };
  const featured = featuredTypes(rankings, 1);
  const gems = hiddenGems(rankings, featured, 4);
  assert.ok(gems.length >= 2);
  assert.ok(!gems.some((g) => g.candidate.id === "featured.win"));
  assert.ok(!gems.some((g) => g.candidate.id === "broken.pick"));
  assert.ok(gems.some((g) => g.candidate.id === "manual.gem"));
  assert.ok(gems.some((g) => g.candidate.id === "lowcopy.gem"));
  const html = renderFixtureHome(rankings);
  assert.match(html, /data-hidden-gems/);
  assert.match(html, /Manual setup/);
  // Below threshold (< 2 gems), section is omitted.
  const sparse = { ...rankings, types: [rankings.types[1]] };
  assert.deepEqual(hiddenGems(sparse, [], 4), []);
  assert.doesNotMatch(renderFixtureHome(sparse), /data-hidden-gems/);
});
