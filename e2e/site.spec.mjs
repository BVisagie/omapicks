import { test, expect } from "@playwright/test";
import { renderFixtureHome, renderFixtureType, withAvailability } from "../build/render.mjs";
import { availabilityFor } from "../build/availability.mjs";
import { snapshotMethodology } from "../build/methodology.mjs";
import { migrationsForSnapshot } from "../build/category-migrations.mjs";

// Rankings change every Monday and search also covers champion and runner-up names, so
// expectations come from the rendered page and its snapshot rather than hard-coded counts.
async function rankedTypes(request) {
  return (await (await request.get("/rankings.json")).json()).types;
}

test("weekly headlines agree with the leaders on their linked category pages", async ({ page }) => {
  await page.goto("/");
  const headlines = await page.locator(".weekly-summary .changes li").evaluateAll((rows) =>
    rows.map((row) => ({ href: row.querySelector("a").getAttribute("href"), leader: row.querySelector("b")?.textContent })));
  for (const { href, leader } of headlines) {
    await page.goto(href);
    const champion = page.locator(".pick-card.champion h3");
    if (leader) await expect(champion).toHaveText(leader);
    else await expect(champion).toHaveCount(0);
  }
});

test("RSS navigation opens the HTML feed and keeps the XML subscription link", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  await page.goto("/");
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "RSS" }).click();
  await expect(page).toHaveURL(/\/feed\/$/);
  await expect(page.getByRole("heading", { name: snapshotMethodology(snapshot).eligibility.repositoryEvidence ? "Weekly selection changes" : "Weekly champion changes" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "RSS", exact: true })).toHaveAttribute("aria-current", "page");
  const firstEntry = page.locator(".feed-entries article").first().getByRole("link");
  await expect(firstEntry).toHaveAttribute("href", /^\/changelog\/#(?:publication|week)-/);
  const target = new URL(await firstEntry.getAttribute("href"), page.url());
  const subscription = page.getByRole("link", { name: "https://omapicks.com/feed.xml" });
  await expect(subscription).toHaveAttribute("href", "/feed.xml");
  const response = await request.get("/feed.xml");
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("application/xml");
  expect(await response.text()).not.toContain("xml-stylesheet");
  await firstEntry.click();
  await expect(page).toHaveURL(target.href);
  if (target.hash) await expect(page.locator(target.hash)).toBeVisible();
});

test("advertised searches filter both lists and Enter opens the first match", async ({ page }) => {
  await page.goto("/");
  for (const [query, id] of [["spotify", "music-players"], ["weather", "weather"], ["clipboard", "clipboard"]]) {
    await page.getByRole("searchbox").fill(query);
    const paths = links => links.evaluateAll(nodes => nodes.map(n => n.pathname).sort());
    expect(await paths(page.locator("[data-catalog-row]:visible"))).toEqual(
      await paths(page.locator("[data-finder-item]:visible a:first-child"))
    );
    await expect(page.locator(`[data-finder-item]:visible a[href="/picks/${id}/"]`)).toHaveCount(1);
  }
  await page.getByRole("searchbox").fill("spotify");
  const first = await page.locator("[data-finder-item]:visible a").first().getAttribute("href");
  await page.getByRole("searchbox").press("Enter");
  await expect(page).toHaveURL(new RegExp(`${first}$`));
});

test("search handles no results and restores suggestions on clearing", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("searchbox").fill("no-such-category-123");
  await expect(page.locator('[data-finder-empty]')).toBeVisible();
  await expect(page.locator('[data-filter-empty]')).toBeVisible();
  await page.getByRole("searchbox").fill("");
  await expect(page.locator('[data-finder-empty]')).toBeHidden();
  await expect(page.locator('[data-finder-item]:visible')).toHaveCount(await page.locator('[data-finder-item][data-suggested]').count());
  await expect(page.locator('[data-catalog-row]:visible')).toHaveCount(await page.locator('[data-catalog-row]').count());
});

test("comparison tables expose headers and related navigation is bounded", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  const contested = snapshot.types.find((type) => type.winner && type.runnerUp);
  test.skip(!contested, "No task currently has two qualified reviewed options.");
  const maxDisplayed = snapshotMethodology(snapshot).selection?.displayedPicks ?? 2;
  const displayedCount = [contested.winner, contested.runnerUp, ...(maxDisplayed > 2 ? (contested.alternatives ?? []).slice(0, maxDisplayed - 2) : [])].filter(Boolean).length;
  await page.goto(`/picks/${contested.id}/`);
  const why = page.locator(".popularity-details > summary");
  if (await why.count()) await why.click();
  const table = page.getByRole("table", { name: "Marketplace signals by plugin" });
  await expect(table.getByRole("columnheader")).toHaveCount(displayedCount + 1);
  await expect(table.getByRole("rowheader", { name: /^(Install-command copies|Copies)$/ })).toBeVisible();
  // Snapshots from methodology 1.1.0 add a copies-per-view row; every row has one cell per displayed pick.
  const rows = await table.getByRole("rowheader").count();
  expect(rows).toBeGreaterThanOrEqual(5);
  await expect(table.getByRole("cell")).toHaveCount(rows * displayedCount);
  expect(await page.locator('.category-grid a').count()).toBeLessThanOrEqual(6);
  await expect(page.getByRole("link", { name: "Browse all categories" })).toHaveAttribute("href", "/#catalog");
});

test("copy link, install command, email and native sharing use the correct payload", async ({ page, context, request }) => {
  const type = (await rankedTypes(request)).find((entry) => entry.winner);
  test.skip(!type, "No task has a qualified reviewed option in this snapshot.");
  const { id } = type;
  const url = `https://omapicks.com/picks/${id}/`;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: async (data) => { window.shared = data; } });
  });
  await page.goto(`/picks/${id}/`);
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(page.locator("[data-share-status]")).toHaveText("Link copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  // On live pages, copy the specifically named plugin install control when affirmatively available;
  // manual-root picks show a verified manual-setup link, and transition/unconfirmed picks withhold the command.
  const installCopy = page.locator("[data-install-copy]").first();
  const manualSetup = page.locator(".pick-card.champion .manual-setup").first();
  if (await installCopy.count()) {
    const row = installCopy.locator("xpath=ancestor::div[contains(@class,'command-row')]");
    const command = await row.locator("code").textContent();
    await installCopy.click();
    await expect(row.locator(".copy-status")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  } else if (await manualSetup.count()) {
    await expect(manualSetup).toBeVisible();
    await expect(manualSetup.locator("a")).toHaveAttribute("href", /^https:\/\/github\.com\//);
  } else {
    await expect(page.locator(".pick-card.champion .install-unavailable")).toBeVisible();
  }
  const email = new URL(await page.getByRole("link", { name: "Email", exact: true }).getAttribute("href"));
  expect(email.searchParams.get("body")).toContain(url);
  await page.getByRole("button", { name: "Share…", exact: true }).click();
  expect((await page.evaluate(() => window.shared)).url).toBe(url);

  // Deterministic affirmative availability fixture: verifies exact plugin install copy, manual setup, and compat suppression.
  const { rankings, winner, revision } = weatherFixture();
  const readyObs = availabilityFor(rankings, {
    stateSchemaVersion: 2,
    generatedAt: "2026-10-28T05:00:00Z",
    plugins: [{ id: winner.id, repo: winner.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: winner.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } }]
  }, { now: new Date("2026-10-28T06:00:00Z"), minimumCatalogSize: 0 });
  const projected = withAvailability(rankings, readyObs);
  await page.route("**/affirmative-install-fixture/", (route) => route.fulfill({ contentType: "text/html", body: renderFixtureType(projected.types[0], projected) }));
  await page.goto("/affirmative-install-fixture/");
  const fixtureCopy = page.locator("[data-install-copy]").first();
  await expect(fixtureCopy).toBeVisible();
  await fixtureCopy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(winner.installCommand);
});

test("failed clipboard access and cancelled sharing give useful feedback", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("Denied"); } } });
    document.execCommand = () => false;
    Object.defineProperty(navigator, "share", { value: async () => { throw new DOMException("Cancelled", "AbortError"); } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Could not copy the link");
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Share…", exact: true }).click();
  await expect(page.getByRole("status")).toBeEmpty();
});

test("skip link reaches main content and theme persists", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  // The focused link must not be covered by the sticky header.
  expect(await page.getByRole("link", { name: "Skip to content" }).evaluate((link) => {
    const box = link.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === link;
  })).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("searchbox")).toBeFocused();
  const before = await page.locator('html').getAttribute('data-theme');
  await page.locator('[data-theme-toggle]').click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', before === 'dark' ? 'light' : 'dark');
});

function contrast(a, b) {
  const luminance = (rgb) => rgb.match(/\d+/g).slice(0, 3).map(Number).map((v) => v / 255)
    .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("the hero finder doubles as a command palette and returns to the hero on close", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const palette = page.locator("[data-palette]");
  await expect(page.locator(".hero-copy .hero-finder")).toHaveCount(1);
  await expect(palette).toBeHidden();
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await expect(palette.locator(".hero-finder")).toHaveCount(1);
  await expect(page.getByRole("searchbox")).toBeFocused();
  await page.getByRole("searchbox").fill("clipboard");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[data-finder-item]:visible a").first()).toBeFocused();
  // A character typed while a result has focus belongs to the query.
  await page.keyboard.press("s");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await expect(page.getByRole("searchbox")).toHaveValue("clipboards");
  await page.getByRole("searchbox").fill("clipboard");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[data-finder-item]:visible a").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(page.locator(".hero-copy .hero-finder")).toHaveCount(1);
  const trigger = page.locator(".site-header [data-open-palette]");
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await page.getByRole("searchbox").fill("clipboard");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/picks\/clipboard\/$/);
  await page.goBack();
  await expect(palette).toBeHidden();
  await expect(page.locator("[inert]")).toHaveCount(0);
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("clicking outside search restores focus even after scrolling a short dialog", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const trigger = page.locator(".site-header [data-open-palette]");
  const palette = page.locator("[data-palette]");
  for (const height of [900, 240]) {
    await page.setViewportSize({ width: 1440, height });
    await trigger.click();
    await expect(palette).toBeVisible();
    if (height === 240) {
      expect(await palette.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      })).toBeGreaterThan(0);
    }
    await palette.locator(".palette-backdrop").click({ position: { x: 20, y: height - 20 } });
    await expect(palette).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page.locator("[inert]")).toHaveCount(0);
  }
});

test("the palette makes the rest of the page inert and tall sections still reveal on phones", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.keyboard.press("Control+k");
  await expect(page.locator(".site-header[inert]")).toHaveCount(1);
  await expect(page.locator("footer[inert]")).toHaveCount(1);
  await expect(page.locator(".hero[inert]")).toHaveCount(1);
  await expect(page.locator("[data-palette][inert]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[inert]")).toHaveCount(0);
  for (const width of [320, 680]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.locator("#catalog").scrollIntoViewIfNeeded();
    await expect(page.locator(".readout-panel")).toHaveClass(/is-in/);
    await expect(page.locator(".readout-panel")).toHaveCSS("opacity", "1");
    // Narrow catalog cells wrap instead of ellipsizing the availability note.
    await expect(page.locator(".catalog-row .champ").first()).toHaveCSS("white-space", "normal");
  }
  // Status badges sit on preview images, so their background must be opaque (when featured supporting tiles exist).
  if (await page.locator(".support .badge .status").count()) {
    expect(await page.locator(".support .badge .status").first().evaluate((node) => getComputedStyle(node).backgroundColor)).toMatch(/^rgb\(/);
    expect(await page.locator(".support .badge .status").first().evaluate((node) => Boolean(node.closest("[aria-hidden='true']")))).toBe(false);
    expect(await page.locator(".support .badge .status").first().textContent()).toMatch(/Snapshot verified|Verified snapshot; update unverified|Community|Currently unavailable|Availability unknown/);
  }
});

test("reduced motion shows every section in its final state without waiting for scroll", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  const states = await page.locator(".reveal").evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    return [style.opacity, style.transform];
  }));
  expect(states.length).toBeGreaterThan(5);
  for (const [opacity, transform] of states) {
    expect(opacity).toBe("1");
    expect(transform).toBe("none");
  }
  expect(await page.locator(".aurora").first().evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
  for (const layer of [".aurora", ".grain"]) {
    expect(await page.locator(layer).first().evaluate((node) => getComputedStyle(node).display), layer).toBe("none");
  }
  // Hover animations collapse to a single instant frame as well.
  const row = page.locator(".catalog-row").first();
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  const durations = await row.evaluate((node) => [getComputedStyle(node).animationDuration, getComputedStyle(node, "::before").animationDuration]);
  for (const duration of durations) expect(parseFloat(duration)).toBeLessThan(0.001);
  await context.close();
});

test("print uses paper and ink without translucent tiles", async ({ page }) => {
  await page.goto("/");
  await page.emulateMedia({ media: "print" });
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(255, 255, 255)");
  expect(await page.evaluate(() => getComputedStyle(document.body).color)).toBe("rgb(17, 17, 17)");
  expect(await page.locator(".glass").first().evaluate((node) => getComputedStyle(node).backdropFilter)).toBe("none");
  expect(await page.locator(".atmosphere").evaluate((node) => getComputedStyle(node).display)).toBe("none");
});

test("every featured rotation hides only its own pick tile and keeps the pill below the metadata", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const slots = await page.locator(".support-wrap[data-slot]").count();
  test.skip(slots <= 1, "Fewer than two featured categories qualify in this projected snapshot.");
  for (let slot = 0; slot < slots; slot += 1) {
    await page.evaluate((index) => { document.documentElement.dataset.featuredIndex = String(index); }, slot);
    await expect(page.locator(`.showdown[data-slot="${slot}"]`)).toBeVisible();
    await expect(page.locator(`.support-wrap[data-slot="${slot}"]`)).toBeHidden();
    await expect(page.locator(".support-wrap[data-slot]:visible")).toHaveCount(slots - 1);
    const tile = page.locator(".support:visible").first();
    await tile.scrollIntoViewIfNeeded();
    await tile.hover();
    await expect(tile.locator(".feature-action")).toHaveCSS("opacity", "1");
    const meta = await tile.locator(".support-meta").boundingBox();
    const pill = await tile.locator(".feature-action").boundingBox();
    expect(pill.y).toBeGreaterThanOrEqual(meta.y + meta.height - 1);
  }
});

test("touch screens always see the compare pill on pick tiles", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  if (await page.locator(".support:visible .feature-action").count()) {
    await page.locator(".support:visible .feature-action").first().scrollIntoViewIfNeeded();
    await expect(page.locator(".support:visible .feature-action").first()).toHaveCSS("opacity", "1");
  }
  await context.close();
});

test("the radar and headline decode are enhancements that leave the content intact", async ({ page, request }) => {
  const html = await (await request.get("/")).text();
  const heading = html.match(/<h1>([^<]+)<\/h1>/)[1];
  await page.setViewportSize({ width: 1440, height: 900 });
  // Pause before loading the page so even a slow runner starts at the first sweep frame.
  await page.clock.install({ time: new Date("2026-10-30T06:00:00Z") });
  await page.clock.pauseAt(new Date("2026-10-30T07:00:00Z"));
  await page.goto("/");
  const canvas = page.locator("[data-radar] canvas");
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate(el => el.width)).toBeGreaterThan(0);
  const capture = () => canvas.evaluate(el => el.toDataURL());
  const advanceSweep = async () => {
    await page.clock.runFor(32);
    const start = await capture();
    await page.clock.runFor(160);
    expect(await capture()).not.toBe(start);
  };
  const setMotion = async reducedMotion => {
    // Listen after the radar so its own change handler has drawn before inspecting the canvas.
    await page.evaluate(() => {
      window.motionChanged = new Promise(resolve => {
        matchMedia("(prefers-reduced-motion: reduce)")
          .addEventListener("change", () => resolve(), { once: true });
      });
    });
    await page.emulateMedia({ reducedMotion });
    await page.evaluate(() => window.motionChanged);
  };

  await advanceSweep();
  await canvas.hover({ position: { x: 145, y: 60 } });
  await page.clock.runFor(32);
  await expect(page.locator("[data-radar-pick]")).not.toHaveText("—");
  await page.mouse.move(5, 5);
  await setMotion("reduce");
  const frozen = await capture();
  await page.clock.runFor(160);
  expect(await capture()).toBe(frozen);
  await setMotion("no-preference");
  const restartedAt = await page.evaluate(() => performance.now());
  await advanceSweep();
  const elapsed = await page.evaluate(() => performance.now()) - restartedAt;
  await page.clock.fastForward(5000 - elapsed);
  const settled = await capture();
  await page.clock.runFor(160);
  expect(await capture()).toBe(settled);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
  await expect(page.locator(".hero h1 .decode")).toHaveCount(0);
});

test("a tap on a radar node opens its category on touch screens", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, reducedMotion: "reduce", viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  const canvas = page.locator("[data-radar] canvas");
  await expect(canvas).toBeVisible();
  // Under reduced motion the first finder item is node 0: angle 0 on the inner ring (0.34 of the radius).
  const target = await canvas.evaluate((node) => {
    const size = node.getBoundingClientRect().width;
    return { x: size / 2 + (size / 2 - 12) * 0.34, y: size / 2 };
  });
  const href = await page.locator("[data-finder-item] a").first().getAttribute("href");
  await canvas.tap({ position: target });
  await expect(page).toHaveURL(new RegExp(`${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  await context.close();
});

test("fragment links land their heading below the sticky header", async ({ page }) => {
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/methodology/#data-sources");
    const heading = await page.locator("#data-sources").boundingBox();
    const header = await page.locator(".site-header").boundingBox();
    expect(heading.y, `${width}px`).toBeGreaterThanOrEqual(header.y + header.height);
  }
});

test("discovery and email remain usable without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  await expect(page.locator("[data-radar]")).toBeHidden();
  await expect(page.locator("[data-palette]")).toBeHidden();
  await expect(page.locator("[data-open-palette]")).toHaveCount(2);
  await expect(page.locator("[data-open-palette]:visible")).toHaveCount(0);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect(page.locator("[data-suggested] a").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "New to Omarchy?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Email", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy link", exact: true })).toBeHidden();
  await expect(page.locator('.starter-card')).toHaveCount(3);
  await page.locator('.starter-card a').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Notes');
  await expect(page.locator("[data-copy-command]:visible, [data-theme-toggle]:visible")).toHaveCount(0);
  await context.close();
});

test("recommendation cards expose their task evidence and related tools stay outside the podium", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  const types = snapshot.types;
  const maxDisplayed = snapshotMethodology(snapshot).selection?.displayedPicks ?? 2;
  const type = types.find((t) => t.winner?.taskFit?.qualified && t.relatedTools?.length) ?? types.find((t) => t.winner?.taskFit?.qualified);
  test.skip(!type, "No task has a qualified reviewed option in this snapshot.");
  await page.goto(`/picks/${type.id}/`);
  const displayed = [type.winner, type.runnerUp, ...(maxDisplayed > 2 ? (type.alternatives ?? []).slice(0, maxDisplayed - 2) : [])].filter(Boolean);
  for (let index = 0; index < displayed.length; index += 1) {
    const rank = index + 1;
    const candidate = displayed[index];
    const card = page.locator(`.pick-card[data-option-rank="${rank}"]`);
    const summary = page.locator(`.option-summary[data-option-rank="${rank}"]`);
    await expect(summary).toContainText(candidate.taskFit.reason);
    const details = card.locator(".capability-evidence");
    if (await details.count()) {
      await details.locator("summary").click();
      await expect(card.getByRole("link", { name: "Capability evidence" }).first()).toHaveAttribute("href", new RegExp(`/blob/${candidate.taskFit.source.revision}/`));
      for (const requirement of candidate.taskFit.pluginRequirements ?? []) await expect(summary).toContainText(requirement);
    } else {
      await expect(card.getByRole("link", { name: "Capability evidence" })).toHaveAttribute("href", candidate.taskFit.source.url);
    }
    for (const constraint of candidate.taskFit.constraints) await expect(summary).toContainText(constraint);
  }
  const remainingAlts = maxDisplayed > 2 ? (type.alternatives ?? []).slice(maxDisplayed - 2) : (type.alternatives ?? []);
  if (remainingAlts.length || type.relatedTools?.length) {
    const heading = remainingAlts.length ? "More choices for this task" : "Related tools";
    await expect(page.getByRole("heading", { name: heading, exact: true, level: 2 })).toBeVisible();
  }
  for (const candidate of type.relatedTools ?? []) {
    await expect(page.locator(".task-alternatives")).toContainText(candidate.taskFit.reason);
    expect(displayed.map((entry) => entry.id)).not.toContain(candidate.id);
  }
});

test("snapshot age reports the last successful publication when a refresh is overdue", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  const published = Date.parse(snapshot.generatedAt);
  await page.clock.install({ time: new Date(published + 7 * 86400000) });
  await page.goto("/");
  await expect(page.locator("[data-snapshot-at]")).toBeHidden();
  await page.clock.setSystemTime(new Date(published + 10 * 86400000));
  await page.reload();
  await expect(page.locator("[data-snapshot-at]")).toContainText("This snapshot is 10 days old");
  await page.goto("/picks/screenshots/");
  await expect(page.locator("[data-snapshot-at]")).toContainText("last successful publication");
});

function weatherFixture() {
  const revision = "a".repeat(40);
  const source = { url: "https://github.com/example/forecast", revision, path: "README.md", evidence: `Shows local weather. ${"source-passage-".repeat(25)}` };
  const winner = {
    id: "forecast", name: "Forecast", description: "Local weather", author: "Example",
    repository: source.url, detailUrl: "https://plugins.omarchy.org/plugin.html?id=forecast",
    installCommand: "omarchy plugin add https://github.com/example/forecast.git", score: 0.8, metrics: { copies: 12, hearts: 3, stars: 4, views: 40 }, normalized: { freshness: 0.8 },
    taskFit: { qualified: true, reason: "Shows local conditions and a forecast.", role: "core", provenance: "repository-evidence",
      reviewedAt: "2026-10-26", lastValidatedAt: "2026-10-28T06:00:00Z", requirementsStatus: "reviewed",
      pluginRequirements: ["Requires an API key."], constraints: [], source, sources: [source], evidenceStatus: "current" }
  };
  const rankings = { methodologyVersion: "1.3.0", week: "2026-W44", generatedAt: "2026-10-26T06:00:00Z",
    types: [{ id: "weather", name: "Weather", description: "Current conditions and forecasts", eligibleCount: 1, pendingCount: 6, winner, runnerUp: null }] };
  return { rankings, winner, revision };
}

test("reviewed evidence opens by keyboard and unavailable selections stay readable on small screens", async ({ page }) => {
  const { rankings, winner, revision } = weatherFixture();
  const current = withAvailability(rankings, availabilityFor(rankings, { stateSchemaVersion: 2, generatedAt: "2026-10-28T05:00:00Z",
    plugins: [{ id: winner.id, repo: winner.repository, installAvailable: true, installCommand: winner.installCommand, upstreamCheckStatus: "unreachable" }] },
    { now: new Date("2026-10-28T06:00:00Z"), minimumCatalogSize: 0 }));
  await page.route("**/reviewed-fixture/", (route) => route.fulfill({ contentType: "text/html", body: renderFixtureType(current.types[0], current) }));
  await page.clock.install({ time: new Date("2026-10-30T06:00:00Z") });
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/reviewed-fixture/");
    const card = page.locator(".pick-card.champion");
    await expect(card).toContainText("01 Leading reviewed option");
    await expect(card).toContainText("Currently unavailable");
    await expect(card).toContainText("The marketplace could not reach the repository");
    await expect(card.locator("[data-copy-command]")).toHaveCount(0);
    await expect(page.locator(".availability-summary")).toContainText("2 days ago");
    await expect(page.locator(".availability-summary time")).toHaveText("October 28, 2026");
    await expect(page.locator(".availability-summary time")).toHaveAttribute("datetime", "2026-10-28T06:00:00.000Z");
    const evidence = card.locator(".capability-evidence");
    await expect(evidence.locator("blockquote")).toBeHidden();
    await evidence.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(evidence.locator("blockquote")).toBeVisible();
    await expect(evidence.getByRole("link", { name: "Capability evidence" })).toHaveAttribute("href", `https://github.com/example/forecast/blob/${revision}/README.md`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `reviewed evidence at ${width}px`).toBe(true);
  }
});

// Width sweep: every page type, both themes, from phones to desktop, with contrast minimum,
// featured-note spacing, nothing requested from outside the site, and no script errors.
for (const theme of ["dark", "light"]) {
  test(`${theme} width sweep keeps every page type inside the viewport, meets contrast, and has no errors or outside requests`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const problems = [];
    page.on("pageerror", (error) => problems.push(`pageerror ${error.message}`));
    page.on("requestfailed", (request) => problems.push(`failed ${request.url()}`));
    page.on("request", (request) => { if (!request.url().startsWith("http://127.0.0.1:4173/")) problems.push(`outside ${request.url()}`); });
    page.on("response", (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
    const finishImages = () => page.evaluate(() => Promise.all(Array.from(document.images, (image) => {
      image.loading = "eager";
      return image.decode();
    })));
    const checkFeaturedNoteGap = async (width) => {
      if (!(await page.locator(".showdown:visible").count())) return;
      // The featured heading wraps on phones; its note starts below the underlined link, whose
      // last line box reaches past the heading's own box.
      const gap = await page.locator(".showdown:visible").evaluate((showdown) => {
        const heading = showdown.querySelector(".showdown-head h2");
        const link = [...heading.querySelector("a").getClientRects()].at(-1);
        return showdown.querySelector(".showdown-note").getBoundingClientRect().top - Math.max(heading.getBoundingClientRect().bottom, link.bottom);
      });
      expect(gap, `featured note at ${width}px`).toBeGreaterThanOrEqual(0);
    };
    const routes = ["/", "/picks/clipboard/", "/picks/network/", "/picks/screenshots/", "/picks/file-sync/", "/picks/notifications/", "/methodology/", "/changelog/", "/feed/"];
    let contrastChecked = false;
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of routes) {
        await page.goto(route);
        // Finish lazy previews before navigating away, so the next page cannot cancel them.
        await finishImages();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route} at ${width}px`).toBe(true);
        if (route === "/") {
          if (width === 320 || width === 1440) await checkFeaturedNoteGap(width);
          if (!contrastChecked) {
            const colors = await page.evaluate(() => {
              const probe = document.createElement("span");
              document.body.append(probe);
              const resolve = (token) => { probe.style.color = `var(${token})`; return getComputedStyle(probe).color; };
              const result = [resolve("--muted"), resolve("--bg"), resolve("--surface"), resolve("--well")];
              probe.remove();
              return result;
            });
            for (const bg of colors.slice(1)) expect(contrast(colors[0], bg)).toBeGreaterThanOrEqual(4.5);
            contrastChecked = true;
          }
        }
      }
    }
    // Also verify featured-note heading wrap at 375px.
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto("/");
    await finishImages();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "/ at 375px").toBe(true);
    await checkFeaturedNoteGap(375);
    expect(problems).toEqual([]);
  });
}

test("retired categories keep useful routes to their separate tasks", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  const retired = migrationsForSnapshot(snapshot).flatMap((migration) => migration.changes).filter((change) => change.retired);
  test.skip(!retired.length, "This snapshot predates category migration.");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const change of retired) {
    await page.goto(`/picks/${change.from.id}/`);
    await expect(page).toHaveURL(new RegExp(`/picks/${change.from.id}/$`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText("now has separate tasks");
    await expect(page.locator(".pick-card")).toHaveCount(0);
    expect(sitemap).toContain(`/picks/${change.from.id}/`);
    for (const successor of change.to) {
      const link = page.locator(`.category-bridge a[href="/picks/${successor.id}/"]`);
      await expect(link).toBeVisible();
      expect((await request.get(`/picks/${successor.id}/`)).ok()).toBe(true);
    }
  }
  await page.goto("/");
  await page.getByRole("searchbox").fill("idle timeout");
  await expect(page.locator('[data-catalog-row][href="/picks/idle-sleep/"]')).toBeVisible();
  await expect(page.locator('[data-catalog-row][href="/picks/lock-idle/"]')).toHaveCount(0);
});

test("single and empty reviewed shortlists stay honest on narrow screens", async ({ page, request }) => {
  const snapshot = await (await request.get("/rankings.json")).json();
  const original = snapshot.types.find((type) => type.winner);
  test.skip(!original, "No candidate is available for the layout fixture.");
  const type = { ...structuredClone(original), runnerUp: null, alternatives: [], relatedTools: [], builtIns: [], eligibleCount: 1 };
  const fixture = { ...snapshot, methodologyVersion: "1.4.0", types: [type] };
  await page.goto("/");
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(renderFixtureType(type, fixture));
    await expect(page.locator(".pick-card")).toHaveCount(1);
    await expect(page.locator(".pick-card.empty")).toHaveCount(0);
    await expect(page.locator(".shortlist-note")).toContainText("One option currently qualifies");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const empty = { ...type, winner: null, eligibleCount: 0 };
  await page.setViewportSize({ width: 320, height: 900 });
  await page.setContent(renderFixtureType(empty, { ...fixture, types: [empty] }));
  await expect(page.getByRole("heading", { name: "No reviewed option yet", exact: true })).toBeVisible();
  await expect(page.locator(".pick-card")).toHaveCount(0);
  await expect(page.locator("[data-copy-command]")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("denied clipboard selects the complete visible feed address and command", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: null });
    document.execCommand = () => false;
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/feed/");
  await page.getByRole("button", { name: "Copy feed URL" }).click();
  expect(await page.evaluate(() => getSelection().toString())).toBe("https://omapicks.com/feed.xml");
  const { rankings, winner, revision } = weatherFixture();
  await page.clock.setFixedTime(new Date(rankings.generatedAt));
  winner.installCommand = "omarchy plugin add https://github.com/example/" + "long-name".repeat(12) + ".git --enable";
  winner.availability = { status: "available", installationMode: "command", checkedAt: rankings.generatedAt, observedCommit: revision, compatibility: { status: "ready" } };
  await page.route("**/command-fixture/", route => route.fulfill({
    contentType: "text/html", body: renderFixtureType(rankings.types[0], rankings)
  }));
  await page.goto("/command-fixture/");
  const row = page.locator(".command-row").first();
  await row.getByRole("button", { name: "Copy install command" }).click();
  await expect(row.getByRole("status")).toContainText("selected text");
  expect(await row.locator("code").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => getSelection().toString())).toBe(winner.installCommand);
});

test("finder ranks task and option matches, links alternatives and clears a dismissed filter", async ({ page }) => {
  const { rankings, winner } = weatherFixture();
  await page.clock.setFixedTime(new Date(rankings.generatedAt));
  const alt = { ...winner, id: "scratch", name: "Omascratch", author: "Another author", availability: { status: "unavailable" } };
  rankings.types = [
    { ...rankings.types[0], id: "blocking", name: "App Network Blocking", description: "Network access" },
    { ...rankings.types[0], id: "network", name: "Network Connections", alternatives: [alt,
      { ...alt, id: "scratch-2", author: "Second author" },
      { ...alt, id: "quoted", name: 'Obsidian <img src=x> & "Notes"' }], eligibleCount: 4 },
    { ...rankings.types[0], id: "screenshots", name: "Screen Capture" }
  ];
  await page.route("**/finder-fixture/", route => route.fulfill({ contentType: "text/html", body: renderFixtureHome(rankings) }));
  await page.goto("/finder-fixture/");
  await page.keyboard.press("/");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const trigger = page.locator("#catalog [data-open-palette]");
  await trigger.click();
  const input = page.getByRole("searchbox");
  const first = page.locator("[data-finder-item]:visible a").first();
  for (const [q, path] of [["network", "network/"], ["wi fi", "network/"], ["screen shot", "screenshots/"],
    ["omascratch", "network/#option-scratch"], ["another author", "network/#option-scratch"]]) {
    await input.fill(q);
    await expect(first).toHaveAttribute("href", "/picks/" + path);
  }
  await expect(first).toContainText("Omascratch · Currently unavailable");
  await input.fill("omascratch");
  await expect(page.locator("[data-finder-item]:visible a[href$='#option-scratch-2']")).toContainText("Omascratch");
  await expect(page.locator("[data-catalog-row]:visible")).toContainText("Also matches Omascratch");
  await input.fill('Obsidian <img src=x> & "Notes"');
  await expect(first).toContainText('Obsidian <img src=x> & "Notes"');
  await expect(first.locator("img")).toHaveCount(0);
  await input.fill("<empty>");
  await page.keyboard.press("Shift+Tab");
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(input).toBeFocused();
  await close.click();
  await expect(trigger).toBeFocused();
  await expect(page.locator("[data-query]")).toContainText("0 of 3 categories match “<empty>”");
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(page.locator("[data-catalog-row]:visible")).toHaveCount(3);
  await expect(input).toHaveValue("");
});

test("the full finder opens above the fold and secondary pages link to it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { rankings } = weatherFixture();
  await page.clock.setFixedTime(new Date(rankings.generatedAt));
  await page.route("**/home-fixture/", route => route.fulfill({ contentType: "text/html", body: renderFixtureHome(rankings) }));
  for (const [width, height] of [[320, 640], [390, 844], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/home-fixture/");
    await expect(page.getByRole("searchbox")).toBeInViewport({ ratio: 1 });
    if (width > 320) await expect(page.locator("[data-suggested] a").first()).toBeInViewport({ ratio: 1 });
  }
  await page.goto("/methodology/");
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByRole("searchbox")).toBeFocused();
});

test("Notes keeps both choices and vault setup in view before previews", async ({ page }) => {
  const { rankings, winner, revision } = weatherFixture();
  const avail = { status: "available", installationMode: "command", checkedAt: rankings.generatedAt, observedCommit: revision, compatibility: { status: "ready" } };
  const description = "Create free-form notes and retrieve their text for reading";
  const type = { id: "notes", name: "Notes", eligibleCount: 2, description, taskContract: { outcome: description },
    winner: { ...winner, name: "Omasticky", availability: avail, taskFit: { ...winner.taskFit, pluginRequirements: [],
      reason: "Creates editable sticky notes, saves them locally and reopens them for reading." } },
    runnerUp: { ...winner, id: "obsidian", name: "Obsidian Notes", availability: avail, taskFit: { ...winner.taskFit,
      reason: "Captures Markdown notes in a chosen vault and retrieves them through search, preview and Obsidian opening.",
      pluginRequirements: ["Requires a configured Markdown vault; opening a full note requires Obsidian. Optional ripgrep improves full-text search."] } }
  };
  const fixture = { ...rankings, methodologyVersion: "1.5.0", types: [type], currentAvailability: { generatedAt: rankings.generatedAt } };
  await page.route("**/notes-fixture/", route => route.fulfill({ contentType: "text/html", body: renderFixtureType(type, fixture) }));
  await page.clock.setFixedTime(new Date(rankings.generatedAt));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notes-fixture/");
  await expect(page.getByText(description, { exact: false })).toHaveCount(1);
  for (const name of ["Omasticky", "Obsidian Notes"]) {
    await expect(page.locator(".option-summary").getByRole("heading", { name })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: `Copy install command for ${name}`, exact: true })).toBeVisible();
  }
  await expect(page.locator(".option-summary").getByText(/Requires a configured Markdown vault/)).toBeInViewport({ ratio: 1 });
  await page.locator(".option-summary a").last().click();
  await expect(page.locator("#details-option-obsidian")).toBeInViewport();
});

test("the method overview and publication index link to the full records", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/methodology/");
  for (const id of ["qualification", "weights", "data-sources", "safety"]) {
    await page.locator(`.method-overview a[href="#${id}"]`).click();
    await expect(page.locator("#" + id)).toBeInViewport();
  }
  await page.goto("/changelog/");
  await expect(page.locator(".timeline > section").first()).toBeInViewport();
  await page.getByText("Jump to a publication").click();
  const link = page.getByRole("navigation", { name: "Publications" }).getByRole("link").last();
  const target = await link.getAttribute("href");
  await link.click();
  await expect(page.locator(target + " h2")).toBeInViewport();
});

test("every qualified placement is searchable by its full name, including shared names", async ({ page, request }) => {
  const placements = (await rankedTypes(request)).flatMap(type =>
    [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean).map(({ name, id }) => ({
      name, path: `/picks/${encodeURIComponent(type.id)}/#${encodeURIComponent("option-" + encodeURIComponent(id))}`
    })));
  await page.goto("/");
  const missing = await page.getByRole("searchbox").evaluate((field, entries) => entries.filter(({ name, path }) => {
    field.value = name;
    field.dispatchEvent(new Event("input"));
    return !Array.from(document.querySelectorAll("[data-finder-item]:not([hidden]) a"))
      .some(link => link.getAttribute("href") === path && link.querySelector("strong").textContent.startsWith(name));
  }), placements);
  expect(missing).toEqual([]);
});

test("domain filters group the catalog cleanly without writing localStorage and combine with search", async ({ page }) => {
  await page.goto("/");
  const beforeStorage = await page.evaluate(() => Object.keys(localStorage));
  await expect(page.locator("[data-domain-section]")).toHaveCount(9);
  await expect(page.locator("[data-domain-filters]")).toBeVisible();
  const totalRows = await page.locator("[data-catalog-row]").count();
  await page.locator('[data-domain-filter="developer-ai"]').click();
  await expect(page.locator('[data-domain-filter="developer-ai"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-domain-section]:visible")).toHaveCount(1);
  await expect(page.locator('[data-domain-section="developer-ai"]')).toBeVisible();
  await expect(page.locator("[data-catalog-row]:visible")).toHaveCount(9);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(beforeStorage);
  await page.getByRole("searchbox").fill("github");
  await expect(page.locator("[data-catalog-row]:visible")).toHaveCount(1);
  await expect(page.locator('[data-catalog-row][data-type-id="github"]')).toBeVisible();
  await page.locator(".active-filter [data-clear]").click();
  await expect(page.locator('[data-domain-filter=""]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-domain-section]:visible")).toHaveCount(9);
  await expect(page.locator("[data-catalog-row]:visible")).toHaveCount(totalRows);
});

test("2.0.0 3-card layout, At a Glance table, manual setup, and dated fallback banner stay honest across viewports", async ({ page }) => {
  const { rankings, winner, revision } = weatherFixture();
  const second = { ...winner, id: "rain", name: "Rain Gauge", score: 0.72, freshnessDays: 3, installCommand: "omarchy plugin add https://github.com/example/rain.git", repository: "https://github.com/example/rain",
    taskFit: { ...winner.taskFit, role: "substantial-secondary", evidenceStatus: "revalidated-non-material" } };
  const manualUrl = `https://github.com/example/storm/blob/${revision}/README.md`;
  const third = { ...winner, id: "storm", name: "Storm Root", score: 0.65, freshnessDays: 1, installCommand: null, repository: "https://github.com/example/storm",
    installation: { mode: "manual", instructionsUrl: manualUrl },
    taskFit: { ...winner.taskFit, installationMode: "manual", installationSource: { url: manualUrl, revision, path: "README.md", sha256: "f".repeat(64), evidence: "README.md lines 1-1:\nClone to plugins." } } };
  const v2 = {
    ...rankings,
    methodologyVersion: "2.0.0",
    week: "2026-W51",
    types: [{ id: "weather", name: "Weather", description: "Current conditions and forecasts", eligibleCount: 3, pendingCount: 1, winner: { ...winner, freshnessDays: 1 }, runnerUp: second, alternatives: [third] }]
  };
  const obs = availabilityFor(v2, {
    stateSchemaVersion: 2,
    generatedAt: "2026-10-28T05:00:00Z",
    plugins: [
      { id: winner.id, repo: winner.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: winner.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "needs-fixes", issues: ["qt612-unqualified-color"] } },
      { id: second.id, repo: second.repository, upstreamObservedCommit: revision, installAvailable: true, installCommand: second.installCommand, upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } },
      { id: third.id, repo: third.repository, upstreamObservedCommit: revision, repositoryLayout: "root-plugin", installAvailable: false, installCommand: "", manifestPath: "manifest.json", upstreamCheckStatus: "passed", omarchyCompat: { status: "ready" } }
    ]
  }, { now: new Date("2026-10-28T06:00:00Z"), minimumCatalogSize: 0 });
  const projected = withAvailability(v2, obs);
  await page.route("**/v2-three-pick-fixture/", (route) => route.fulfill({ contentType: "text/html", body: renderFixtureType(projected.types[0], projected) }));
  for (const width of [320, 375, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/v2-three-pick-fixture/");
    await expect(page.locator("[data-availability-fallback]")).toContainText("This week's first choice is currently unavailable.");
    await expect(page.locator("[data-availability-fallback]")).toContainText("Rain Gauge, ranked second this week");
    await expect(page.locator('.pick-card[data-option-rank="1"]')).toContainText("01 Leading reviewed option");
    await expect(page.locator('.pick-card[data-option-rank="1"] [data-install-copy]')).toHaveCount(0);
    await expect(page.locator('.pick-card[data-option-rank="2"]')).toContainText("02 Another reviewed option");
    await expect(page.locator('.pick-card[data-option-rank="2"] [data-install-copy]')).toHaveCount(1);
    await expect(page.locator('.pick-card[data-option-rank="3"]')).toContainText("03 Third reviewed option");
    await expect(page.locator('.pick-card[data-option-rank="3"] .manual-setup')).toBeVisible();
    await expect(page.locator('.pick-card[data-option-rank="3"] [data-install-copy]')).toHaveCount(0);
    const glance = page.getByRole("table", { name: /At a glance comparison/ });
    await expect(glance.getByRole("columnheader")).toHaveCount(4);
    await expect(page.locator(".glance-section .table-scroll")).toHaveAttribute("tabindex", "0");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `v2 3-pick at ${width}px`).toBe(true);
  }
});

test("featured showcase handles 0, 1, and multiple compatible categories with fixed fixtures", async ({ page }) => {
  const { rankings, winner } = weatherFixture();
  const avail = { status: "available", checkedAt: "2026-10-28T06:00:00Z", compatibility: { status: "ready" }, verificationCoverage: "snapshot-verified" };
  const unavail = { status: "unavailable", checkedAt: "2026-10-28T06:00:00Z", compatibility: { status: "needs-fixes" } };
  const mk = (id, name, st, extra = {}) => ({ ...winner, id, name, score: 0.7, metrics: { copies: 35, hearts: 7, stars: 8, views: 40 }, normalized: { freshness: 0.85 }, availability: st, ...extra });
  const base = { ...rankings, methodologyVersion: "2.0.0", currentAvailability: { generatedAt: "2026-10-28T06:00:00Z", catalogGeneratedAt: "2026-10-28T05:00:00Z", schemaVersion: 2 } };

  const zero = { ...base, types: [{ id: "weather", name: "Weather", description: "Weather", eligibleCount: 2, winner: mk("w1", "W1", avail), runnerUp: mk("w2", "W2", unavail) }] };
  const one = { ...base, types: [{ id: "weather", name: "Weather", description: "Weather", eligibleCount: 2, winner: mk("w1", "W1", avail), runnerUp: mk("w2", "W2", avail) }] };
  const multi = {
    ...base,
    types: [
      { id: "weather", name: "Weather", description: "Weather", eligibleCount: 2, winner: mk("w1", "W1", avail, { metrics: { copies: 400, hearts: 20, stars: 25, views: 900 } }), runnerUp: mk("w2", "W2", avail) },
      { id: "vpn", name: "VPN", description: "VPN", eligibleCount: 2, winner: mk("v1", "V1", avail, { metrics: { copies: 300, hearts: 18, stars: 20, views: 700 } }), runnerUp: mk("v2", "V2", avail) },
      { id: "ocr", name: "OCR", description: "OCR", eligibleCount: 1, winner: mk("o1", "O1", avail, { installation: { mode: "manual", instructionsUrl: "https://github.com/example/o1" } }), runnerUp: null },
      { id: "radio", name: "Radio", description: "Radio", eligibleCount: 1, winner: mk("r1", "R1", avail), runnerUp: null }
    ]
  };
  await page.route("**/featured-zero/", (r) => r.fulfill({ contentType: "text/html", body: renderFixtureHome(zero) }));
  await page.route("**/featured-one/", (r) => r.fulfill({ contentType: "text/html", body: renderFixtureHome(one) }));
  await page.route("**/featured-multi/", (r) => r.fulfill({ contentType: "text/html", body: renderFixtureHome(multi) }));

  await page.goto("/featured-zero/");
  await expect(page.locator(".showcase")).toHaveCount(0);
  await expect(page.locator("[data-suggested]")).toHaveCount(1);

  await page.goto("/featured-one/");
  await expect(page.locator(".showdown")).toHaveCount(1);
  await expect(page.locator(".support-wrap")).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/featured-multi/");
  await expect(page.locator(".showdown")).toHaveCount(2);
  await expect(page.locator(".support-wrap")).toHaveCount(2);
  await expect(page.locator("[data-hidden-gems]")).toBeVisible();
  expect(await page.locator("[data-gem]").count()).toBeGreaterThanOrEqual(2);
  for (const slot of [0, 1]) {
    await page.evaluate((idx) => { document.documentElement.dataset.featuredIndex = String(idx); }, slot);
    await expect(page.locator(`.showdown[data-slot="${slot}"]`)).toBeVisible();
    await expect(page.locator(`.support-wrap[data-slot="${slot}"]`)).toBeHidden();
  }
});
