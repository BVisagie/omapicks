const root = document.documentElement;
const themeButton = document.querySelector("[data-theme-toggle]");
const reduceMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const finePointerQuery = matchMedia("(pointer: fine)");
// One-shot effects (decode, radar) sample the preference at load; pointer effects read it live.
const reduceMotion = reduceMotionQuery.matches;

// Styles that depend on JavaScript (scroll reveals, tilt) key off this class so that without
// scripts every element simply renders in its final state.
root.classList.add("js");

// Glass tiles: the cursor position lights the border and spotlight; .tilt tiles lean toward it.
// Pointer events arrive faster than frames, so the layout read and the style writes are
// coalesced into one requestAnimationFrame per frame.
let pointerFrame = 0;
let pointerTarget = null;
function applyPointer() {
  pointerFrame = 0;
  const { tile, clientX, clientY } = pointerTarget;
  const rect = tile.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  tile.style.setProperty("--mx", `${x}px`);
  tile.style.setProperty("--my", `${y}px`);
  const lean = finePointerQuery.matches && !reduceMotionQuery.matches;
  if (lean && tile.classList.contains("tilt")) {
    tile.style.setProperty("--rx", `${((0.5 - y / rect.height) * 8).toFixed(2)}deg`);
    tile.style.setProperty("--ry", `${((x / rect.width - 0.5) * 8).toFixed(2)}deg`);
  }
  if (lean && tile.classList.contains("parallax")) {
    // The preview drifts a few pixels against the cursor.
    tile.style.setProperty("--px", ((x / rect.width - 0.5) * -2).toFixed(3));
    tile.style.setProperty("--py", ((y / rect.height - 0.5) * -2).toFixed(3));
  }
}

document.addEventListener("pointermove", (event) => {
  const tile = event.target.closest?.(".glass");
  if (!tile) return;
  pointerTarget = { tile, clientX: event.clientX, clientY: event.clientY };
  if (!pointerFrame) pointerFrame = requestAnimationFrame(applyPointer);
}, { passive: true });

document.addEventListener("pointerout", (event) => {
  const tile = event.target.closest?.(".glass");
  if (!tile || tile.contains(event.relatedTarget)) return;
  // A frame queued by the last move inside this tile must not re-apply the tilt after exit.
  if (pointerTarget?.tile === tile) {
    cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    pointerTarget = null;
  }
  for (const name of ["--rx", "--ry", "--px", "--py"]) tile.style.removeProperty(name);
});

// Numbers count up and sections reveal as they scroll into view; reduced motion shows final values.
function countUp(element) {
  const target = Number.parseFloat(element.dataset.count);
  if (!Number.isFinite(target)) return;
  const decimals = Number(element.dataset.decimals || 0);
  const suffix = element.dataset.suffix || "";
  const format = (value) => (decimals ? value.toFixed(decimals) : Math.round(value).toLocaleString("en-US")) + suffix;
  const final = format(target);
  if (reduceMotionQuery.matches) { element.textContent = final; return; }
  // Assistive tech reads the final number throughout; only the visible copy animates.
  const live = document.createElement("span");
  live.className = "visually-hidden";
  live.textContent = final;
  const visible = document.createElement("span");
  visible.setAttribute("aria-hidden", "true");
  visible.textContent = format(0);
  element.replaceChildren(live, visible);
  const start = performance.now();
  const tick = (now) => {
    const progress = Math.min(1, (now - start) / 1300);
    if (progress < 1) {
      visible.textContent = format(target * (1 - (1 - progress) ** 3));
      requestAnimationFrame(tick);
    } else {
      element.textContent = final;
    }
  };
  requestAnimationFrame(tick);
}

// Threshold 0: a tall target (the full catalog panel on a phone) can never reach a 15% ratio,
// so reveal as soon as its leading edge crosses the lower 6% of the viewport.
const revealObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add("is-in");
    for (const counter of entry.target.querySelectorAll("[data-count]")) countUp(counter);
    revealObserver.unobserve(entry.target);
  }
}, { threshold: 0, rootMargin: "0px 0px -6% 0px" }) : null;

for (const element of document.querySelectorAll(".reveal, [data-animate]")) {
  if (revealObserver) revealObserver.observe(element);
  else element.classList.add("is-in");
}

for (const notice of document.querySelectorAll("[data-snapshot-at]")) {
  const ageDays = Math.floor((Date.now() - Date.parse(notice.dataset.snapshotAt)) / 86_400_000);
  if (Number.isFinite(ageDays) && ageDays > 8) {
    notice.textContent = `This snapshot is ${ageDays} days old. These picks come from the last successful publication.`;
    notice.hidden = false;
  }
}

for (const notice of document.querySelectorAll("[data-availability-at]")) {
  const hours = Math.floor((Date.now() - Date.parse(notice.dataset.availabilityAt)) / 3_600_000);
  if (!Number.isFinite(hours) || hours < 0) continue;
  const days = Math.floor(hours / 24);
  notice.textContent = hours < 1 ? " (less than an hour ago)" : days > 0
    ? ` (${days} ${days === 1 ? "day" : "days"} ago)`
    : ` (${hours} ${hours === 1 ? "hour" : "hours"} ago)`;
}

function storedTheme() {
  try {
    return localStorage.getItem("omapicks-theme");
  } catch {
    return null;
  }
}

function setTheme(theme) {
  root.dataset.theme = theme;
  if (themeButton) {
    const next = theme === "dark" ? "light" : "dark";
    themeButton.setAttribute("aria-label", `Switch to ${next} theme`);
    themeButton.setAttribute("aria-pressed", String(theme === "dark"));
  }
}

setTheme(
  root.dataset.theme === "light" || root.dataset.theme === "dark"
    ? root.dataset.theme
    : storedTheme() || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
);

if (themeButton) themeButton.hidden = false;
themeButton?.addEventListener("click", () => {
  const theme = root.dataset.theme === "dark" ? "light" : "dark";
  setTheme(theme);
  try {
    localStorage.setItem("omapicks-theme", theme);
  } catch {
    // The selected theme still applies when storage is unavailable.
  }
});

const filter = document.querySelector("[data-pick-filter]");
const catalogRows = [...document.querySelectorAll("[data-catalog-row]")];
const finderItems = [...document.querySelectorAll("[data-finder-item]")];
const finderResults = document.querySelector("[data-finder-results]");
const filterStatus = document.querySelector("[data-filter-status]");
const filterEmpty = document.querySelector("[data-filter-empty]");
const finderEmpty = document.querySelector("[data-finder-empty]");
const catalogHead = document.querySelector("[data-catalog-head]");

const queryLabel = document.querySelector("[data-query]");
const clearSearch = document.querySelector(".finder-command [data-clear]");
const fold = value => (value ?? "").toLowerCase().replace(/[\s-]+/g, "");
// Both lists start in category order. Keep the original pairs when sorting the finder.
const records = finderItems.map((item, index) => {
  const link = item.querySelector("a");
  return { item, link, row: catalogRows[index], title: fold(link.querySelector("span").textContent), ...JSON.parse(item.dataset.search) };
});

function applyFilter() {
  const text = filter.value.trim();
  const query = fold(text);
  const hits = [];
  for (const { item, link, row, title, aliases, choices, task } of records) {
    const matches = query ? choices.filter(c => fold(c.name).includes(query) || fold(c.author).includes(query)) : [];
    const exact = c => fold(c.name) === query;
    const rank = title === query ? 0 : matches.some(exact) ? 1 : title.startsWith(query) ? 2
      : aliases.some(alias => fold(alias).includes(query)) ? 3 : matches.length ? 4
      : title.includes(query) || fold(task).includes(query) ? 5 : null;
    row.hidden = rank === null;
    item.hidden = query ? row.hidden : !item.hasAttribute("data-suggested");
    item.replaceChildren(link);
    if (item.hidden) continue;
    // Keep an exact category first. Otherwise take people straight to the matching choice.
    if (matches.length) {
      matches.sort((a, b) => Number(exact(b)) - Number(exact(a)));
      const links = matches.map(choice => {
        const match = link.cloneNode(true);
        match.setAttribute("href", link.pathname + "#" + encodeURIComponent(choice.target));
        match.querySelector("strong").textContent = choice.name + choice.status;
        return match;
      });
      const category = link.cloneNode(true);
      category.querySelector("strong").textContent = "View category";
      item.replaceChildren(...(rank === 0 ? [category, ...links] : [...links, category]));
    }
    hits.push({ item, rank });
  }
  hits.sort((a, b) => a.rank - b.rank);
  finderResults.prepend(...(query ? hits.map(hit => hit.item) : finderItems));
  finderResults.scrollTop = 0;
  const count = hits.length;
  const total = records.length;
  filterStatus.textContent = `${count}/${total}`;
  filterStatus.setAttribute("aria-label", `${count} of ${total} ${query ? "matching" : "suggested"} categories`);
  filterEmpty.hidden = finderEmpty.hidden = !query || count > 0;
  catalogHead.hidden = !filterEmpty.hidden;
  finderResults.setAttribute("aria-label", query ? "Matching categories" : "Suggested categories");
  queryLabel.textContent = `${count} of ${total} categories match “${text}”`;
  queryLabel.parentElement.hidden = !query;
  clearSearch.hidden = !filter.value;
}

const visibleFinderLinks = () => [...finderResults.querySelectorAll("li:not([hidden]) a")];

if (filter) {
  filter.parentElement.hidden = false;
  applyFilter();
  window.addEventListener("pageshow", applyFilter);
  if (location.hash === "#finder") filter.focus();
  for (const button of document.querySelectorAll("[data-clear]")) {
    button.addEventListener("click", () => {
      filter.value = "";
      applyFilter();
      (button === clearSearch ? filter : document.querySelector("#catalog button")).focus();
    });
  }
  filter.addEventListener("input", applyFilter);
  filter.addEventListener("search", applyFilter);
  filter.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      const first = visibleFinderLinks()[0];
      if (first) { event.preventDefault(); first.focus(); }
      return;
    }
    if (event.key !== "Enter") return;
    const first = visibleFinderLinks()[0];
    if (!first?.href) return;
    event.preventDefault();
    window.location.assign(first.href);
  });
}

// Arrow keys move focus through the visible results; typing returns to the search box.
finderResults?.addEventListener("keydown", (event) => {
  const links = visibleFinderLinks();
  const index = links.indexOf(document.activeElement);
  if (index < 0) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
    else if (event.key === "ArrowUp") filter?.focus();
  } else if (filter && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    // The character was aimed at the search box: move focus there and keep the keystroke.
    event.preventDefault();
    filter.focus();
    filter.value += event.key;
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  }
});

// Palette: the hero finder itself moves into a dialog overlay, so there is one input and one
// list whether it is used inline or as a command palette. Triggers are hidden without scripts.
const finder = document.querySelector(".hero-finder");
const palette = document.querySelector("[data-palette]");
const closeButton = finder?.querySelector("[data-palette-close]");
const paletteSlot = palette?.querySelector("[data-palette-slot]");
const finderHint = finder?.querySelector("[data-finder-hint]");
let finderPlaceholder = null;
let paletteReturnFocus = null;
let inertWhilePaletteOpen = [];

// Everything outside the dialog becomes inert while it is open, so aria-modal is backed by the
// accessibility tree and not only by the Tab loop below.
function backgroundBranches() {
  const branches = [];
  for (let node = palette; node && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement.children) if (sibling !== node) branches.push(sibling);
  }
  return branches.filter((node) => !node.hasAttribute("inert"));
}

function openPalette() {
  if (!palette || !finder || !palette.hidden) return;
  paletteReturnFocus = document.activeElement;
  finderPlaceholder = document.createComment("finder");
  finder.replaceWith(finderPlaceholder);
  paletteSlot.append(finder);
  finder.classList.add("is-palette");
  closeButton.hidden = finderHint.hidden = false;
  inertWhilePaletteOpen = backgroundBranches();
  for (const node of inertWhilePaletteOpen) node.setAttribute("inert", "");
  palette.hidden = false;
  document.body.style.overflow = "hidden";
  filter?.focus();
  filter?.select();
}

function closePalette() {
  if (!palette || palette.hidden) return;
  palette.hidden = true;
  document.body.style.overflow = "";
  for (const node of inertWhilePaletteOpen) node.removeAttribute("inert");
  inertWhilePaletteOpen = [];
  finder.classList.remove("is-palette");
  closeButton.hidden = finderHint.hidden = true;
  finderPlaceholder?.replaceWith(finder);
  finderPlaceholder = null;
  paletteReturnFocus?.focus?.();
}

if (palette && finder && filter) {
  for (const trigger of document.querySelectorAll("[data-open-palette]")) {
    trigger.hidden = false;
    trigger.addEventListener("click", openPalette);
  }
  for (const button of document.querySelectorAll("[data-palette-close]")) button.addEventListener("click", closePalette);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !palette.hidden) { event.preventDefault(); closePalette(); return; }
    if ((event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey)) { event.preventDefault(); openPalette(); }
    else if (event.key === "Tab" && !palette.hidden) {
      const stops = [filter, clearSearch, ...visibleFinderLinks(), closeButton].filter(node => !node.hidden);
      const index = stops.indexOf(document.activeElement);
      const step = index + (event.shiftKey ? -1 : 1);
      const next = stops[((step % stops.length) + stops.length) % stops.length];
      if (next) { event.preventDefault(); next.focus(); }
    }
  });
}

// Decode headline: the server renders the final text; the effect is transient and aria-hidden,
// and the plain heading is restored as soon as it finishes.
const heroHeading = document.querySelector(".hero h1");
if (heroHeading && !reduceMotion && heroHeading.children.length === 0) {
  const text = heroHeading.textContent;
  const live = document.createElement("span");
  live.className = "visually-hidden";
  live.textContent = text;
  const scramble = document.createElement("span");
  scramble.className = "decode";
  scramble.setAttribute("aria-hidden", "true");
  scramble.textContent = text;
  heroHeading.replaceChildren(live, scramble);
  const glyphs = "▒░█/\\|_-=+<>*#01{}[]";
  const start = performance.now();
  let frame = 0;
  const tick = (now) => {
    const progress = Math.min(1, (now - start) / 950);
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
      const threshold = (i / text.length) * 0.8 + 0.12;
      out += text[i] === " " || progress >= threshold ? text[i]
        : (frame % 2 === 0 || i % 3 === 0) ? glyphs[Math.floor(Math.random() * glyphs.length)] : scramble.textContent[i] || text[i];
    }
    scramble.textContent = out;
    frame += 1;
    if (progress < 1) requestAnimationFrame(tick);
    else heroHeading.textContent = text;
  };
  requestAnimationFrame(tick);
}

// Radar: one node per category, read from the finder list already in the page. Four
// counter-rotating rings and a sweep; hover reads the leading option, click opens the category.
const radarPanel = document.querySelector("[data-radar]");
const radarCanvas = radarPanel?.querySelector("canvas");
const radarContext = radarCanvas?.getContext?.("2d") ?? null;
if (radarPanel && radarCanvas && radarContext && finderItems.length) {
  const ctx = radarContext;
  const categoryOut = radarPanel.querySelector("[data-radar-category]");
  const pickOut = radarPanel.querySelector("[data-radar-pick]");
  const entries = finderItems.map((item) => ({
    name: item.querySelector("span")?.textContent.trim() ?? "",
    pick: item.querySelector("strong")?.textContent.trim() ?? "",
    href: item.querySelector("a")?.getAttribute("href") ?? ""
  }));
  const rings = [{ r: 0.34, n: 10, w: 0.06 }, { r: 0.54, n: 14, w: -0.04 }, { r: 0.74, n: 18, w: 0.03 }, { r: 0.94, n: 999, w: -0.02 }];
  const nodes = [];
  let k = 0;
  rings.forEach((ring, ringIndex) => {
    const count = ring.n === 999 ? entries.length - k : Math.min(ring.n, entries.length - k);
    for (let i = 0; i < count; i += 1, k += 1) {
      nodes.push({ ...entries[k], ring: ringIndex, base: (i / count) * Math.PI * 2 + ringIndex * 0.37, x: 0, y: 0 });
    }
  });
  let size = 0;
  let pointer = null;
  let hovered = null;
  let sweep = 0;
  let last = performance.now();
  let raf = 0;
  let running = false;
  // The radar keeps its own query and learns of preference changes only from its change events.
  // In Chromium, reading `matches` refreshes a query list's cached state, so a read between a
  // preference change and its change event (each animation frame read the shared list, as pointer
  // effects still do) swallows that event, and the sweep kept running under reduced motion.
  const stillQuery = matchMedia("(prefers-reduced-motion: reduce)");
  let still = stillQuery.matches;
  let colors = {};
  const css = () => getComputedStyle(root);
  const readColors = () => {
    const style = css();
    colors = { accent: style.getPropertyValue("--accent").trim(), ink: style.getPropertyValue("--ink").trim(), line: style.getPropertyValue("--line").trim(), mono: style.getPropertyValue("--mono") };
  };
  const rgba = (hex, alpha) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  };
  // The node under a canvas point, from the positions of the last drawn frame. Shared by the hover
  // readout and by clicks, because a tap on a touch screen arrives without any preceding pointermove.
  function nodeAt(x, y) {
    let best = null;
    let bestDistance = 24;
    for (const node of nodes) {
      const distance = Math.hypot(x - node.x, y - node.y);
      if (distance < bestDistance) { bestDistance = distance; best = node; }
    }
    return best;
  }
  function draw(time) {
    if (!size) return;
    const c = size / 2;
    const R = c - 12;
    ctx.clearRect(0, 0, size, size);
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.line;
    for (const ring of rings) { ctx.beginPath(); ctx.arc(c, c, R * ring.r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(c - R, c); ctx.lineTo(c + R, c); ctx.moveTo(c, c - R); ctx.lineTo(c, c + R); ctx.stroke();
    if (typeof ctx.createConicGradient === "function") {
      const gradient = ctx.createConicGradient(sweep - 1.1, c, c);
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(0.175, rgba(colors.accent, 0.28));
      gradient.addColorStop(0.176, "rgba(0,0,0,0)");
      gradient.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gradient;
      ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = rgba(colors.accent, 0.9);
    ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(c + Math.cos(sweep) * R, c + Math.sin(sweep) * R); ctx.stroke();
    for (const node of nodes) {
      const ring = rings[node.ring];
      const angle = node.base + (still ? 0 : time * ring.w);
      node.x = c + Math.cos(angle) * R * ring.r;
      node.y = c + Math.sin(angle) * R * ring.r;
      const behind = (((sweep - angle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const glow = behind < 1.1 ? 1 - behind / 1.1 : 0;
      if (glow > 0) {
        ctx.fillStyle = rgba(colors.accent, glow * 0.22);
        ctx.beginPath(); ctx.arc(node.x, node.y, 3 + glow * 6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = rgba(colors.accent, 0.42 + glow * 0.58);
      ctx.beginPath(); ctx.arc(node.x, node.y, 2 + glow * 1.4, 0, Math.PI * 2); ctx.fill();
    }
    const nearest = pointer ? nodeAt(pointer.x, pointer.y) : null;
    if (nearest) {
      ctx.strokeStyle = rgba(colors.accent, 0.9);
      ctx.beginPath(); ctx.arc(nearest.x, nearest.y, 8, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = rgba(colors.accent, 0.5);
      ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(nearest.x, nearest.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = colors.ink;
      ctx.font = `600 11px ${colors.mono}`;
      ctx.textAlign = nearest.x > c ? "right" : "left";
      ctx.fillText(nearest.name.toLowerCase(), nearest.x + (nearest.x > c ? -12 : 12), nearest.y + 4);
    }
    if (nearest !== hovered) {
      hovered = nearest;
      if (categoryOut) categoryOut.textContent = nearest ? nearest.name.toLowerCase() : "hover a node";
      if (pickOut) pickOut.textContent = nearest ? `→ ${nearest.pick}` : "—";
      radarCanvas.style.cursor = nearest ? "pointer" : "crosshair";
    }
  }
  function frame(now) {
    if (!running) return;
    sweep += Math.min(0.05, (now - last) / 1000) * 0.85;
    last = now;
    draw(now / 1000);
    raf = requestAnimationFrame(frame);
  }
  // The loop only runs while the canvas has a size (it is display:none on phones), is on screen
  // and the document is visible.
  let onScreen = true;
  const shouldRun = () => size > 0 && onScreen && !document.hidden && !still;
  const stop = () => { running = false; cancelAnimationFrame(raf); };
  const start = () => {
    if (!shouldRun()) { stop(); return; }
    if (running) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  function resize() {
    const rect = radarCanvas.getBoundingClientRect();
    size = rect.width;
    if (!size) { stop(); return; }
    const dpr = Math.min(devicePixelRatio || 1, 2);
    radarCanvas.width = Math.round(size * dpr);
    radarCanvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(performance.now() / 1000);
    start();
  }
  radarCanvas.addEventListener("pointermove", (event) => {
    const rect = radarCanvas.getBoundingClientRect();
    pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (still) draw(0);
  });
  radarCanvas.addEventListener("pointerleave", () => { pointer = null; if (still) draw(0); });
  // A preference change after load stops the sweep on one static frame, or restarts it.
  stillQuery.addEventListener("change", (event) => { still = event.matches; if (still) { stop(); draw(0); } else start(); });
  radarCanvas.addEventListener("click", (event) => {
    const rect = radarCanvas.getBoundingClientRect();
    const target = nodeAt(event.clientX - rect.left, event.clientY - rect.top) ?? hovered;
    if (target?.href) window.location.assign(target.href);
  });
  document.addEventListener("visibilitychange", start);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; start(); }).observe(radarPanel);
  }
  if (themeButton) themeButton.hidden = false;
themeButton?.addEventListener("click", () => { readColors(); if (still) draw(0); });
  radarPanel.hidden = false;
  readColors();
  new ResizeObserver(resize).observe(radarCanvas);
  resize();
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Some browsers expose Clipboard API but deny writes. Try the selection fallback.
    }
  }
  const area = document.createElement("textarea");
  const activeElement = document.activeElement;
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    area.remove();
    activeElement?.focus();
  }
  if (!copied) throw new Error("Copy failed");
}

for (const button of document.querySelectorAll("[data-copy-link]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const status = button.closest(".share-links")?.querySelector("[data-share-status]");
    if (status) status.textContent = "";
    try {
      await copyText(button.dataset.copyLink);
      if (status) status.textContent = "Link copied.";
    } catch {
      if (status) status.textContent = "Could not copy the link. Copy the address from your browser or use Email.";
    }
  });
}

for (const button of document.querySelectorAll("[data-share-url]")) {
  if (typeof navigator.share !== "function") continue;
  button.hidden = false;
  button.addEventListener("click", async () => {
    const status = button.closest(".share-links")?.querySelector("[data-share-status]");
    if (status) status.textContent = "";
    try {
      await navigator.share({ title: "OmaPicks", text: button.dataset.shareText, url: button.dataset.shareUrl });
    } catch (error) {
      if (error.name !== "AbortError" && status) status.textContent = "Could not open sharing. Use Copy link or Email.";
    }
  });
}

for (const button of document.querySelectorAll("[data-copy-command]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const source = button.parentElement.querySelector("code, a");
    const status = button.nextElementSibling;
    status.textContent = "";
    try {
      await copyText(source.textContent);
      status.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = "Could not copy. Use your device’s Copy action on the selected text.";
    }
  });
}
