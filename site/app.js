const qs = (sel, el = document) => el.querySelector(sel);
const qsa = (sel, el = document) => [...el.querySelectorAll(sel)];
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const root = document.documentElement;
const themeButtons = qsa("[data-theme-toggle]");
function applyTheme(theme) {
  root.dataset.theme = theme;
  for (const button of themeButtons) {
    button.hidden = false;
    button.setAttribute("aria-label", "Switch to " + (theme === "dark" ? "light" : "dark") + " theme");
  }
}
function carryTheme(scope = document) {
  const theme = new URL(location.href).searchParams.get("theme");
  if (!["light", "dark"].includes(theme)) return;
  for (const link of qsa('a[href^="/"]', scope)) {
    const url = new URL(link.href);
    if (url.origin !== location.origin || !url.pathname.endsWith("/")) continue;
    url.searchParams.set("theme", theme);
    link.href = url.pathname + url.search + url.hash;
  }
}
applyTheme(root.dataset.theme);
carryTheme();
for (const button of themeButtons)
  button.onclick = () => {
    const next = root.dataset.theme === "light" ? "dark" : "light";
    const url = new URL(location.href);
    url.searchParams.set("theme", next);
    history.replaceState(history.state, "", url);
    applyTheme(next);
    carryTheme();
  };
for (const dialog of qsa("dialog")) {
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("a, [data-close]")) dialog.close();
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
      dialog.close();
  });
}
for (const button of qsa("[data-open]")) {
  button.hidden = false;
  button.onclick = () => document.getElementById(button.dataset.open).showModal();
}
for (const link of qsa("[data-image]")) {
  link.onclick = (e) => {
    if (e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const dialog = qs("#photo");
    const img = qs("img", dialog) || new Image();
    qs("p", dialog).before(img);
    img.src = link.href;
    img.alt = qs("img", link).alt;
    qs("h2", dialog).textContent = link.getAttribute("aria-label").replace(/^Enlarge /, "");
    qs("p", dialog).textContent =
      link.dataset.image || qs(".purpose, a:not(.preview) span", link.closest("article"))?.textContent || "";
    dialog.showModal();
  };
}

const gallery = qsa("#gallery article");
if (gallery.length) {
  const compact = matchMedia("(max-width:700px)");
  let first = 0;
  function show(step = 0) {
    const count = compact.matches ? 1 : 3;
    const pages = Math.ceil(gallery.length / count);
    const page = (Math.floor(first / count) + step + pages) % pages;
    first = page * count;
    gallery.forEach((card, i) => (card.hidden = i < first || i >= first + count));
    qs(".carousel").hidden = pages === 1;
    qs(".carousel .count").textContent = page + 1 + " / " + pages;
  }
  for (const button of qsa("[data-slide]")) button.onclick = () => show(Number(button.dataset.slide));
  compact.addEventListener("change", () => show());
  show();
}

// Home already contains the index. Other pages load the same public fields on demand.
const rows = qsa("[data-catalog-row]");
let records = rows.map((row) => JSON.parse(row.dataset.record));
let match = records.length ? createSearch(records) : null;
const categoryIcons = qs("#category-icons").content;
const finder = qs("#search");
const input = qs("#pick-filter");
const hits = qs("#finder-results");
let active = -1;
function find() {
  if (!match) return;
  active = -1;
  const typed = !!input.value.trim();
  const results = typed ? match(input.value) : [];
  const list = results.length ? results : records.filter((t) => t.suggested).map((t) => ({ t, picks: [] }));
  qs("[data-empty]").hidden = !input.value;
  qs(".matches").textContent = results.length
    ? results.length + " matching " + (results.length === 1 ? "category" : "categories")
    : typed
      ? list.length ? "No matches. Try one of these tasks" : "No matches"
      : list.length ? "Suggested tasks" : "Search all tasks by name, plugin or author";
  hits.classList.toggle("fallback", typed && !results.length);
  hits.replaceChildren();
  function link(t, label, meta, p) {
    const a = qs("#result").content.firstElementChild.cloneNode(true);
    a.href = "/picks/" + encodeURIComponent(t.id) + "/" + (p ? "#" + p.target : "");
    if (!p) {
      const symbol = Array.from(categoryIcons.children).find((node) => node.dataset.symbol === t.symbol);
      if (symbol) qs(".miniIcon", a).replaceChildren(symbol.firstElementChild.cloneNode(true));
    }
    qs("b", a).textContent = label;
    qs("small", a).textContent = meta;
    return a;
  }
  for (const { t, picks, priority, exact, approximate, context } of list) {
    const spotify = results.length && /spotify/i.test(input.value);
    const controls = spotify && t.id === "music";
    const note = context || (approximate ? "Close match" : priority === 11 ? "Related task" : "Category");
    const category = link(
      t,
      controls ? "Control Spotify playback via MPRIS" : t.title,
      spotify && t.noSpotifyClient
        ? "Broader category · No Spotify client qualifies"
        : (controls ? t.title : note) + " · " + t.status
    );
    if (t.caution) qs("small", category).classList.add("warn");
    const options = picks
      .sort((a, b) => Number(b === exact) - Number(a === exact))
      .map(({ p }) =>
        link(t, p.name, [approximate ? "Close plugin match" : "Plugin", t.title, p.author, p.state].join(" · "), p)
      );
    options.forEach((option, i) => {
      if (picks[i].p.blocked) qs("small", option).classList.add("warn");
    });
    if ([1, 5, 9].includes(priority)) hits.append(...options, category);
    else hits.append(category, ...options);
  }
  hits.scrollTop = 0;
  carryTheme(hits);
}
async function openSearch() {
  if (qs("dialog[open]")) return;
  input.value = "";
  finder.showModal();
  if (!match) {
    qs(".matches").textContent = "Loading tasks…";
    try {
      const response = await fetch("/assets/catalog.json");
      if (!response.ok) throw new Error();
      records = await response.json();
      match = createSearch(records);
    } catch {
      qs(".matches").textContent = "Search is unavailable.";
      const link = element("a", "Browse all categories");
      link.href = "/#catalog";
      hits.replaceChildren(link);
      carryTheme(hits);
      return;
    }
  }
  find();
}
for (const button of qsa("[data-open-palette]")) {
  button.hidden = false;
  button.onclick = (e) => {
    e.preventDefault();
    openSearch();
  };
  if (/Mac|iPhone|iPad/.test(navigator.platform)) qs("kbd", button).textContent = "⌘ K";
}
input.oninput = find;
qs("[data-empty]").onclick = () => {
  input.value = "";
  find();
  input.focus();
};
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (finder.open) finder.close();
    else openSearch();
  }
  if (!finder.open || e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    finder.close();
    return;
  }
  const links = qsa("a", hits);
  if (!links.length) return;
  if (e.key === "Enter" && e.target === input) {
    e.preventDefault();
    if (!hits.classList.contains("fallback") || active >= 0) links[Math.max(0, active)].click();
  }
  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    if (e.target.closest("a")) active = links.indexOf(e.target.closest("a"));
    if (active < 0 && e.key === "ArrowUp") active = 0;
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length;
    links.forEach((a, i) => a.classList.toggle("active", i === active));
    input.focus({ preventScroll: true });
    links[active].scrollIntoView({ block: "nearest" });
    qs(".matches").textContent =
      links[active].innerText.replaceAll("\n", " · ") + " · " + (active + 1) + " of " + links.length;
  }
});

if (qs("#catalog")) {
  const filter = qs("#filter");
  const group = qs("#groupChoice");
  const report = qs(".report");
  const scopes = qsa("[data-scope]");
  const defaultScope = scopes.length ? "setup" : "all";
  let scope = defaultScope;
  const byId = new Map(rows.map((row) => [row.dataset.typeId, row]));
  const labels = new Map(rows.map((row) => [row.dataset.typeId, qs(".match", row).textContent]));
  qs(".filters").hidden = report.hidden = false;
  function update(scroll = true) {
    const searching = Boolean(filter.value.trim());
    const all = searching || scope === "all";
    const results = (match ? match(filter.value) : []).filter(({ t }) => all || t.setupCount);
    for (const button of scopes) {
      button.disabled = searching;
      button.setAttribute("aria-pressed", String(button.dataset.scope === (all ? "all" : "setup")));
    }
    for (const option of group.options) {
      const count = results.filter(({ t }) => !option.value || option.value === t.group).length;
      option.textContent = option.dataset.label + " (" + count + ")";
    }
    const shown = results.filter(({ t }) => !group.value || t.group === group.value);
    for (const b of qsa(".groups button")) b.setAttribute("aria-pressed", String(group.value === b.dataset.group));
    qs("[data-clear]").hidden = !filter.value;
    qs("[role=status]", report).textContent = shown.length + (shown.length === 1 ? " category" : " categories") +
      (searching && scopes.length ? " · Searching all tasks" : "");
    const reset = qs("button", report);
    reset.hidden = shown.length === results.length;
    reset.textContent = searching
      ? results.length + " results in all categories"
      : "Show all " + results.length + " categories";
    qs("#results .blank").hidden = !!shown.length;
    rows.forEach((row) => (row.hidden = true));
    for (const { t, picks, context, approximate } of shown) {
      const row = byId.get(t.id);
      row.hidden = false;
      qs(".match", row).textContent =
        (approximate ? "Close match · " : "") +
        (t.noSpotifyClient && /spotify/i.test(filter.value)
          ? "No qualified Spotify client"
          : context || picks.map(({ p }) => p.name + " · " + p.author).join(", ") || labels.get(t.id));
      qs(".catalog").append(row);
    }
    if (
      scroll &&
      getComputedStyle(qs(".filters")).position === "sticky" &&
      qs(".filters").getBoundingClientRect().top <= qs(".site-header").getBoundingClientRect().bottom + 1
    )
      qs("#results").scrollIntoView();
  }
  for (const button of scopes)
    button.onclick = () => {
      scope = button.dataset.scope;
      update();
    };
  for (const button of qsa("[data-group]"))
    button.onclick = () => {
      group.value = button.dataset.group;
      update();
    };
  group.onchange = filter.oninput = () => update();
  for (const button of qsa("[data-clear],[data-reset]"))
    button.onclick = () => {
      if (button.hasAttribute("data-reset")) {
        group.value = "";
        scope = defaultScope;
      }
      filter.value = "";
      filter.focus();
      update();
    };
  update(false);
}

const pair = qs("#pair");
if (pair) {
  const cards = qsa("[data-comparison]");
  const data = cards.map((card) => JSON.parse(card.dataset.comparison));
  const selectors = qsa("[data-side]");
  function compare() {
    const indexes = selectors.length ? selectors.map((s) => Number(s.value)) : [0, 1];
    selectors.forEach((s, i) => {
      qs(".pickerLabel", s.parentElement).textContent = s.selectedOptions[0].textContent;
      for (const option of s.options) option.disabled = Number(option.value) === indexes[1 - i];
    });
    const body = qs(".pairBody");
    body.replaceChildren();
    const [left, right] = indexes.map((i) => data[i]);
    left.forEach((item, i) => {
      const other = right[i];
      if (qs("#different").checked && item.value === other.value && !item.warn && !other.warn) return;
      const row = element("div", null, "pairRow");
      const cells = element("div", null, "two");
      for (const cell of [item, other]) cells.append(element("div", cell.value, cell.warn ? "warn" : ""));
      row.append(element("h3", item.label), cells);
      body.append(row);
    });
    const jump = element("div", null, "two jump");
    for (const i of indexes) {
      const a = element("a", "View #" + (i + 1) + " →", "link");
      a.href = "#" + cards[i].id;
      jump.append(a);
    }
    body.append(jump);
    pair.scrollTop = 0;
  }
  pair.onchange = compare;
  compare();
}

function followFragment() {
  const target = document.getElementById(location.hash.slice(1));
  if (target?.matches("details")) target.open = true;
  if (target?.id === "finder") openSearch();
  if (qs("#catalog")) {
    const browse = location.hash === "#catalog";
    qs(".skip-link").href = browse ? "#catalog" : "#main";
    for (const link of qsa('a[href*="#catalog"]')) {
      if (browse) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
    if (browse) qs("#catalog").focus({ preventScroll: true });
  }
}
// A second visit to the same option doesn't fire hashchange.
for (const link of qsa('.glance-table a[href^="#details-"]')) {
  link.addEventListener("click", (event) => {
    if (link.hash === location.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      followFragment();
    }
  });
}
window.addEventListener("hashchange", followFragment);
followFragment();

// Align each row without stretching neighbouring cards when a disclosure opens.
function sizeCards() {
  const groups = qsa(".options:not(.n1)");
  if (!groups.length) return;
  for (const el of qsa(".option [data-aligned]")) {
    el.style.minHeight = "";
    delete el.dataset.aligned;
  }
  const frames = [];
  for (const group of groups) {
    const count = getComputedStyle(group).gridTemplateColumns.split(" ").length;
    if (count < 2) continue;
    const cards = Array.from(group.children);
    for (let i = 0; i < cards.length - 1; i += count) {
      const row = cards.slice(i, i + count);
      for (const selector of [".topline", ".name", ".use"]) {
        const cells = row.map((c) => c.querySelector(selector));
        frames.push([cells, Math.max(...cells.map((e) => e.getBoundingClientRect().height))]);
      }
    }
  }
  for (const [cells, height] of frames)
    for (const e of cells) {
      e.dataset.aligned = "";
      e.style.minHeight = height + "px";
    }
}
window.addEventListener("resize", sizeCards);
document.fonts.ready.then(sizeCards);
for (const notice of qsa("[data-snapshot-at]")) {
  const ageDays = Math.floor((Date.now() - Date.parse(notice.dataset.snapshotAt)) / 86_400_000);
  if (Number.isFinite(ageDays) && ageDays > 8) {
    notice.textContent = `This snapshot is ${ageDays} days old. These picks come from the last successful publication.`;
    notice.hidden = false;
  }
}

for (const notice of qsa("[data-availability-at]")) {
  const hours = Math.floor((Date.now() - Date.parse(notice.dataset.availabilityAt)) / 3_600_000);
  if (!Number.isFinite(hours) || hours < 0) continue;
  const days = Math.floor(hours / 24);
  notice.textContent =
    hours < 1
      ? " (less than an hour ago)"
      : days > 0
        ? ` (${days} ${days === 1 ? "day" : "days"} ago)`
        : ` (${hours} ${hours === 1 ? "hour" : "hours"} ago)`;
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
      if (error.name !== "AbortError" && status)
        status.textContent = "Could not open sharing. Use Copy link or Email.";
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
