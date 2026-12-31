import { icon, sprite } from "./icons.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { METHODOLOGY, changesBetween, removalSentence, scoreLeader, snapshotMethodology, verificationCoverage, verificationCredit } from "./rank.mjs";
import { canShowInstallControl, candidateInstallMode, compatibilityIssueLabel } from "./compatibility.mjs";
import { assertTaskQualifiedSnapshot } from "./task-fit.mjs";
import { renderSocialImage } from "./social.mjs";
import { migrationsForSnapshot } from "./category-migrations.mjs";
import { historyPublications, publicationAnchor } from "./publication-history.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const ORIGIN = "https://omapicks.com";
const DISCOVERY = JSON.parse(readFileSync(new URL("../site/discovery.json", import.meta.url), "utf8"));
const DOMAINS = DISCOVERY.domains ?? [];
const DOMAIN_BY_TYPE = new Map(DOMAINS.flatMap((domain) => domain.types.map((id) => [id, domain])));
const OTHER_DOMAIN = Object.freeze({ id: "other", title: "Other categories", description: "", types: [] });
const SIGNAL_METRICS = ["copies", "hearts", "stars", "views", "copyViewRatio", "freshness"];
const VERIFICATION_POLICY_URL = "https://github.com/omacom/omarchy-plugin-marketplace/blob/main/VERIFICATION.md";
const FUNCTION_ROUTES = {
  version: 1,
  include: ["/*"],
  exclude: [
    "/assets/*",
    "/og/*",
    "/badges/*",
    "/feed.xml",
    "/sitemap.xml",
    "/rankings.json",
    "/robots.txt",
    "/site.webmanifest",
    "/favicon.ico",
    "/apple-touch-icon.png"
  ]
};
// Site theme colours, mirrored from the tokens in site/styles.css (theme-color, manifest).
export const PALETTE = Object.freeze({
  bg: "#0b0e16",
  lightBg: "#f8f6f0",
  ink: "#edf0ff",
  muted: "#a9b5ce",
  accent: "#86e3cf"
});
// Badges are dated artifacts embedded in third-party READMEs and served immutable for a year,
// so their colours are pinned here and never follow the site theme. A redesign would ship
// under a new /badges/ path rather than changing bytes behind existing URLs.
export const BADGE_PALETTE = Object.freeze({
  bg: "#1a1b26",
  ink: "#c0caf5",
  accent: "#8bd5ca"
});
const SOCIAL_IMAGE = Object.freeze({
  url: "/og/terminal.jpg",
  type: "image/jpeg",
  width: 1200,
  height: 630
});
const MANIFEST_ICONS = Object.freeze([
  { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/assets/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
]);

// Content-hashed names let styles.css and app.js be cached immutably: a changed file gets a new
// URL, so a returning visitor can never run stale CSS/JS against freshly revalidated HTML.
let assetUrlCache = null;
function assetUrls() {
  if (assetUrlCache) return assetUrlCache;
  const digest = (file) =>
    createHash("sha256").update(readFileSync(path.join(ROOT, "site", file))).digest("hex").slice(0, 10);
  assetUrlCache = Object.freeze({
    styles: `/assets/styles-${digest("styles.css")}.css`,
    search: `/assets/search-${digest("search.js")}.js`,
    app: `/assets/app-${digest("app.js")}.js`
  });
  return assetUrlCache;
}

function iconLinks() {
  return `<link rel="icon" href="/assets/icon.svg" type="image/svg+xml" sizes="any">
  <link rel="icon" href="/assets/icon-192.png" type="image/png" sizes="192x192">
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">`;
}

// Category images are redrawn every refresh, so the week is part of the URL: /og/* is cached
// for a day, and a stable name would keep showing last week's picks beside this week's alt text.
function categoryImagePath(type, week) {
  return `og/${encodeURIComponent(week ?? "pending")}/${encodeURIComponent(type.id)}.png`;
}

function socialImage(alt) {
  return alt ? { ...SOCIAL_IMAGE, alt } : { ...SOCIAL_IMAGE };
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function xml(value) {
  return escapeHtml(value);
}

function safeUrl(value, fallback = "#") {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : fallback;
  } catch {
    return fallback;
  }
}

function outboundLink(href, label, className) {
  const url = safeUrl(href);
  const extra = url === "#" ? "" : ` target="_blank" rel="noopener noreferrer"`;
  const cls = className ? ` class="${className}"` : "";
  return `<a href="${url}"${cls}${extra}>${label}</a>`;
}

function xShareLink(text, url, label, className = "text-link") {
  return outboundLink(`https://x.com/intent/post?${new URLSearchParams({ text: `${text} ${url}` })}`, label, className);
}

// Weekly share links stay text links; the category page renders them as pills.
function shareLinks(text, url, label, className = "text-link") {
  const email = `mailto:?${new URLSearchParams({ subject: "OmaPicks weekly picks", body: `${text}\n${url}` }).toString().replaceAll("+", "%20")}`;
  return `<span class="share-links">
    ${xShareLink(text, url, label, className)}
    <a class="${className}" href="${escapeHtml(email)}">Email</a>
    <button type="button" class="${className}" data-copy-link="${escapeHtml(url)}" hidden>Copy link</button>
    <button type="button" class="${className}" data-share-url="${escapeHtml(url)}" data-share-text="${escapeHtml(text)}" hidden>Share…</button>
    <span class="share-status" data-share-status role="status"></span>
  </span>`;
}

function safeLocalImage(value) {
  return /^assets\/plugins\/[a-zA-Z0-9.-]+\.(?:webp|png|jpg)$/.test(value ?? "")
    ? `/${value}`
    : "/assets/placeholder.svg";
}

function jsonLd(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function metricLabel(metric) {
  return new Map([
    ["copies", "Copies"],
    ["hearts", "Hearts"],
    ["stars", "Stars"],
    ["views", "Views"],
    ["copyViewRatio", "Copies per detail view (capped)"],
    ["installRateLowerBound", "Copy/view lower-bound score"],
    ["freshness", "Freshness"],
    ["verified", "Verified"]
  ]).get(metric) ?? metric;
}

function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

function dateLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
}

export function weekLabel(week, generatedAt) {
  const label = dateLabel(generatedAt);
  const iso = week ? escapeHtml(week) : "pending";
  return label
    ? `<time datetime="${escapeHtml(generatedAt)}">Week of ${escapeHtml(label)} <span>(${iso})</span></time>`
    : `Week ${iso}`;
}

function scoreLead(winner, runnerUp) {
  if (!winner || !runnerUp || !Number.isFinite(winner.score) || !Number.isFinite(runnerUp.score) || runnerUp.score <= 0) {
    return null;
  }
  const lower = Math.min(winner.score, runnerUp.score);
  if (lower <= 0) return null;
  return ((winner.score - runnerUp.score) / lower) * 100;
}

function scorePercent(gap) {
  const magnitude = Math.abs(gap);
  return magnitude > 0 && magnitude < 0.05 ? "less than 0.1%" : `${magnitude.toFixed(1)}%`;
}

function hiddenLeader(type) {
  const leader = scoreLeader(type);
  return leader && leader.id !== type.runnerUp?.id ? leader : null;
}

function percentLabel(fraction) {
  return `${Math.round(fraction * 1000) / 10}%`;
}

// Explanations describe the methodology the snapshot was calculated with, never newer code.
function reviewedPresentation(method) {
  return method?.eligibility.repositoryEvidence === true;
}

function domainForType(typeId) {
  return DOMAIN_BY_TYPE.get(typeId) ?? OTHER_DOMAIN;
}

function groupCatalogByDomain(catalogTypes) {
  const buckets = new Map(DOMAINS.map((domain) => [domain.id, { domain, types: [] }]));
  const other = { domain: OTHER_DOMAIN, types: [] };
  for (const type of catalogTypes) {
    const bucket = buckets.get(domainForType(type.id).id) ?? other;
    bucket.types.push(type);
  }
  const groups = [...buckets.values()].filter((group) => group.types.length > 0);
  if (other.types.length > 0) groups.push(other);
  return groups;
}

function displayedOptions(type, method = METHODOLOGY) {
  const limit = method?.selection?.displayedPicks ?? 2;
  return [type.winner, type.runnerUp, ...(limit > 2 ? (type.alternatives ?? []).slice(0, limit - 2) : [])].filter(Boolean);
}

function remainingAlternatives(type, method = METHODOLOGY) {
  const limit = method?.selection?.displayedPicks ?? 2;
  const alternatives = type.alternatives ?? [];
  return limit > 2 ? alternatives.slice(limit - 2) : alternatives;
}

function ordinalWord(rank) {
  return ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][rank - 1] ?? `#${rank}`;
}

function pickLabels(method) {
  return reviewedPresentation(method)
    ? { first: "Leading reviewed option", second: "Another reviewed option", third: "Third reviewed option", compare: "Compare reviewed options" }
    : { first: "Champion", second: "Runner-up", third: "Third place", compare: "Compare champion and runner-up" };
}

function rankLabel(rank, method) {
  const labels = pickLabels(method);
  if (rank === 1) return `01 ${labels.first}`;
  if (rank === 2) return `02 ${labels.second}`;
  if (rank === 3) return `03 ${labels.third}`;
  return `${String(rank).padStart(2, "0")} Reviewed option`;
}

function methodologyCopy(method) {
  const stability = percentLabel(method.hysteresis);
  const graded = method.verification.rule === "coverage";
  const rate = method.installRate;
  const taskQualified = method.eligibility.reviewedTaskEvidence === true;
  const isV2 = method.scoring?.model === "v2";
  const selection = isV2
    ? "Among compatible, source-verified candidates for a task, the leading reviewed option has the highest combined quality and adoption score (with up to three full option cards per category). Scores stay frozen until the next weekly publication."
    : reviewedPresentation(method)
      ? "The leading reviewed option has the highest popularity score among the qualified candidates. Requirements and task scope determine whether it fits your setup. Scores stay frozen until the next weekly publication."
      : method.hysteresis === 0
        ? "The highest-scoring task-qualified plugin is champion, followed by the strongest remaining alternative. Picks stay frozen until the next weekly publication."
        : `A champion keeps the title until someone beats their score by more than ${stability}.`;
  const taskEvidence = taskQualified ? "Recommendations first need reviewed evidence that they complete this category's task. Core and substantial secondary capabilities qualify (with a modest 5% focus preference for dedicated core plugins in v2); integrations and unreviewed claims do not compete. " : "";
  const legacyTaskEvidence = taskQualified ? "Recommendations first need reviewed evidence that they complete this category's task. Core and substantial secondary capabilities qualify equally; integrations and unreviewed claims do not compete. " : "";
  const viewsClause = isV2
    ? "Raw listing views are excluded, while a small share rewards stronger install-command-copy evidence relative to detail views."
    : rate
      ? "Listing views barely count, and a small share rewards stronger install-command-copy evidence relative to detail views."
      : "Listing views barely count.";
  const verifiedClause = graded
    ? "A verified snapshot is a small bonus, not a win condition; a verified snapshot whose upstream has since moved on earns part of it."
    : "A verified listing is a small bonus, not a win condition.";
  return {
    stability,
    lede: isV2
      ? `In plain terms: ${taskEvidence}Only plugins passing the marketplace health check and static Omarchy compatibility check compete. Marketplace hearts and recent maintenance count most, balanced with install-command copies, GitHub stars, verification and copy-per-view evidence. ${selection}`
      : `In plain terms: ${legacyTaskEvidence}We rank the public evidence of use and upkeep. Copying the install command counts most, then hearts and GitHub stars. ${viewsClause} ${verifiedClause} ${selection}`,
    note: isV2
      ? `${taskEvidence}Marketplace hearts and recent updates count most, balanced with install-command copies, GitHub stars, verification and copy-per-view evidence. Counts are anchored globally with zero-preserving damping rather than pulled toward 50%. ${selection}`
      : `${legacyTaskEvidence}Install-command copies count most, then hearts and GitHub stars. ${viewsClause} ${reviewedPresentation(method) ? "Recent repository pushes contribute to the score" : "Recently updated repositories rank higher than abandoned ones"}, and ${graded ? "a verified snapshot" : "a verified listing"} is only a small bonus. Sparse engagement is pulled toward the middle. ${method.hysteresis === 0 ? selection : `A champion stays until a challenger is more than ${stability} ahead on the combined score.`}`,
    comparison: rate
      ? `Copies per detail view divides two anonymous counters and is capped at 100%, because copies can also come from listing cards; it is not a measured install rate. Plugins with fewer than ${rate.minimumViews} detail views are not rated.`
      : "",
    eligibility: isV2
      ? "A plugin needs a passed marketplace health check, an active Omarchy compatibility check (ready; needs-fixes and unchecked listings are excluded), an HTTPS repository, and either a marketplace install command or reviewed manual-setup instructions for a root-plugin repository. Retired listings, delisted listings, multi-plugin suites and Omarchy built-ins are never ranked."
      : method.eligibility.upstreamHealth
        ? "A plugin needs an install command and an HTTPS repository. Retired and delisted listings are out, and so is any listing whose latest daily marketplace check could not reach its repository or found an invalid manifest or preview; it competes again once a later check passes. Omarchy built-ins are listed upstream but never ranked."
        : "A plugin needs an install command and an HTTPS repository. Retired and delisted listings are out.",
    score: isV2
      ? `Raw counts are logged with <code>log1p</code> and anchored against the 99th percentile of compatible marketplace listings (80% log scale, 20% global rank), blended up to 25% with within-category rank only once a category exceeds 3 measured options. Conservative zero-preserving damping (<code>x / (x + k)</code>) prevents tiny counts from inflating, and missing stats remain <code>null</code> (never converted into a manual prior). Manual-setup root plugins receive a bounded engagement prior anchored to median command engagement and damped by hearts.`
      : `Raw counts are logged with <code>log1p</code>. Each signal is ${percentLabel(method.normalization.percentileShare)} a within-type percentile and ${percentLabel(1 - method.normalization.percentileShare)} a scale capped at the ${Math.round(method.normalization.scaleQuantile * 100)}th percentile. Sparse evidence pulls that result toward 50%.`,
    afterWeights: isV2
      ? [
          `Repository freshness decays with a ${method.freshness.halfLifeDays}-day half-life, combining 80% latest repository push and 20% latest manifest version or release update. Future timestamps are clamped to the observation time and missing components earn zero points. GitHub stars and push dates belong to a repository, so plugins published from one repository share them.`,
          `Copies per detail view compares install-command copies with detail-page views, capped at 100%, using the 95% Wilson lower bound (minimum ${rate.minimumViews} views). Unrated command plugins stay unrated publicly and receive a conservative internal prior (25% of the rated median when copies exceed zero, otherwise zero). Manual-setup root plugins have no command copy counter and instead use a bounded engagement prior damped by hearts.`,
          `Verification is independent of Omarchy compatibility: a snapshot verified at the current commit earns full credit, an update-unverified snapshot earns ${percentLabel(method.verification.updateUnverifiedCredit)}, and unverified listings earn none. <a href="${VERIFICATION_POLICY_URL}">How marketplace verification works</a>.`
        ]
      : [
          `Repository freshness decays with a ${method.freshness.halfLifeDays}-day half-life from the latest push to any branch. Missing timestamps receive no freshness points.${method.freshness.shippingBonus ? "" : " Releases and version changes do not affect freshness."} GitHub stars and push dates belong to a repository, so plugins published from one repository share them.`,
          ...(rate ? [
            `Copies per detail view compares install-command copies with detail-page views, capped at 100% because copies can also happen on listing cards. The score uses the lower bound of its 95% Wilson interval, the same formula the marketplace uses for its install rate, so a handful of lucky copies on a few views cannot outrank a well-measured plugin. Plugins with fewer than ${rate.minimumViews} views are not rated and sit at the neutral midpoint; evidence damping then applies as for every other signal. Both counters are anonymous: nothing measures actual installations or individual visitors, and the view-count adjustment is a ranking heuristic, not a measured conversion probability. Count signals use <code>log1p</code>; this ratio does not.`
          ] : []),
          graded
            ? `Verification is a small bonus, not a requirement. The marketplace verifies an exact listed commit. A snapshot verified at the commit upstream still points to earns full credit; a verified snapshot whose repository has since moved to unverified code earns ${percentLabel(method.verification.updateUnverifiedCredit)} of it; anything else earns none. Maintainer review and automated baseline checks describe the same exact-commit fact and earn the same credit. <a href="${VERIFICATION_POLICY_URL}">How marketplace verification works</a>.`
            : "Verification is a small bonus, not a requirement."
        ],
    stabilityRule: isV2
      ? `${selection} Ties fall back to base quality, hearts, GitHub stars, then plugin ID. Non-material updates (uncited docs/media or manifest version-only bumps) auto-revalidate up to 90 days from the editorial review date; non-sensitive implementation updates on displayed picks keep a cumulative 2-publication grace window with install actions paused until re-reviewed.`
      : method.hysteresis === 0
        ? `${selection} Ties fall back to copies, hearts, stars, then plugin ID.`
        : `An eligible incumbent remains in place until a challenger scores more than ${stability} higher. If an incumbent becomes unavailable, the highest-scoring eligible plugin takes its place immediately. Ties fall back to copies, hearts, stars, then plugin ID.`,
    verifiedTipped: graded
      ? "The two were close on public activity; stronger verification evidence tipped this week's score."
      : "The two were close on public activity; a verified listing tipped this week's score.",
    verifiedBonus: graded ? "plus stronger verification evidence" : "plus a small verified-listing bonus"
  };
}

function scoreGapLabel(type) {
  const hidden = hiddenLeader(type);
  const lead = scoreLead(type.winner, hidden ?? type.runnerUp);
  if (lead === null) return "";
  if (hidden) return `${scorePercent(lead)} behind this week's top score`;
  if (lead === 0) return "Equal combined scores";
  return `${scorePercent(lead)} ${lead < 0 ? "behind" : "ahead"} on score`;
}

const WINNING_SIGNALS = Object.freeze({
  copies: "more people copied the install command",
  hearts: "it received more marketplace hearts",
  stars: "it had more GitHub stars",
  installRateLowerBound: "it had stronger copy-per-view evidence",
  freshness: "its repository was updated more recently"
});

// Snapshots record contributions; the fallback reconstructs a signal with the snapshot's own rules,
// never today's credit, so an old binary-verification score is not reinterpreted.
function signalDelta(winner, runnerUp, metric, method) {
  if (winner?.contributions && runnerUp?.contributions) {
    return Number(winner.contributions[metric] ?? 0) - Number(runnerUp.contributions[metric] ?? 0);
  }
  if (metric === "verified") {
    return verificationCredit(winner, method) - verificationCredit(runnerUp, method);
  }
  if (metric === "installRateLowerBound") {
    return Number(winner?.metrics?.installRateLowerBound ?? 0) - Number(runnerUp?.metrics?.installRateLowerBound ?? 0);
  }
  if (metric === "freshness") {
    return Number(winner?.normalized?.freshness ?? 0) - Number(runnerUp?.normalized?.freshness ?? 0);
  }
  return Number(winner?.metrics?.[metric] ?? 0) - Number(runnerUp?.metrics?.[metric] ?? 0);
}

function meaningfulLead(delta, metric, usedContributions) {
  if (usedContributions) return delta > 0.003;
  if (metric === "verified") return delta > 0;
  if (metric === "freshness" || metric === "installRateLowerBound") return delta > 0.05;
  return delta >= 1;
}

export function winningReason(winner, runnerUp, topScorer = null, method = METHODOLOGY) {
  if (reviewedPresentation(method)) return !winner ? "No reviewed option this week." : !runnerUp
    ? "It is the only qualified option in the reviewed shortlist this week."
    : "It has the highest marketplace popularity score among this week's qualified reviewed options.";
  if (!winner) return "No champion this week.";
  if (!runnerUp) return "It was the only eligible plugin in this category this week.";
  const copy = methodologyCopy(method);
  const leader = scoreLeader({ winner, runnerUp, topScorer });
  if (leader) {
    const lead = scoreLead(winner, leader);
    const gap = lead === null ? "a higher score" : `${scorePercent(lead)} more`;
    return `It keeps the title under the stability rule: ${leader.name} scored ${gap}, but a challenger must score more than ${copy.stability} above the champion to replace it.`;
  }
  const usedContributions = Boolean(winner.contributions && runnerUp.contributions);
  const leads = Object.keys(WINNING_SIGNALS)
    .filter((metric) => metric in method.weights)
    .map((metric) => ({ metric, delta: signalDelta(winner, runnerUp, metric, method) }))
    .filter((entry) => meaningfulLead(entry.delta, entry.metric, usedContributions))
    .sort((a, b) => b.delta - a.delta);
  const verifiedLead = meaningfulLead(signalDelta(winner, runnerUp, "verified", method), "verified", usedContributions);
  if (!leads.length) {
    return verifiedLead ? copy.verifiedTipped : "It led this week's combined public-registry score in a close race.";
  }
  const copiesLead = leads.find((entry) => entry.metric === "copies");
  const primary = copiesLead ?? leads[0];
  const secondary = leads.find((entry) => entry.metric !== primary.metric);
  if (!secondary) {
    return verifiedLead
      ? `It won mainly because ${WINNING_SIGNALS[primary.metric]}, ${copy.verifiedBonus}.`
      : `It won mainly because ${WINNING_SIGNALS[primary.metric]}.`;
  }
  return `It won mainly because ${WINNING_SIGNALS[primary.metric]}, and ${WINNING_SIGNALS[secondary.metric]}.`;
}

function competedLabel(count) {
  return `${count} ${Number(count) === 1 ? "plugin" : "plugins"} competed`;
}

function optionId(candidate) {
  return `option-${encodeURIComponent(candidate.id)}`;
}

// Marketplace authors can include a contact address after their display name.
function authorDisplay(candidate) {
  return String(candidate.author ?? "").replace(/\s*<[^<>]*@[^<>]*>/g, "").trim() || "Unknown author";
}

const domainIcons = {
  "desktop-windowing": "grid", "appearance-display": "image", "system-power": "pulse",
  "network-security": "layers", "productivity-time": "clock", "capture-language": "capture",
  "developer-ai": "terminal", "media-audio": "play", "home-life": "sun"
};

// Expose only published choices and search terms, never research leads or raw evidence.
function published(type) {
  return [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean);
}

function setupState(candidate, method) {
  if (canShowInstallControl(candidate, method)) {
    return candidateInstallMode(candidate) === "manual" ? "Manual setup" : "Install command";
  }
  if (candidate.availability?.status === "unavailable") return "Currently unavailable";
  if (candidate.taskFit?.evidenceStatus === "recheck-pending") return "Install paused";
  if (candidate.availability?.reason === "revision-changed") return "Setup withheld after update";
  if (candidate.availability?.status === "available") return "Setup unconfirmed";
  return "Availability unknown";
}

function isV2Methodology(method) {
  return method?.scoring?.model === "v2";
}

function searchRecord(type, method, suggested) {
  const group = domainForType(type.id).id;
  const picks = published(type).map((candidate) => ({
    name: candidate.name,
    author: authorDisplay(candidate),
    focus: candidate.normalized?.focus,
    state: setupState(candidate, method),
    blocked: !canShowInstallControl(candidate, method),
    target: optionId(candidate)
  }));
  const held = picks.filter((p) => p.blocked);
  const warnings = new Map();
  for (const candidate of held) {
    const state = candidate.state.toLowerCase();
    warnings.set(state, (warnings.get(state) ?? 0) + 1);
  }
  const setupCount = picks.length - held.length;
  const status = type.eligibleCount
    ? `${type.eligibleCount} ${reviewedPresentation(method) ? "qualified" : "competed"}`
    : "No pick yet";
  return {
    id: type.id,
    title: type.name,
    group,
    symbol: domainIcons[group] ?? "grid",
    suggested,
    // Limit this guidance to the reviewed shortlist it describes.
    noSpotifyClient: type.id === "music-players" && type.eligibleCount === picks.length &&
      published(type).every(p => p.id === "vornashev.yandex-music") || undefined,
    aliases: DISCOVERY.aliases[type.id] ?? [],
    desc: [...new Set([type.description, type.taskContract?.outcome].filter(Boolean))].join(" · "),
    built: (type.builtIns ?? []).map((b) => b.name),
    setupCount,
    status: isV2Methodology(method) && picks.length
      ? setupCount ? `${setupCount} with setup${held.length ? " · " + held.length + " paused" : ""}`
        : picks.length === 1 ? picks[0].state : "No setup available"
      : [status, ...Array.from(warnings, ([state, count]) => `${count} ${state}`)].join(" · "),
    caution: !picks.length || held.length > 0,
    picks
  };
}

function byCategoryName(a, b) {
  return String(a.name).localeCompare(String(b.name), "en");
}

function categoryNoun(count) {
  return Number(count) === 1 ? "category" : "categories";
}

function browseLabel(count, { all = false } = {}) {
  return `${all ? "Browse all" : "Browse"} ${count} ${categoryNoun(count)}`;
}

// Historical and unprojected snapshots retain their original presentation.
function setupAware(rankings) {
  return isV2Methodology(snapshotMethodology(rankings)) && Object.hasOwn(rankings, "currentAvailability");
}

function withSetup(type, method) {
  return published(type).filter((pick) => canShowInstallControl(pick, method));
}

function isCandidateAvailable(candidate) {
  return candidate?.availability?.status === "available";
}

function selectDiversified(ranked, count, { diversifyDomains = false } = {}) {
  const selected = [];
  const seenWinners = new Set();
  if (diversifyDomains) {
    const seenDomains = new Set();
    for (const type of ranked) {
      if (seenWinners.has(type.winner.id)) continue;
      const domainId = domainForType(type.id).id;
      if (seenDomains.has(domainId)) continue;
      seenDomains.add(domainId);
      seenWinners.add(type.winner.id);
      selected.push(type);
      if (selected.length >= count) return selected;
    }
  }
  for (const type of ranked) {
    if (seenWinners.has(type.winner.id)) continue;
    seenWinners.add(type.winner.id);
    selected.push(type);
    if (selected.length >= count) break;
  }
  return selected;
}

export function featuredTypes(rankings, count = 6) {
  const method = snapshotMethodology(rankings);
  const modern = reviewedPresentation(method);
  const types = rankings?.types ?? [];
  if (modern && rankings?.currentAvailability === null) return [];
  if (setupAware(rankings)) {
    const availableCount = (type) => withSetup(type, method).length;
    const ranked = types
      .filter((type) => canShowInstallControl(type.winner, method) && canShowInstallControl(type.runnerUp, method))
      .slice()
      .sort((a, b) => availableCount(b) - availableCount(a) || b.eligibleCount - a.eligibleCount || a.id.localeCompare(b.id));
    return selectDiversified(ranked, count, { diversifyDomains: true });
  }
  const ranked = types
    .filter((type) => type.winner && (!modern || type.winner.availability?.status !== "unavailable"))
    .slice()
    .sort((a, b) => b.eligibleCount - a.eligibleCount || a.id.localeCompare(b.id));
  return selectDiversified(ranked, count, { diversifyDomains: method.scoring?.model === "v2" });
}

export function suggestedTypes(rankings, featured = [], count = 5) {
  const method = snapshotMethodology(rankings);
  const target = (type) => setupAware(rankings) ? withSetup(type, method)[0] : type.winner;
  const selected = [];
  const seenTypes = new Set();
  const seenWinners = new Set();
  for (const type of featured) {
    if (seenTypes.has(type.id) || !target(type)) continue;
    seenTypes.add(type.id);
    seenWinners.add(target(type).id);
    selected.push(type);
    if (selected.length >= count) return selected;
  }
  const ranked = (rankings?.types ?? [])
    .filter(target)
    .slice()
    .sort((a, b) => {
      const availA = isCandidateAvailable(target(a)) ? 1 : 0;
      const availB = isCandidateAvailable(target(b)) ? 1 : 0;
      return availB - availA || b.eligibleCount - a.eligibleCount || a.id.localeCompare(b.id);
    });
  for (const type of ranked) {
    if (seenTypes.has(type.id) || seenWinners.has(target(type).id)) continue;
    seenTypes.add(type.id);
    seenWinners.add(target(type).id);
    selected.push(type);
    if (selected.length >= count) return selected;
  }
  if (!selected.length && !setupAware(rankings)) {
    for (const type of (rankings?.types ?? []).slice().sort(byCategoryName)) {
      selected.push(type);
      if (selected.length >= count) break;
    }
  }
  return selected;
}

export function featuredDayIndex(count, date = new Date()) {
  if (!count) return 0;
  const utcDay = Math.floor(Date.UTC(
    date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()
  ) / 86400000);
  return ((utcDay % count) + count) % count;
}

function featuredBoot(count) {
  return `<script>
(() => {
  const count = ${Number(count)};
  if (!count) return;
  const now = new Date();
  const utcDay = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86400000);
  document.documentElement.dataset.featuredIndex = String(((utcDay % count) + count) % count);
})();
</script>`;
}

function featuredSlotStyle(count) {
  if (count < 2) return "";
  const rules = [];
  for (let slot = 0; slot < count; slot += 1) {
    rules.push(`html[data-featured-index="${slot}"] .showdown[data-slot]:not([data-slot="${slot}"]){display:none}`);
    rules.push(`html[data-featured-index="${slot}"] .showdown[data-slot="${slot}"]{display:block}`);
    rules.push(`html[data-featured-index="${slot}"] .support-wrap[data-slot="${slot}"]{display:none}`);
    rules.push(`html[data-featured-index="${slot}"] .support-wrap[data-slot]:not([data-slot="${slot}"]){display:block}`);
  }
  return `<style>${rules.join("")}</style>`;
}

function themeBoot() {
  return `<script>
(() => {
  const preference = new URLSearchParams(location.search).get("theme");
  document.documentElement.dataset.theme = ["light","dark"].includes(preference) ? preference
    : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
})();
</script>`;
}

function navLink(href, label, pathname) {
  const current = pathname === href ? ` aria-current="page"` : "";
  return `<a href="${href}"${current}>${label}</a>`;
}

// The brand mark is inlined so it follows the theme tokens; the standalone icon.svg keeps fixed colours.
function brandMark() {
  return `<svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect width="64" height="64" rx="12" fill="var(--bg-2)"/><path d="m14 19 12 13-12 13" fill="none" stroke="var(--accent)" stroke-linecap="round" stroke-linejoin="round" stroke-width="6"/><path d="M32 45h18" fill="none" stroke="var(--ink)" stroke-linecap="round" stroke-width="6"/></svg>`;
}

function dialog(id, title, body) {
  return `<dialog class="${id}" id="${id}" aria-labelledby="${id}-heading">
    <div class="split dialogTitle"><h2 id="${id}-heading">${title}</h2>
      <button class="square" data-close aria-label="Close">${icon("close")}</button></div>
    ${body}</dialog>`;
}

function nav(pathname) {
  const links =
    navLink("/#catalog", "Browse", pathname) +
    navLink("/changelog/", "Changes", pathname) +
    navLink("/methodology/", "Method", pathname) +
    navLink("/feed/", "RSS", pathname);
  const theme = `<button class="square theme" data-theme-toggle hidden aria-label="Switch theme">
    ${icon("sun", 21)}${icon("moon", 21)}</button>`;
  return `<header class="site-header"><div class="wrap bar">
    <a class="brand" href="/" aria-label="OmaPicks home">${brandMark()}OmaPicks</a>
    <nav aria-label="Primary navigation">${links}</nav>
    <div class="tools">
      <button class="finder" data-open-palette hidden aria-label="Search tasks, plugins or authors">${icon("search")}<span>Search</span><kbd aria-hidden="true">Ctrl K</kbd></button>
      ${theme}
      <button class="square menu" data-open="menuDlg" hidden aria-label="Open menu">${icon("menu", 22)}</button>
    </div>
  </div></header>
  ${dialog("menuDlg", "Menu", `<nav aria-label="Mobile">${links}<a href="/privacy/">Privacy</a></nav><div class="split">Theme ${theme}</div>`)}
  ${dialog("photo", "Plugin preview", "<p></p>")}
  ${dialog(
    "search",
    "Find a task or plugin",
    `<div class="field">${icon("search", 21)}
    <input id="pick-filter" type="search" aria-label="Search tasks, plugins or authors" placeholder="Try “copy text from an image”" autocomplete="off" spellcheck="false" maxlength="160" autofocus aria-controls="finder-results">
    <button data-empty hidden aria-label="Clear search">${icon("close")}</button></div>
    <div class="matches" role="status"></div><div class="hitlist" id="finder-results"></div>
    <template id="category-icons">${Object.values(domainIcons).map(key =>
      `<span data-symbol="${key}">${icon(key)}</span>`).join("")}</template>
    <template id="result"><a><span class="miniIcon">${icon("layers")}</span><div><b></b><small></small></div>${icon("arrow", 17)}</a></template>
    <small class="keys"><kbd aria-hidden="true">↑↓</kbd> Move <kbd aria-hidden="true">↵</kbd> Open <kbd aria-hidden="true">Esc</kbd> Close</small>`
  )}`;
}

function shell({ title, description, pathname, image, body, structuredData = null, headExtra = "" }) {
  const canonical = `${ORIGIN}${pathname}`;
  const fullTitle = title === "OmaPicks" ? "OmaPicks — weekly Omarchy plugin rankings" : `${title} · OmaPicks`;
  const ogImage = `${ORIGIN}${image.url}`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  ${themeBoot()}${headExtra ? `\n  ${headExtra}` : ""}
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="${PALETTE.bg}" media="(prefers-color-scheme: dark)">
  <meta name="theme-color" content="${PALETTE.lightBg}" media="(prefers-color-scheme: light)">
  <link rel="canonical" href="${canonical}">
  ${iconLinks()}
  <link rel="manifest" href="/site.webmanifest">
  <link rel="alternate" type="application/rss+xml" title="OmaPicks weekly changes" href="/feed.xml">
  <link rel="stylesheet" href="${assetUrls().styles}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="OmaPicks">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${ogImage}">
  <meta property="og:image:type" content="${escapeHtml(image.type)}">
  <meta property="og:image:width" content="${escapeHtml(image.width)}">
  <meta property="og:image:height" content="${escapeHtml(image.height)}">
  <meta property="og:image:alt" content="${escapeHtml(image.alt ?? "OmaPicks weekly Omarchy plugin rankings")}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${ogImage}">
  <meta name="twitter:image:alt" content="${escapeHtml(image.alt ?? "OmaPicks weekly Omarchy plugin rankings")}">
  ${structuredData ? `<script type="application/ld+json">${jsonLd(structuredData)}</script>` : ""}
  <script src="${assetUrls().search}" defer></script>
  <script src="${assetUrls().app}" defer></script>
</head>
<body>
  <a class="skip-link skip" href="#main">Skip to content</a>
  ${nav(pathname)}
  <div class="page-wrap">
    <main id="main" tabindex="-1"${pathname === "/" ? "" : ` class="wrap page ${pathname.startsWith("/picks/") ? "choicePage" : "prose static"}"`}>${body}</main>
    <footer class="wrap">
      <div class="split"><a class="brand" href="/">${brandMark()}OmaPicks</a><nav aria-label="Footer"><a href="/#catalog">Browse</a><a href="/changelog/">Changes</a><a href="/methodology/">Method</a><a href="/feed/">RSS</a></nav></div>
      <p>Plugin metadata, engagement signals, and previews come from <a href="https://plugins.omarchy.org/?sort=copies">Omarchy Plugins</a>. OmaPicks calculates the rankings independently and is not affiliated with Omarchy, 37signals, or omarchyplugins.com.</p>
      <p><a href="/methodology/#data-sources">Data and methodology</a> · <a href="/privacy/">Privacy</a> · ${outboundLink("https://github.com/BVisagie/omapicks", "Open-source code")} · ${outboundLink("https://github.com/sponsors/BVisagie", "Sponsor on GitHub")}</p>
    </footer>
  </div>
</body>
</html>
`;
}

// Badges describe the verification evidence, not the score, so they use the shared resolver for
// every snapshot. The visible text carries the distinction; nothing relies on a title attribute.
function statusPill(candidate) {
  if (candidate.availability?.status === "unavailable") return '<span class="status">Currently unavailable</span>';
  if (candidate.availability?.status === "unknown") return '<span class="status">Availability unknown</span>';
  if (candidate.availability?.verificationCoverage) candidate = { ...candidate, verificationCoverage: candidate.availability.verificationCoverage };
  const coverage = candidate.verificationCoverage ?? verificationCoverage(candidate);
  if (coverage === "snapshot-verified") return `<span class="status verified">Snapshot verified</span>`;
  if (coverage === "update-unverified") return `<span class="status verified-stale">Verified snapshot; update unverified</span>`;
  return `<span class="status">Community</span>`;
}

function mediaImage(candidate, { decorative = false, caption } = {}) {
  const src = safeLocalImage(candidate?.localImage);
  const width = candidate?.previewWidth || 720;
  const height = candidate?.previewHeight || 405;
  const alt = decorative || !candidate?.name ? "" : caption ?? `${candidate.name} preview`;
  return `<img src="${src}" alt="${escapeHtml(alt)}" width="${escapeHtml(width)}" height="${escapeHtml(height)}" loading="lazy">`;
}

function ratedViews(candidate, method) {
  return Number(candidate?.metrics?.views ?? 0) >= (method.installRate?.minimumViews ?? 20);
}

function metricValue(candidate, metric, method = METHODOLOGY) {
  if (metric === "freshness") return clamp01(candidate?.normalized?.freshness);
  if (metric === "copyViewRatio") return ratedViews(candidate, method) ? clamp01(candidate?.metrics?.copyViewRatio) : 0;
  const value = Number(candidate?.metrics?.[metric] ?? 0);
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function metricDisplay(candidate, metric, method = METHODOLOGY) {
  if (candidateInstallMode(candidate) === "manual" && (metric === "copies" || metric === "copyViewRatio")) {
    return "Manual setup";
  }
  if (metric === "copyViewRatio") {
    const views = Number(candidate?.metrics?.views ?? 0);
    if (!(views > 0) || candidate?.metrics?.copyViewRatio == null) return "No detail views";
    if (!ratedViews(candidate, method)) return `Not rated (under ${method.installRate?.minimumViews ?? 20} views)`;
    const ratio = clamp01(candidate.metrics.copyViewRatio);
    return ratio === 0 ? "0%" : `${(ratio * 100).toFixed(1)}%`;
  }
  const value = metricValue(candidate, metric, method);
  if (value === 0) return "—";
  return metric === "freshness"
    ? `${Math.round(value * 100)}%`
    : value.toLocaleString("en-US");
}

function comparisonBar(candidate, metric, max, method) {
  const value = metricValue(candidate, metric, method);
  const width = value === 0 ? 0 : Math.round((value / max) * 100);
  return `<span class="comparison-value">
    <span class="signal-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
    <span>${escapeHtml(metricDisplay(candidate, metric, method))}</span>
  </span>`;
}

// Historical snapshots without a signal keep no invented row.
function recordedMetric(candidates, metric) {
  return metric !== "copyViewRatio" || candidates.some((candidate) => candidate?.metrics && "copyViewRatio" in candidate.metrics);
}

function popularityComparison(type, week, signals, method = METHODOLOGY) {
  const isV2 = method.scoring?.model === "v2";
  const candidates = displayedOptions(type, method);
  const count = `${type.eligibleCount} qualified ${type.eligibleCount === 1 ? "option" : "options"}`;
  return `<section class="glass popularity-comparison" aria-labelledby="comparison-heading">
    <p class="kicker">${isV2 ? "Score index · 0–100" : "Popularity index · 0–100"}</p>
    <h2 id="comparison-heading">${isV2 ? "Quality and adoption score" : "Popularity"} among reviewed ${escapeHtml(type.name)} options</h2>
    <p class="popularity-context">${candidates.length > 1 ? `Top ${candidates.length} of ` : ""}${count} · ${escapeHtml(week)}</p>
    <ol class="popularity-list" role="list">
      ${candidates.map((candidate, index) => {
        const value = Number.isFinite(candidate.score) ? clamp01(candidate.score) * 100 : null;
        const rounded = grade(candidate);
        return `<li class="popularity-row">
          <div class="popularity-label"><span class="popularity-name"><span class="popularity-position">#${index + 1}</span> ${escapeHtml(candidate.name)}</span><span class="popularity-value">${rounded === null ? "Unavailable" : `${rounded} <span>/ 100</span>`}</span></div>
          <span class="popularity-track" aria-hidden="true"><span class="popularity-fill" style="width:${value ?? 0}%"></span></span>
        </li>`;
      }).join("")}
    </ol>
    <p class="popularity-note">${isV2 ? "Combined quality and adoption score for this category and week; not a safety audit or installation test." : "Relative popularity for this category and week; not a quality rating or success percentage."}</p>
    <details class="popularity-details">
      <summary>Why this order? ${icon("down")}</summary>
      <p>The index is the combined score multiplied by 100 and rounded for display. Ordering uses full scores; exact ties are broken by ${isV2 ? "base quality, hearts, GitHub stars, then plugin ID" : "install-command copies, hearts, GitHub stars, then plugin ID"}. Equal displayed numbers can hide small score differences.</p>
      <p>Stored scores: ${candidates.map((candidate) => `${escapeHtml(candidate.name)} <code>${Number.isFinite(candidate.score) ? candidate.score : "unavailable"}</code>`).join("; ")}.</p>
      <p>${isV2 ? `Signals are anchored against compatible marketplace listings with zero-preserving damping. Scores describe the whole plugin, not measured use of its ${escapeHtml(type.name.toLowerCase())} capability.` : `Signals are normalized within this week's qualified category. Scores describe the whole plugin, not measured use of its ${escapeHtml(type.name.toLowerCase())} capability, and should not be compared across categories or weeks.`}</p>
      ${signals}
    </details>
  </section>`;
}

function scoreComparison(type, method, week) {
  const { winner, runnerUp } = type;
  if (!winner) return "";
  const modern = reviewedPresentation(method);
  const isV2 = method.scoring?.model === "v2";
  const candidates = displayedOptions(type, method);
  const lead = scoreLead(winner, runnerUp);
  const hidden = hiddenLeader(type);
  const scores = modern ? "" : runnerUp
    ? `Combined scores in this category: ${escapeHtml(winner.name)} ${winner.score.toFixed(3)}, ${escapeHtml(runnerUp.name)} ${runnerUp.score.toFixed(3)}${lead != null ? ` (${scorePercent(lead)} apart)` : ""}.`
    : `Combined score in this category: ${winner.score.toFixed(3)} of 1.00.`;
  const hiddenNote = hidden
    ? ` The top score this week was ${escapeHtml(hidden.name)} at ${hidden.score.toFixed(3)}; it is not shown because both places stay with their holders until beaten by more than ${methodologyCopy(method).stability}.`
    : "";
  const subject = candidates.length > 2 ? `these ${candidates.length} plugins` : candidates.length === 2 ? "these two plugins" : "this plugin";
  const signals = `<div class="comparison-heading">
      <div>
        <p class="kicker">Marketplace counts</p>
        ${modern ? '<h3>Marketplace signals</h3>' : '<h2 id="comparison-heading">How they compare</h2>'}
      </div>
      <p>These bars are raw public counts for ${subject}, not the ranking itself.${reviewedPresentation(method) ? " The combined score orders this reviewed shortlist; it is not a quality grade, confidence percentage, or measure of task success." : ""} ${isV2 ? "Marketplace hearts and recent repository maintenance count most." : "Install-command copies count most."} Freshness is how recently the repository was updated.${recordedMetric(candidates, "copyViewRatio") && methodologyCopy(method).comparison ? ` ${escapeHtml(methodologyCopy(method).comparison)}` : ""} ${scores}${hiddenNote} <a href="/methodology/">How the ranking is calculated</a></p>
    </div>
    <div class="glass compare-panel">
    <div class="table-scroll" tabindex="0">
    <table class="comparison-table">
      <caption class="visually-hidden">Marketplace signals by plugin</caption>
      <thead><tr class="comparison-head">
        <th scope="col">Signal</th>
        ${candidates.map((candidate) => `<th scope="col">${escapeHtml(candidate.name)}</th>`).join("")}
      </tr></thead>
      <tbody>
      ${SIGNAL_METRICS.filter((metric) => recordedMetric(candidates, metric)).map((metric) => {
        const values = candidates.map((candidate) => metricValue(candidate, metric, method));
        const max = Math.max(...values, ["freshness", "copyViewRatio"].includes(metric) ? 0.01 : 1);
        return `<tr class="comparison-row">
          <th scope="row" class="comparison-metric">${modern && metric === "copies" ? "Install-command copies" : metricLabel(metric)}</th>
          ${candidates.map((candidate) => `<td>${comparisonBar(candidate, metric, max, method)}</td>`).join("")}
        </tr>`;
      }).join("")}
      </tbody>
    </table>
    </div>
    </div>`;
  return modern ? popularityComparison(type, week, signals, method)
    : `<section class="score-comparison" aria-labelledby="comparison-heading" data-animate>${signals}</section>`;
}

function releaseLabels(candidate) {
  const bare = (value) => String(value).replace(/^v(?=\d)/i, "");
  const labels = [];
  if (candidate.version) labels.push(`v${bare(candidate.version)}`);
  if (candidate.releaseTag && (!candidate.version || bare(candidate.releaseTag) !== bare(candidate.version))) {
    labels.push(`release ${candidate.releaseTag}`);
  }
  return labels;
}

function byline(candidate) {
  return [authorDisplay(candidate), ...releaseLabels(candidate), candidate.license || "license unknown"]
    .map(escapeHtml)
    .join(" · ");
}

// Relative to the snapshot, not the build, so rebuilds and archived weeks stay reproducible.
function listingAge(candidate, generatedAt) {
  const listed = Date.parse(candidate?.listedAt);
  const snapshot = Date.parse(generatedAt);
  if (!Number.isFinite(listed) || !Number.isFinite(snapshot) || listed > snapshot) return "";
  const days = Math.floor((snapshot - listed) / 86_400_000);
  if (days >= 60) return "";
  const age = days === 0 ? "less than a day" : `${days} ${days === 1 ? "day" : "days"}`;
  return `<p class="listing-age">Listed ${age} before this snapshot</p>`;
}

function copyControl(label, { install = false } = {}) {
  return `<button type="button" data-copy-command${install ? " data-install-copy" : ""} aria-label="Copy ${escapeHtml(label)}" hidden>Copy</button>
    <span class="copy-status" role="status"></span>`;
}

function commandRow(text, label, options = {}) {
  return `<div class="command-row"><code>${escapeHtml(text)}</code>${copyControl(label, options)}</div>`;
}

function builtInNote(type, method) {
  const builtIns = (type.builtIns ?? []).filter((entry) => entry?.id);
  if (isV2Methodology(method)) {
    const source = "https://github.com/omacom/omarchy/blob/88171d0507e8d63e6f3069ac84e434e41f6bf23d/shell/plugins/";
    const guides = {
      calendar: ["panels/clock/BarWidget.qml#L8-L17", "Left-click the clock in the Omarchy bar to check a date. Community picks here let you browse your events."],
      "desktop-clocks": ["panels/clock/BarWidget.qml#L8-L24", "The bar clock already shows the time. Right-click it to cycle through date and time formats."],
      "idle-sleep": ["services/idle/Service.qml#L17-L29", 'Omarchy includes screensaver and lock timers. Enabling Idle alone does not set up automatic suspend. To pause the timers temporarily, see <a class="link" href="/picks/keep-awake/">Keep Awake</a>.'],
      "keep-awake": ["services/idle/Service.qml#L15-L29", 'The Idle service pauses its timers while Stay Awake is active. To change the timers themselves, see <a class="link" href="/picks/idle-sleep/">Idle &amp; Sleep Settings</a>.'],
      audio: ["panels/audio/Panel.qml#L869-L1099", "Try the built-in Audio panel to adjust speaker and microphone volume, select devices or mix playback by app."]
    };
    const guide = guides[type.id];
    if (guide) {
      const commands = builtIns.filter((entry) => entry.officialCommand);
      return `<aside class="glass builtin-note" aria-labelledby="builtin-heading">
        <h2 id="builtin-heading">Included with Omarchy</h2>
        <p>${guide[1]}</p>
        <small>Outside the community ranking · ${outboundLink(source + guide[0], "Omarchy source")}</small>
        ${commands.length ? `<details><summary>Enable the built-in ${icon("down")}</summary>${commands.map((entry) => commandRow(entry.officialCommand, `Omarchy command for ${entry.name}`)).join("")}</details>` : ""}
      </aside>`;
    }
  }
  if (!builtIns.length) return "";
  return `<aside class="glass builtin-note" aria-labelledby="builtin-heading">
      <h2 id="builtin-heading">Included with Omarchy</h2>
      <div>
        <p>Built into Omarchy Quattro; not ranked. Try ${builtIns.length === 1 ? "it" : "them"} before installing a plugin.</p>
        ${reviewedPresentation(method) ? "<p>Compare the documented built-in capabilities with your needs.</p>" : ""}
        <ul>${builtIns.map((entry) => `<li>
          <strong>${entry.sourceUrl ? outboundLink(entry.sourceUrl, escapeHtml(entry.name)) : escapeHtml(entry.name)}</strong>
          ${entry.description ? `<p>${escapeHtml(entry.description)}</p>` : ""}
          ${entry.officialCommand ? commandRow(entry.officialCommand, `Omarchy command for ${entry.name}`) : ""}
        </li>`).join("")}</ul>
      </div>
    </aside>`;
}

function previewFrame(candidate) {
  return `<div class="preview-frame">${mediaImage(candidate)}</div>`;
}

// Podium's score dial: the ring fills to the combined score once the podium scrolls into view
// (CSS, keyed off .is-in); the number is server-rendered so it reads without scripts.
const DIAL_CIRCUMFERENCE = 276.46;
function scoreDial(candidate) {
  if (!Number.isFinite(candidate?.score)) return "";
  const value = clamp01(candidate.score);
  return `<span class="dial" style="--v: ${value}" role="img" aria-label="Combined popularity score ${value.toFixed(3)}"><svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle class="track" cx="50" cy="50" r="44"/><circle class="fill" cx="50" cy="50" r="44"/></svg><span class="val" aria-hidden="true">${value.toFixed(3)}</span></span>`;
}

function authorBadge(type, week, method) {
  const candidate = type.winner;
  if (!candidate) return "";
  const badgePath = `/badges/${encodeURIComponent(week)}/${encodeURIComponent(type.id)}/${encodeURIComponent(candidate.id)}.svg`;
  const label = pickLabels(method).first.toLowerCase();
  const badgeMarkdown = `[![OmaPicks ${type.name} ${label}](${ORIGIN}${badgePath})](${ORIGIN}/picks/${type.id}/)`;
  return `<details class="badge-embed">
    <summary>For plugin authors · README badge ${icon("down")}</summary>
    <p>Copy this markdown into your README to ${reviewedPresentation(method) ? "identify this dated reviewed selection" : "show that you won this category this week"}.</p>
    <div class="badge-preview">
      <img src="${badgePath}" alt="OmaPicks ${escapeHtml(type.name)} ${label}: ${escapeHtml(candidate.name)}" loading="lazy">
    </div>
    ${commandRow(badgeMarkdown, "badge Markdown")}
  </details>`;
}

function fallbackBanner(type) {
  const fallback = type.projection?.fallback;
  if (!fallback) return "";
  const lead = fallback.winnerStatus !== "unavailable" && type.winner?.taskFit?.evidenceStatus === "recheck-pending"
    ? "Setup for this week’s first choice is paused for review."
    : type.winner?.availability?.reason === "revision-changed"
    ? "This week’s first choice changed after review."
    : fallback.winnerStatus === "unavailable"
    ? "This week's first choice is currently unavailable."
    : "Setup for this week’s first choice could not be confirmed.";
  const rankWord = ordinalWord(fallback.availableRank);
  const checked = fallback.checkedAt ? ` Checked ${escapeHtml(dateLabel(fallback.checkedAt) ?? fallback.checkedAt)}.` : "";
  return `<aside class="glass fallback-banner" role="note" data-availability-fallback>
    <p><strong>${lead}</strong> The highest-ranked currently available option is <a href="#${encodeURIComponent(optionId({ id: fallback.availableId }))}">${escapeHtml(fallback.availableName)}</a>, ranked ${escapeHtml(rankWord)} this week.${checked} Weekly ranking positions are unchanged.</p>
  </aside>`;
}

function glanceCompatibilityLabel(candidate) {
  const obs = candidate.availability;
  if (obs?.status === "available" && obs.compatibility?.status === "ready") return "Omarchy ready";
  if (obs?.reason === "omarchy-incompatible") return "Needs fixes";
  if (obs?.status === "unavailable") return "Unavailable";
  if (obs?.status === "unknown") return "Unconfirmed";
  if (candidate.omarchyCompat?.status === "ready") return "Omarchy ready";
  if (candidate.omarchyCompat?.status === "needs-fixes") return "Needs fixes";
  return "Not checked";
}

function glanceVerificationLabel(candidate) {
  const coverage = candidate.availability?.verificationCoverage ?? candidate.verificationCoverage ?? verificationCoverage(candidate);
  if (coverage === "snapshot-verified") return "Snapshot verified";
  if (coverage === "update-unverified") return "Update unverified";
  return "Community";
}

function glanceUpdatedLabel(candidate, method) {
  if (Number.isFinite(candidate.freshnessDays)) {
    const days = Math.max(0, Math.round(candidate.freshnessDays));
    if (days === 0) return "Today";
    return days === 1 ? "1 day ago" : `${days} days ago`;
  }
  return metricDisplay(candidate, "freshness", method);
}

function glanceSignalsLabel(candidate) {
  const heartsRaw = candidate.metrics?.hearts;
  const hearts = Number.isFinite(heartsRaw) ? `${heartsRaw.toLocaleString("en-US")} hearts` : "Hearts unavailable";
  const mode = candidateInstallMode(candidate);
  if (mode === "manual") return `${hearts} · Manual`;
  const copiesRaw = candidate.metrics?.copies;
  const copies = Number.isFinite(copiesRaw) ? `${copiesRaw.toLocaleString("en-US")} copies` : "Copies unavailable";
  return `${hearts} · ${copies}`;
}

function glanceRequirementsLabel(candidate) {
  const fit = candidate.taskFit;
  if (!fit) return "—";
  const items = [...new Set([...(fit.pluginRequirements ?? []), ...(fit.constraints ?? [])])].filter(Boolean);
  if (items.length) {
    const text = items.slice(0, 2).join(" ");
    return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  }
  return fit.requirementsStatus === "reviewed" ? "None noted" : "Pending review";
}

function atAGlanceTable(type, method) {
  if (!reviewedPresentation(method)) return "";
  const candidates = displayedOptions(type, method);
  if (candidates.length < 2) return "";
  const rows = [
    ["Role", (c) => c.taskFit?.role === "substantial-secondary" ? "Substantial secondary" : "Core task"],
    ["Compatibility", (c) => glanceCompatibilityLabel(c)],
    ["Verification", (c) => glanceVerificationLabel(c)],
    ["Install", (c) => setupState(c, method)],
    ["Updated", (c) => glanceUpdatedLabel(c, method)],
    ["Signals", (c) => glanceSignalsLabel(c)],
    ["Requirements", (c) => glanceRequirementsLabel(c)]
  ];
  return `<section class="glass glance-section" aria-labelledby="glance-table-heading">
    <h2 id="glance-table-heading">At a glance</h2>
    <div class="table-scroll" tabindex="0" role="region" aria-labelledby="glance-table-heading">
      <table class="glance-table">
        <caption class="visually-hidden">At a glance comparison of reviewed ${escapeHtml(type.name)} options</caption>
        <thead>
          <tr>
            <th scope="col">Dimension</th>
            ${candidates.map((candidate, index) => `<th scope="col" data-option-rank="${index + 1}" data-option-id="${escapeHtml(candidate.id)}"><a href="#details-${encodeURIComponent(optionId(candidate))}">${String(index + 1).padStart(2, "0")} ${escapeHtml(candidate.name)}</a></th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows.map(([label, fn]) => `<tr><th scope="row">${escapeHtml(label)}</th>${candidates.map((candidate) => `<td>${escapeHtml(fn(candidate))}</td>`).join("")}</tr>`).join("")}
        </tbody>
      </table>
    </div>
  </section>`;
}

const CARD_COPY = JSON.parse(readFileSync(new URL("../site/card-copy.json", import.meta.url), "utf8"));

function cardSummary(type, candidate) {
  const fit = candidate.taskFit;
  const copy = CARD_COPY[`${type.id}/${candidate.id}`];
  if (copy && fit?.qualified) {
    const evidence = JSON.stringify([fit.reason, fit.pluginRequirements ?? [], fit.constraints ?? []]);
    if (createHash("sha256").update(evidence).digest("hex").slice(0, 16) === copy.hash) return copy;
  }
  return {
    title: fit?.reason || candidate.description || candidate.name,
    note: fit?.pluginRequirements?.[0] || fit?.constraints?.[0] || ""
  };
}

const measures = {
  hearts: "Marketplace hearts",
  freshness: "Maintenance",
  verified: "Verification",
  stars: "GitHub stars",
  copies: "Command copies",
  installRateLowerBound: "Copies per view",
  manualEngagementPrior: "Manual setup baseline"
};

function points(value) {
  return Number.isFinite(value) ? (value * 100).toFixed(1) : "Unknown";
}

// Round from integer millionths to preserve half-points such as 0.145.
function grade(candidate) {
  return Number.isFinite(candidate.score)
    ? Math.round(Math.round(clamp01(candidate.score) * 1_000_000) / 10_000)
    : null;
}

function distinctName(type, candidate) {
  return published(type).some((p) => p !== candidate && p.name.toLowerCase() === candidate.name.toLowerCase())
    ? `${candidate.name} by ${authorDisplay(candidate)}`
    : candidate.name;
}

function rationale(type, method) {
  if (method.scoring?.model !== "v2" || !type.runnerUp) return "";
  const lead = type.winner;
  const leadName = distinctName(type, lead);
  const reasons = [];
  const advantages = new Map();
  for (const other of displayedOptions(type, method).slice(1)) {
    const [key, gap] = Object.keys(measures)
      .map(key => [key, (lead.contributions?.[key] ?? 0) - (other.contributions?.[key] ?? 0)])
      .sort((a, b) => b[1] - a[1])[0];
    const name = distinctName(type, other);
    if (!lead.contributions || !other.contributions || !(gap >= 0.0005) || lead.score === other.score) {
      reasons.push(`See the full scoring and tie-break rules for the comparison with ${name}.`);
      continue;
    }
    if (!advantages.has(key)) advantages.set(key, []);
    advantages.get(key).push(`${points(gap)} more points than ${name}`);
  }
  for (const [key, gaps] of advantages) {
    reasons.push(`${measures[key]} gave ${leadName} ${gaps.join(" and ")}.`);
  }
  return `<aside class="rationale"><b>${icon("pulse")} Why ${escapeHtml(leadName)} leads</b>
    <p>${escapeHtml(reasons.join(" "))} <a href="/methodology/">Scoring rules</a></p></aside>`;
}

function cardFacts(candidate, method) {
  const compatibility = glanceCompatibilityLabel(candidate);
  const verification = glanceVerificationLabel(candidate);
  return [
    { label: "Compatibility", value: compatibility, warn: compatibility !== "Omarchy ready" },
    { label: "Verification", value: verification, warn: verification === "Update unverified" },
    { label: "Setup", value: setupState(candidate, method), warn: !canShowInstallControl(candidate, method) }
  ];
}

function fact({ value, warn }) {
  const symbol = warn
    ? "caution"
    : value === "Install command"
      ? "terminal"
      : ["Manual setup", "Community"].includes(value)
        ? "layers"
        : "check";
  return `<span${warn ? ' class="warn"' : ""}>${icon(symbol, 16)}${escapeHtml(value)}</span>`;
}

function comparisonData(candidate, summary, facts) {
  const metrics = candidate.metrics ?? {};
  return [
    { label: "Choose for", value: summary.title },
    { label: "Key consideration", value: summary.note || "None noted" },
    ...facts,
    {
      label: "Last repository push",
      value: (candidate.repositoryUpdatedAt && dateLabel(candidate.repositoryUpdatedAt)) || "Unknown"
    },
    { label: "Weekly score", value: grade(candidate) === null ? "Unavailable" : grade(candidate) + " / 100" },
    { label: "Maintenance points", value: points(candidate.contributions?.freshness) },
    { label: "Verification points", value: points(candidate.contributions?.verified) },
    { label: "Hearts", value: metrics.hearts ?? "Unknown" },
    {
      label: "Install-command copies",
      value: candidateInstallMode(candidate) === "manual" ? "Manual setup" : (metrics.copies ?? "Unknown")
    },
    { label: "GitHub stars", value: metrics.stars ?? "Unknown" },
    { label: "Author", value: authorDisplay(candidate) }
  ];
}

function compareDialog(type, rankings) {
  const picks = published(type);
  if (picks.length < 2) return "";
  const selector = (side) => {
    const label = (i) => `#${i + 1} ${escapeHtml(distinctName(type, picks[i]))}`;
    return picks.length === 2
      ? `<b class="lockedName">${label(side)}</b>`
      : `<label class="picker"><b aria-hidden="true" class="pickerLabel"></b><span class="sr">Option ${side + 1}</span>
        <select data-side="${side}">${picks.map((_, i) => `<option value="${i}"${i === side ? " selected" : ""}>${label(i)}</option>`).join("")}</select>${icon("down", 16)}</label>`;
  };
  return dialog(
    "pair",
    "Compare options",
    `<div class="pairHead"><div class="two">${selector(0)}${selector(1)}</div>
    <label class="toggle"><input type="checkbox" id="different" checked> Differences only</label></div>
    <div class="pairBody" aria-live="polite"></div><small>Scores apply to the whole plugin. Setup is untested.</small>${currentAvailabilityNotice(rankings)}`
  );
}

function optionCards(type, candidates, method, rankings, start = 1) {
  const all = published(type);
  const hasPreview = candidates.some(candidate => safeLocalImage(candidate.localImage) !== "/assets/placeholder.svg");
  const common =
    all.length > 1
      ? cardFacts(all[0], method).filter(({ value }, i) =>
          all.every((p) => cardFacts(p, method)[i].value === value)
        )
      : [];
  return `${start === 1 && common.length ? `<div class="facts">${common.map(fact).join("")}</div>` : ""}
    <div class="options n${Math.min(3, candidates.length)}">${candidates
      .map((candidate, index) => {
        const rank = start + index;
        const summary = cardSummary(type, candidate);
        const facts = cardFacts(candidate, method);
        const unique = facts.slice(0, 2).filter((f) => !common.some((c) => c.value === f.value));
        const setup = facts[2];
        const score = grade(candidate);
        const deferScore = isV2Methodology(method) && (all.length === 1 || setup.warn);
        const manual = candidateInstallMode(candidate) === "manual";
        const heading = start === 1 ? "h2" : "h3";
        const sub = start === 1 ? "h3" : "h4";
        return `<article class="option panel option-summary pick-card${rank === 1 ? " first champion" : ""}" id="${optionId(candidate)}" tabindex="-1" data-option-rank="${rank}" data-option-id="${escapeHtml(candidate.id)}"
        ${all.length > 1 ? `data-comparison="${escapeHtml(JSON.stringify(comparisonData(candidate, summary, facts)))}"` : ""}>
        <div class="topline"><div class="opTag"><span class="sr">${rankLabel(rank, method)}</span>
          ${all.length > 1 ? `<strong aria-hidden="true">#${rank}</strong>` : ""}
          <span${setup.warn ? ' class="warn"' : ""}>${!setup.warn && common.some((c) => c.label === setup.label) ? "Reviewed option" : escapeHtml(setup.value)}</span></div>
          ${score === null || deferScore ? "" : `<span class="score" aria-label="Weekly score ${score} out of 100">${score}<small>/100</small></span>`}</div>
        <div class="opBody"><div class="name"><${heading} class="pluginName">${escapeHtml(candidate.name)}</${heading}>
          <small>${escapeHtml(authorDisplay(candidate))}${candidate.version ? ` · v${escapeHtml(String(candidate.version).replace(/^v/, ""))}` : ""}</small></div>
          ${hasPreview ? picture(candidate) : ""}
          <div class="use">${setup.warn ? `<p class="warn">${escapeHtml(setupWarning(candidate))}</p>` : ""}${unique.length ? `<div class="flags">${unique.map(fact).join("")}</div>` : ""}
            <${sub} class="purpose">${escapeHtml(summary.title)}</${sub}>${summary.note ? `<p>${escapeHtml(summary.note)}</p>` : ""}</div></div>
        <details class="inspect" id="details-${optionId(candidate)}"><summary>${setup.warn ? "Review evidence" : "Details &amp; setup"}${icon("down")}</summary>
          <div class="detail">${statusPill(candidate)}<p class="byline">${byline(candidate)}</p>${listingAge(candidate, rankings.generatedAt)}
          ${taskFitNote(candidate, method)}${availabilityNote(candidate)}
          <div class="sources">${outboundLink(candidate.repository, escapeHtml(safeUrl(candidate.repository, "").replace(/^https:\/\//, "") || "Repository"))}${outboundLink(candidate.detailUrl, "Original listing")}</div>
          ${
            method.scoring?.model === "v2" && candidate.contributions
              ? `<details><summary>Weekly score breakdown${deferScore && score !== null ? ` · ${score}/100` : ""} ${icon("down")}</summary>
            ${Object.entries(measures)
              .filter(([key]) => key in candidate.contributions)
              .map(
                ([key, label]) =>
                  `<div class="scoreline">${label}<b>${points(candidate.contributions[key])}</b></div>`
              )
              .join("")}
            <p>Points include the task focus multiplier of ${escapeHtml(candidate.normalized?.focus ?? 1)}. <a href="/methodology/">Full method</a></p></details>`
              : ""
          }
          ${
            setup.warn
              ? installActionControl(candidate, method)
              : `<details class="action"><summary>${manual ? "Manual setup" : "Review install command"} ${icon("down")}</summary>
            <p class="install-disclaimer">Installation is untested. ${outboundLink(candidate.repository, "Inspect repository code")} before installing. <a href="/methodology/#safety">Safety note</a></p>
            ${installActionControl(candidate, method)}</details>`
          }
          </div></details></article>`;
      })
      .join("")}</div>`;
}

function setupWarning(candidate) {
  const observation = candidate.availability;
  if (observation?.status === "unavailable") {
    return AVAILABILITY_REASONS[observation.reason]
      ? AVAILABILITY_REASONS[observation.reason] + "."
      : "This plugin is unavailable in the latest marketplace check.";
  }
  if (candidate.taskFit?.evidenceStatus === "recheck-pending") return "Repository changes need a new review.";
  if (observation?.reason === "revision-changed") return "The repository has changed since review.";
  if (observation?.status === "available") return "The reviewed setup could not be confirmed.";
  return "Current compatibility with Omarchy is unconfirmed.";
}

function installActionControl(candidate, method) {
  if (canShowInstallControl(candidate, method)) {
    if (candidateInstallMode(candidate) === "manual") {
      return `<div class="manual-setup"><p class="manual-setup-note"><strong>Manual setup required.</strong> Follow the reviewed repository instructions before enabling this plugin.</p>
        <p>${outboundLink(candidate.installation.instructionsUrl, `Read setup instructions for ${escapeHtml(candidate.name)}`, "pill")}</p></div>`;
    }
    return commandRow(candidate.installCommand, `install command for ${candidate.name}`, { install: true });
  }
  const observation = candidate.availability;
  if (observation?.status === "unavailable") {
    return `<p class="install-unavailable">Installation is unavailable in the latest marketplace check. Recheck the original listing before choosing this option.</p>`;
  }
  if (candidate.taskFit?.evidenceStatus === "recheck-pending") {
    return `<p class="install-unavailable">Install action is paused while updated repository code awaits re-review. Inspect the upstream repository directly.</p>`;
  }
  if (observation?.reason === "revision-changed") {
    return `<p class="install-unavailable">Setup is withheld because the repository revision changed after review. The new revision has not been reviewed.</p>`;
  }
  if (observation?.status === "available") {
    return `<p class="install-unavailable">Setup is withheld because the current installation details could not be confirmed.</p>`;
  }
  return `<p class="install-unavailable">Current Omarchy compatibility has not been confirmed in this observation. Recheck the original listing before installing.</p>`;
}

function legacyCandidateCard(candidate, place, { runnerUp = null, topScorer = null, method = METHODOLOGY, generatedAt = null } = {}) {
  if (!candidate) return `<article class="glass pick-card empty"><p>${method.eligibility.reviewedTaskEvidence ? "No reviewed recommendation for this place yet." : "No eligible plugin this week."}</p></article>`;
  const slotNumber = place === "winner" ? 1 : place === "runner-up" ? 2 : 3;
  const rank = rankLabel(slotNumber, method);
  const extras = [statusPill(candidate), scoreDial(candidate)];
  const reason = place === "winner" ? winningReason(candidate, runnerUp, topScorer, method) : "";
  return `<article class="glass tilt pick-card ${place === "winner" ? "champion" : ""}" id="${optionId(candidate)}" data-option-rank="${slotNumber}" data-option-id="${escapeHtml(candidate.id)}">
    <div class="card-label"><span>${rank}</span><span class="card-flags">${extras.join("")}</span></div>
    ${previewFrame(candidate)}
    <div class="card-body">
      <h3>${outboundLink(candidate.detailUrl, escapeHtml(candidate.name))}</h3>
      <p class="byline">${byline(candidate)}</p>
      ${listingAge(candidate, generatedAt)}
      ${taskFitNote(candidate, method)}
      ${reason ? `<p class="why-won">${escapeHtml(reason)}</p>` : ""}
      <p>${escapeHtml(candidate.description)}</p>
      ${availabilityNote(candidate)}
      <div class="card-links">
        ${outboundLink(candidate.detailUrl, "Original listing")}
        ${outboundLink(candidate.repository, escapeHtml(safeUrl(candidate.repository, "").replace(/^https:\/\//, "") || "Repository"))}
      </div>
      <p class="install-disclaimer">Inspect repository code before installing. <a href="/methodology/#safety">Safety note</a></p>
      ${installActionControl(candidate, method)}
    </div>
  </article>`;
}

function evidenceSourceLink(source, label = "Capability evidence") {
  // Repository evidence carries a reviewed commit. Link to that immutable document when
  // possible; a catalog digest is not a GitHub commit and keeps its original source URL.
  let url = source.url;
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parsed.hostname === "github.com" && parts.length >= 2 && /^[a-f0-9]{40}$/i.test(source.revision) &&
        typeof source.path === "string" && source.path && !source.path.split("/").includes("..")) {
      url = `https://github.com/${parts[0]}/${parts[1].replace(/\.git$/, "")}/blob/${source.revision}/${source.path.split("/").map(encodeURIComponent).join("/")}`;
    }
  } catch { /* outboundLink rejects unsafe links */ }
  return outboundLink(url, label);
}

const AVAILABILITY_REASONS = Object.freeze({
  "missing-from-catalog": "This plugin is no longer listed in the marketplace",
  "repository-changed": "The listing now points to a different repository",
  "repository-migrated-review": "The repository migrated and awaits identity review",
  "compatibility-failed": "The latest marketplace compatibility check failed",
  "omarchy-incompatible": "Static QML check reported Omarchy 4.5 / 4.6+ compatibility issues",
  "compatibility-unchecked": "Static Omarchy compatibility check is unavailable for this listing",
  "compatibility-unobserved": "This availability observation predates Omarchy compatibility checks",
  "repository-unreachable": "The marketplace could not reach the repository",
  retired: "The marketplace has retired this plugin",
  suite: "This repository is a shell suite rather than an installable plugin",
  "health-check-missing": "The marketplace did not report a passed upstream check",
  "install-mode-changed": "The marketplace installation mode changed after publication",
  "revision-changed": "The upstream repository moved to a newer unreviewed commit",
  "revision-missing": "The marketplace observation did not report a repository commit hash",
  "not-installable": "The marketplace no longer provides an install command",
  "built-in": "This plugin is now included with Omarchy",
  "check-unavailable": "The marketplace has not reported a current check",
  "invalid-repository": "The listing no longer has a valid HTTPS repository",
  "invalid-id": "The listing has an invalid plugin ID",
  "missing-observation": "No current observation is available for this weekly snapshot"
});

function availabilityNote(candidate) {
  const observation = candidate.availability;
  if (!observation) return "";
  const compatReady = observation.compatibility?.status === "ready";
  const state = observation.status === "available"
    ? (compatReady ? "Marketplace compatibility check passed" : "Marketplace check passed")
    : observation.status === "unavailable" ? "Currently unavailable" : "Current availability unknown";
  const baseReason = observation.reason ? AVAILABILITY_REASONS[observation.reason] ?? "No additional availability details are available" : null;
  const issueList = observation.reason === "omarchy-incompatible" && Array.isArray(observation.compatibility?.issues) && observation.compatibility.issues.length
    ? ` (${observation.compatibility.issues.map(compatibilityIssueLabel).join("; ")})`
    : "";
  return `<p class="availability-note" data-availability="${escapeHtml(observation.status)}"><strong>${state}.</strong>
    ${baseReason ? `${escapeHtml(baseReason + issueList)}. ` : ""}${observation.checkedAt ? `Checked ${escapeHtml(dateLabel(observation.checkedAt) ?? observation.checkedAt)}.` : "No successful current observation."}
    Weekly selection is unchanged.</p>`;
}

function taskSummary(fit, modern) {
  if (!fit) return "";
  const constraints = [...new Set([...(modern ? fit.pluginRequirements ?? [] : []), ...(fit.constraints ?? [])])];
  return `<p><strong>${fit.qualified ? "Why it fits:" : "Narrower scope:"}</strong> ${escapeHtml(fit.reason)}</p>
    ${fit.role === "substantial-secondary" ? "<p>Native task controls within a wider plugin.</p>" : ""}
    ${constraints.length ? `<p><strong>Before you choose:</strong> ${constraints.map(escapeHtml).join(" ")}</p>` : ""}
    ${modern && fit.requirementsStatus !== "reviewed" ? "<p>Installation requirements have not been fully reviewed.</p>" : ""}
    ${fit.evidenceStatus && fit.evidenceStatus !== "current" ? `<p class="evidence-status">${({ changed: "Source evidence changed; re-review is pending.", unavailable: "Current source evidence could not be checked.", "metadata-reconciliation": "Listing metadata changed; reconciliation is pending.", "recheck-pending": "Re-check pending: the repository changed after review. The reviewed passages still appear in the new version.", "revalidated-non-material": "Non-material repository update auto-revalidated against the reviewed source." })[fit.evidenceStatus] ?? "Evidence requires review."}</p>` : ""}`;
}

function taskFitNote(candidate, method) {
  const fit = candidate.taskFit;
  const modern = reviewedPresentation(method);
  if (!fit?.qualified && !(modern && fit?.status === "related")) return "";
  const sources = fit.sources?.length ? fit.sources : fit.source ? [fit.source] : [];
  const tier = fit.provenance === "repository-evidence" ? "Repository evidence reviewed" : "Listing claim reviewed";
  return `<div class="task-fit-note">${taskSummary(fit, modern)}
    ${modern ? `${fit.requirementsStatus === "reviewed" ? '<p class="requirements-status">Known installation requirements reviewed.</p>' : ""}
    <p class="task-fit-source">${tier} · Reviewed ${escapeHtml(fit.reviewedAt)}${fit.lastValidatedAt ? ` · Evidence checked ${escapeHtml(dateLabel(fit.lastValidatedAt) ?? fit.lastValidatedAt)}` : ""}. Installation and task completion have not been tested.</p>
    ${sources.length ? `<details class="capability-evidence"><summary>Read the supporting evidence ${icon("down")}</summary>${[
      ...sources.map(source => ({ source, label: "Capability evidence" })),
      ...(fit.profileSources ?? []).map(source => ({ source, label: "Requirements evidence" }))
    ].map(({ source, label }) => `<div>${evidenceSourceLink(source, label)}<p class="task-fit-source">${escapeHtml(source.path ?? "Source")} · Revision <code>${escapeHtml(source.revision)}</code></p><blockquote>${escapeHtml(source.evidence)}</blockquote></div>`).join("")}</details>` : ""}` :
    `<p class="task-fit-source">${outboundLink(fit.source.url, "Capability evidence")} · Reviewed ${escapeHtml(fit.reviewedAt)}</p>`}</div>`;
}

function moreTaskChoices(type, method, rankings) {
  const alternatives = remainingAlternatives(type, method);
  const startRank = displayedOptions(type, method).length + 1;
  const related = type.relatedTools ?? [];
  if (!alternatives.length && !related.length) return "";
  const siblingLinks = (candidate) => {
    if (!method.eligibility.taskCoherence) return "";
    const tasks = (rankings?.types ?? []).filter((other) => other.id !== type.id &&
      [other.winner, other.runnerUp, ...(other.alternatives ?? [])].some((pick) => pick?.id === candidate.id && pick.taskFit?.qualified));
    return tasks.length ? `<p>Reviewed for: ${tasks.map((task) => `<a href="/picks/${encodeURIComponent(task.id)}/">${escapeHtml(task.name)}</a>`).join(", ")}.</p>` : "";
  };
  return `<section class="task-alternatives" aria-labelledby="task-alternatives-heading">
    <h2 id="task-alternatives-heading">${alternatives.length ? "More choices for this task" : "Related tools"}</h2>
    ${alternatives.length && reviewedPresentation(method) ? optionCards(type, alternatives, method, rankings, startRank) : alternatives.length ? `<ul>${alternatives.map((candidate, index) => `<li id="${optionId(candidate)}" data-option-rank="${startRank + index}" data-option-id="${escapeHtml(candidate.id)}"><h3>${outboundLink(candidate.detailUrl, escapeHtml(candidate.name))}</h3>${taskFitNote(candidate, method)}${availabilityNote(candidate)}</li>`).join("")}</ul>` : ""}
    ${related.length ? `${alternatives.length ? "<h3>Related tools with a narrower scope</h3>" : ""}<ul>${related.map((candidate) => `<li><strong>${outboundLink(candidate.detailUrl, escapeHtml(candidate.name))}</strong>${reviewedPresentation(method) ? taskFitNote(candidate, method) : `<p>${escapeHtml(candidate.taskFit.reason)}</p>
      ${candidate.taskFit.constraints.length ? `<p>${candidate.taskFit.constraints.map(escapeHtml).join(" ")}</p>` : ""}
      <p class="task-fit-source">${outboundLink(candidate.taskFit.source.url, "Capability evidence")}</p>`}${siblingLinks(candidate)}</li>`).join("")}</ul>` : ""}
  </section>`;
}

// Methodology 1.5.0 records previous picks that left only because their repository changed.
function recheckNote(type, lead = "") {
  const names = (type.recheckPending ?? []).map((pick) => escapeHtml(pick.name));
  if (!names.length) return "";
  const text = `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} being re-checked after an update and can return once the review is renewed.`;
  return lead ? `${lead}${text}` : `<p>${text}</p>`;
}

function snapshotNotice(rankings) {
  return Number.isFinite(Date.parse(rankings.generatedAt))
    ? `<p class="snapshot-status" data-snapshot-at="${escapeHtml(rankings.generatedAt)}" hidden></p>` : "";
}

function showdownEntry(type, candidate, place, href, method) {
  const labels = pickLabels(method);
  if (!candidate) {
    return `<div class="glass card showdown-entry empty"><p class="rank">02 ${labels.second}</p><p>${reviewedPresentation(method) ? "No additional reviewed option this week." : "No runner-up this week."}</p></div>`;
  }
  const champion = place === "winner";
  return `<article class="glass tilt card showdown-entry${champion ? " champion" : ""}">
    <p class="rank"><span class="live">${champion ? '<span class="live-dot" aria-hidden="true"></span>' : ""}${champion ? `01 ${labels.first}` : `02 ${labels.second}`}</span> ${statusPill(candidate)}</p>
    <a class="media feature-media" href="${href}" tabindex="-1">${mediaImage(candidate)}</a>
    <div class="card-body">
      <h3><a href="${href}">${escapeHtml(candidate.name)}</a></h3>
      <p class="byline">By ${escapeHtml(authorDisplay(candidate))}</p>
      <p class="lede">${escapeHtml(cardSummary(type, candidate).title)}</p>
      ${availabilityNote(candidate)}
      <p class="card-foot"><a class="pill" href="${href}">${labels.compare} →</a></p>
    </div>
  </article>`;
}

// The winner's share of the pair's combined score, for the signal meter. Shown only where the
// delta compares this pair: legacy snapshots without a hidden top scorer (that delta measures the
// winner against the leader, not the runner-up). Reviewed snapshots de-emphasise the score.
function scoreShare(type) {
  const winner = Number(type.winner?.score);
  const runnerUp = Number(type.runnerUp?.score);
  if (!Number.isFinite(winner) || !Number.isFinite(runnerUp) || winner + runnerUp <= 0) return null;
  return Math.round((winner / (winner + runnerUp)) * 1000) / 10;
}

function showdownSection(type, slot = 0, method) {
  const modern = reviewedPresentation(method);
  const href = `/picks/${encodeURIComponent(type.id)}/`;
  const gap = scoreGapLabel(type);
  const share = gap && !modern && !hiddenLeader(type) ? scoreShare(type) : null;
  return `<article class="showdown" data-slot="${slot}">
    <header class="showdown-head reveal">
      <p class="kicker">Featured today</p>
      <h2>${modern ? "Reviewed options for" : "Best"} <a href="${href}">${escapeHtml(type.name)}</a>${modern ? "" : " plugin this week"}</h2>
      <p class="showdown-note">A different category each day. Rankings refresh Monday.</p>
    </header>
    <div class="showdown-pair${modern && !type.runnerUp ? " single-option" : ""}">
      <div class="reveal">${showdownEntry(type, type.winner, "winner", href, method)}</div>
      ${modern && !type.runnerUp ? "" : `<div class="reveal" style="--d: 120ms">${showdownEntry(type, type.runnerUp, "runner-up", href, method)}</div>`}
    </div>
    <div class="showdown-gap reveal" data-animate>
      ${gap && !modern ? `<div class="signal"><span class="delta">${gap}</span>${share !== null ? `<div class="meter" role="img" aria-label="${escapeHtml(type.winner.name)} holds ${share}% of the combined score"><span style="--v: ${share}%"></span></div>
        <div class="meter-legend"><span>${escapeHtml(type.winner.name.toLowerCase())}</span><span>${escapeHtml(type.runnerUp.name.toLowerCase())}</span></div>` : ""}</div>` : ""}
      <span>${modern ? `${type.eligibleCount} qualified ${type.eligibleCount === 1 ? "option" : "options"}` : competedLabel(type.eligibleCount)}</span>
      <a class="text-link" href="${href}">${pickLabels(method).compare} →</a>
    </div>
  </article>`;
}

function featureArticle(type, slot = 0, method) {
  const labels = pickLabels(method);
  const winner = type.winner;
  const href = `/picks/${encodeURIComponent(type.id)}/`;
  const runner = type.runnerUp?.name
    ? ` · ${reviewedPresentation(method) ? "alternative" : "runner-up"} ${type.runnerUp.name} by ${authorDisplay(type.runnerUp)}`
    : "";
  return `<div class="support-wrap reveal" data-slot="${slot}" style="--d: ${slot * 90}ms"><a class="glass tilt parallax feature support" href="${href}" data-feature data-slot="${slot}">
    <span class="media feature-media">${mediaImage(winner, { decorative: true })}<span class="badge">${statusPill(winner)}</span></span>
    <div class="support-copy">
      <p class="kicker">${escapeHtml(type.name)}</p>
      <h3>${escapeHtml(winner.name)}</h3>
      <p class="support-meta">${labels.first} by ${escapeHtml(authorDisplay(winner))}${escapeHtml(runner)}</p>
      ${winner.availability?.status === "unavailable" ? '<p class="install-unavailable">Currently unavailable</p>' : ""}
      <p class="feature-action pill">${labels.compare} →</p>
    </div>
  </a></div>`;
}

function catalogRow(type, method, suggested) {
  const record = searchRecord(type, method, suggested);
  const first = isV2Methodology(method) ? record.picks.find((p) => !p.blocked) ?? record.picks[0] : record.picks[0];
  return `<a class="catalog-row" href="/picks/${encodeURIComponent(type.id)}/" data-catalog-row data-type-id="${escapeHtml(type.id)}" data-domain="${escapeHtml(record.group)}" data-record="${escapeHtml(JSON.stringify(record))}"${suggested ? " data-suggested" : ""}>
    <span class="miniIcon">${icon(record.symbol, 19)}</span><b class="type">${escapeHtml(type.name)}</b>
    <span class="match">${first ? escapeHtml(first.name + " · " + first.author) : escapeHtml(type.description)}</span>
    <small class="${record.caution ? "warn" : ""}">${escapeHtml(record.status)}</small>${icon("arrow", 17)}
  </a>`;
}

function catalog(types, suggested, method, filterSetup) {
  const ready = types.filter((type) => withSetup(type, method).length).length;
  const groups = groupCatalogByDomain(types).map(({ domain, types }) => ({ ...domain, count: types.length }));
  const filters = [{ id: "", title: "All groups", count: types.length }, ...groups];
  return `<section class="wrap page" id="catalog" tabindex="-1" aria-labelledby="catalog-heading">
    <a class="link back" href="/">${icon("back", 16)} Home</a>
    <h2 id="catalog-heading">Browse categories</h2>
    <p class="intro">${types.length} ${types.length === 1 ? "task" : "tasks"} across ${groups.length} ${groups.length === 1 ? "group" : "groups"}.</p>
    ${filterSetup && !ready ? '<p class="warn">No community setup is currently confirmed. Showing all tasks and their weekly review status.</p>' : ""}
    <div class="filters" hidden>
      ${filterSetup && ready ? `<div class="task-scope" role="group" aria-label="Task availability">
        <button class="btn" data-scope="setup" aria-pressed="true">With setup (${ready})</button>
        <button class="btn" data-scope="all" aria-pressed="false">All tasks (${types.length})</button>
      </div>` : ""}
      <div class="field">${icon("filter")}
      <input id="filter" type="search" aria-label="Filter this catalog" placeholder="Search all tasks…" maxlength="160" autocomplete="off">
      <button data-clear hidden aria-label="Clear catalog filter">${icon("close")}</button></div>
      <div class="groups" role="group" aria-label="Category groups">${filters
        .map(
          (d) => `<button data-group="${escapeHtml(d.id)}" aria-pressed="${!d.id}">${escapeHtml(d.title)}</button>`
        )
        .join("")}</div>
      <label class="groupChoice">${icon("grid")}<select id="groupChoice" aria-label="Choose category group">${filters
        .map((d) => `<option value="${escapeHtml(d.id)}" data-label="${escapeHtml(d.title)}">${escapeHtml(d.title)} (${d.count})</option>`)
        .join("")}</select>${icon("down")}</label>
    </div>
    <div id="results"><div class="split report" hidden><span role="status"></span><button class="link" data-group=""></button></div>
      <div class="list catalog">${types.map((t) => catalogRow(t, method, suggested.has(t.id))).join("")}</div>
      <div class="panel blank" hidden><h3>No matches here</h3><p>Clear the filter, or try “notes”, “screenshots” or “VPN”.</p><button class="btn" data-reset>Reset catalog</button></div>
    </div></section>`;
}

// Captions and crops belong to these exact preview files. A replacement image
// falls back to the card summary and the uncropped preview.
const previewCaptions = new Map([
  [
    "assets/plugins/crmne.omastats-6881e2b244.webp",
    "CPU history, per-core activity and memory usage in the panel."
  ],
  [
    "assets/plugins/io.github.huligabuliga.omasticky-f8fda23e15.webp",
    "Markdown notes pinned over the desktop wallpaper."
  ],
  ["assets/plugins/io.github.omashift.omashift-76bbfb7bb3.webp", "A workspace shortcut shown over the desktop."],
  ["assets/plugins/mryll.meteobar-e6c42a0def.webp", "The forecast panel shows temperature and hourly conditions."],
  [
    "assets/plugins/io.github.yanntalhouarne.omarchy-snippet-cc8f7de33a.webp",
    "Markup and redaction tools around a captured region."
  ],
  [
    "assets/plugins/com.omastorm.radar-b49f25e626.webp",
    "A city radar map alongside the live precipitation timeline."
  ],
  [
    "assets/plugins/io.github.weedwhitesandwine.omascratch-526f751863.webp",
    "The scratchpad is docked in the upper-right corner of the desktop."
  ]
]);

function picture(candidate) {
  const src = safeLocalImage(candidate.localImage);
  if (src === "/assets/placeholder.svg")
    return `<div class="noPreview">${icon("image", 26)} No preview available</div>`;
  return `<a class="preview" data-image="${escapeHtml(previewCaptions.get(candidate.localImage) ?? "")}" href="${src}" aria-label="Enlarge ${escapeHtml(candidate.name)} preview">
    ${mediaImage(candidate, { caption: previewCaptions.get(candidate.localImage) })}<span>${icon("expand", 16)}</span></a>`;
}

function front(rankings, method) {
  const types = rankings.types ?? [];
  const filtered = setupAware(rankings);
  const starters = [
    ["screenshots", "capture", "Take a screenshot"],
    ["notes", "note", "Jot down a note"],
    ["system-monitor", "pulse", "Check CPU usage"]
  ]
    .map(([id, k, label]) => {
      const t = types.find((type) => type.id === id);
      if (!t) return "";
      const usable = withSetup(t, method).length;
      if (filtered && !usable) return "";
      return `<a href="/picks/${id}/"><span class="pixel">${sprite(k)}</span><div><b>${label}</b>
        <small>${filtered ? `${usable} with setup` : `${t.eligibleCount} reviewed ${t.eligibleCount === 1 ? "option" : "options"}`}</small></div>${icon("arrow")}</a>`;
    })
    .join("");
  const samples = [];
  for (const id of ["system-monitor", "notes", "shortcut-guides", "weather", "screenshots", "weather-radar"]) {
    const t = types.find((type) => type.id === id);
    if (!t) continue;
    const picks = published(t).filter(
      (p) => (filtered ? canShowInstallControl(p, method) : isCandidateAvailable(p)) && safeLocalImage(p.localImage) !== "/assets/placeholder.svg"
    );
    const p = picks.find((p) => p.name === { notes: "Omasticky", weather: "Meteobar" }[id]) ?? picks[0];
    if (!p) continue;
    samples.push(`<article class="sample panel">${picture(p)}<a href="/picks/${id}/#${optionId(p)}">
      <small>${escapeHtml(t.name)}</small><b>${escapeHtml(p.name)} ${icon("arrow")}</b>
      <span>${escapeHtml(previewCaptions.get(p.localImage) ?? cardSummary(t, p).title)}</span></a></article>`);
  }
  return `<div class="split taskhead"><h2>${starters ? "Start with a task" : "Explore the rankings"}</h2>
    <a class="link" href="#catalog">${escapeHtml(browseLabel(types.length, { all: !filtered }))} ${icon("arrow")}</a></div>
    <div class="three starters">${starters}</div>
    ${
      samples.length
        ? `<div class="split previews"><h2>Plugin previews</h2>
      <div class="carousel" hidden><span class="count"></span>
      <button aria-controls="gallery" data-slide="-1" aria-label="Previous previews">${icon("back")}</button>
      <button aria-controls="gallery" data-slide="1" aria-label="Next previews">${icon("arrow")}</button></div></div>
      <div class="three" id="gallery" aria-live="polite">${samples.join("")}</div>`
        : ""
    }`;
}

function otherCategoryLink(type) {
  return `<a href="/picks/${encodeURIComponent(type.id)}/">
    <span>${escapeHtml(type.name)}</span>
    <strong>${escapeHtml(type.winner?.name ?? "No pick yet")}</strong>
  </a>`;
}

function categoryNavigation(type, rankings) {
  const index = rankings.types.findIndex((candidate) => candidate.id === type.id);
  const previous = index > 0 ? rankings.types[index - 1] : null;
  const next = index >= 0 && index < rankings.types.length - 1 ? rankings.types[index + 1] : null;
  const groups = DISCOVERY.relatedGroups.filter((group) => group.includes(type.id));
  const relatedIds = new Set(groups.flat());
  const related = rankings.types.filter((candidate) => candidate.id !== type.id && relatedIds.has(candidate.id));
  // Focused sibling tasks come before broad navigation groups in the six available slots.
  const proximity = (candidate) => Math.min(...groups.filter((group) => group.includes(candidate.id)).map((group) => group.length), Infinity);
  const others = (related.length ? related : [previous, next].filter(Boolean))
    .sort((a, b) => proximity(a) - proximity(b) || byCategoryName(a, b)).slice(0, 6);
  return `<section class="category-directory" aria-labelledby="other-categories-heading">
    <div class="category-directory-head">
      <details class="more-categories"><summary id="other-categories-heading">Related categories ${icon("down")}</summary>
        <div class="category-grid">${others.map((candidate) => otherCategoryLink(candidate)).join("")}</div>
      </details>
      <a class="link" href="/#catalog">Browse all categories ${icon("arrow")}</a>
    </div>
    <nav class="category-pagination" aria-label="Adjacent categories">
      ${previous ? `<a rel="prev" href="/picks/${encodeURIComponent(previous.id)}/"><span>Previous</span><strong>${escapeHtml(previous.name)}</strong></a>` : "<span></span>"}
      ${next ? `<a rel="next" href="/picks/${encodeURIComponent(next.id)}/"><span>Next</span><strong>${escapeHtml(next.name)}</strong></a>` : "<span></span>"}
    </nav>
  </section>`;
}

function starterCollections(rankings, method) {
  const types = new Map(rankings.types.filter((type) => !setupAware(rankings) || withSetup(type, method).length)
    .map((type) => [type.id, type]));
  const cards = DISCOVERY.collections.map((collection) => {
    const picks = collection.types.map((id) => types.get(id)).filter(Boolean);
    if (!picks.length) return "";
    return `<article class="starter-card"><h3>${escapeHtml(collection.title)}</h3>
      <p>${escapeHtml(collection.description)}</p>
      <ul class="chips">${picks.map((type) => `<li><a class="chip" href="/picks/${type.id}/">${escapeHtml(type.name)}</a></li>`).join("")}</ul></article>`;
  }).filter(Boolean);
  if (!cards.length && setupAware(rankings)) return "";
  return `<section class="glass tile getting-started" aria-labelledby="getting-started-heading">
    <div class="newcomer"><p class="kicker">start with a task, not a plugin list</p><h2 id="getting-started-heading">New to Omarchy?</h2>
      <p><a href="https://omarchy.org/">Omarchy</a> is a Linux desktop built around the keyboard. Plugins add tools and shortcuts to your setup. Explore a task below, compare this week’s picks, and visit the original listing for setup and version requirements.</p></div>
    ${cards.length ? `<div class="starter-grid">${cards.join("")}</div>` : ""}
  </section>`;
}

function newListingsNote(rankings) {
  const listings = rankings.newListings;
  const interval = rankings.newListingsInterval;
  if (!Array.isArray(listings) || !interval) return "";
  const since = dateLabel(interval.since);
  const until = dateLabel(interval.until);
  if (!since || !until) return "";
  const known = new Map((rankings.types ?? []).map((type) => [type.id, type]));
  // A new listing is rarely one of its category's two picks, so its name opens the marketplace
  // listing and the category link is separate.
  const shown = listings.slice(0, 5).map((listing) => {
    const types = (listing.typeIds ?? []).map((id) => known.get(id)).filter(Boolean);
    const categories = types.map((type) => `<a href="/picks/${encodeURIComponent(type.id)}/">${escapeHtml(type.name)}</a>`).join(", ");
    const name = outboundLink(`https://plugins.omarchy.org/plugin.html?id=${encodeURIComponent(listing.id)}`, escapeHtml(listing.name));
    return `<li>${name}${categories ? ` (${categories})` : ""}</li>`;
  });
  return `<p class="new-listings">New listings in ranked categories since the previous snapshot: <strong>${listings.length.toLocaleString("en-US")}</strong>
      (<time datetime="${escapeHtml(interval.since)}">${escapeHtml(since)}</time> to <time datetime="${escapeHtml(interval.until)}">${escapeHtml(until)}</time>).</p>
      ${shown.length ? `<ul>${shown.join("")}</ul>` : ""}`;
}

function weeklyChanges(rankings, history) {
  const previous = history.filter((snapshot) => snapshot.week < rankings.week)
    .sort((a, b) => b.week.localeCompare(a.week))[0];
  const current = history.find((snapshot) => snapshot.week === rankings.week);
  const ref = rankings.publicationBaseline;
  const baseline = ref && historyPublications(history).find((snapshot) =>
    snapshot.week === ref.week && snapshot.generatedAt === ref.generatedAt &&
    snapshotMethodology(snapshot).version === ref.methodologyVersion);
  // Some early publications retained events but not the same-week snapshot they compared with.
  const changes = baseline ? changesBetween(baseline, rankings)
    : current?.changes ?? (previous ? changesBetween(previous, rankings) : []);
  return { previous, current, baseline, changes };
}

function weeklySummary(rankings, { previous, current, changes }) {
  const modern = reviewedPresentation(snapshotMethodology(rankings));
  const count = changes.length;
  const summary = !previous && !current
    ? "The first weekly snapshot is ready to explore."
    : count ? `${count} ${count === 1 ? "category has" : "categories have"} a ${modern ? "leading-option" : "champion"} change in this snapshot.`
      : modern ? "The leading reviewed options are unchanged in this snapshot." : "No champion changes in this snapshot. The current picks kept their titles.";
  return `<section class="weekly-summary" aria-labelledby="weekly-summary-heading">
    <h2 id="weekly-summary-heading">What changed this week</h2>
    <p class="summary">${summary}</p>
    ${(rankings.categoryChanges ?? current?.categoryChanges ?? []).length ? '<p class="category-update-note">Category boundaries or descriptions were updated in this publication. <a href="/changelog/">Read the category corrections</a> before comparing selections across snapshots.</p>' : ""}
    ${count ? `<ol class="changes">${changes.slice(0, 3).map((change, index) => `<li><span class="n">${String(index + 1).padStart(2, "0")}</span><span><a href="/picks/${encodeURIComponent(change.typeId)}/">${escapeHtml(change.typeName)}</a>: ${change.current ? `<b>${escapeHtml(change.current.name)}</b> <em>${change.reason === "task-definition-changed" ? "is selected under the updated task definition" : change.previous ? `replaces ${escapeHtml(change.previous.name)}` : modern ? "takes the leading place" : "takes the champion spot"}.</em>` : `<em>${modern ? "has no leading reviewed option" : "the champion spot is vacant"}${change.reason === "task-definition-changed" ? " under the updated task definition" : ""}.</em>`}</span></li>`).join("")}</ol>` : ""}
    <div class="split week-actions"><a class="link" href="/changelog/">See all weekly changes ${icon("arrow")}</a>
    ${shareLinks("This week's Omarchy plugin rankings, independently scored from Omarchy Plugins.", `${ORIGIN}/`, "Share this week on X")}
    </div>
  </section>`;
}

function weeklyDetails(rankings, weekly, method) {
  const count = rankings.types?.length ?? 0;
  const entries = (rankings.types ?? []).reduce((sum, type) => sum + Number(type.eligibleCount || 0), 0);
  const stat = (label, value) => `<div class="glass stat"><dt>${label}</dt><dd data-count="${value}">${value.toLocaleString("en-US")}</dd></div>`;
  return `<details class="week-data"><summary>Weekly totals and new listings ${icon("down")}</summary>
    <dl class="bento">
      ${stat("Categories", count)}
      ${stat(method.eligibility.reviewedTaskEvidence ? "Reviewed category entries" : "Category entries", entries)}
      ${stat(reviewedPresentation(method) ? "Leading-option changes" : "Champion changes", weekly.changes.length)}
    </dl>
    <p class="entry-note">Plugins in multiple categories count once in each.</p>
    ${publicationBaselineNote(weekly.baseline)}
    ${newListingsNote(rankings)}
    <div class="split"><a class="link" href="/methodology/">How rankings work</a>
    <a class="link" href="/feed/">Subscribe with RSS</a></div>
  </details>`;
}

function suggestedIdsFor(rankings, featured) {
  return new Set(suggestedTypes(rankings, featured, 5).map(type => type.id));
}

function homePage(rankings, history = []) {
  const method = snapshotMethodology(rankings);
  const modern = reviewedPresentation(method);
  const types = rankings.types ?? [];
  const weekly = weeklyChanges(rankings, history);
  const featured = featuredTypes(rankings, 5);
  const suggestedIds = suggestedIdsFor(rankings, featured);
  const collections = starterCollections(rankings, method);
  const catalogTypes = types.slice().sort(byCategoryName);
  const date = dateLabel(rankings.generatedAt) ? new Date(rankings.generatedAt).toLocaleDateString("en-GB",
    {day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}) : "";
  const body = `<div class="landing"><section class="hero"><div class="sky"></div><div class="wrap">
    <div class="eyebrow"><span class="dot"></span> Week ${escapeHtml(rankings.week?.split("-W")[1] ?? "pending")} <i>/</i> ${escapeHtml(date)}</div>
    <h1>Find your next<br> <em>Omarchy</em> plugin<span class="cursor"></span></h1>
    <p>Compare what plugins do, what they need and how they rank.</p>
    ${snapshotNotice(rankings)}
    <a class="heroSearch" id="finder" href="#catalog" data-open-palette>${icon("search",22)}<span>Search tasks, plugins or authors</span><kbd aria-hidden="true">Ctrl K</kbd></a>
  </div></section>
  <div class="wrap front">${front(rankings, method)}
  ${currentAvailabilityNotice(rankings)}
  ${weeklySummary(rankings, weekly)}
  ${weeklyDetails(rankings, weekly, method)}
  ${
    featured.length
      ? `<details class="showcase"><summary>Today’s featured picks ${icon("down")}</summary>
    ${featured.map((type, slot) => showdownSection(type, slot, method)).join("")}
    ${
      featured.length > 1
        ? `<div class="supporting">
      ${featured.map((type, slot) => featureArticle(type, slot, method)).join("")}
    </div>`
        : ""
    }
  </details>`
      : ""
  }
  ${collections ? `<details class="collections"><summary>New to Omarchy? Explore starter collections ${icon("down")}</summary>${collections}</details>` : ""}
  <div class="outro"><div><h2>How are picks chosen?</h2><p>We check task evidence and requirements before scoring each plugin. No sponsorships or paid placements.</p></div><a class="link" href="/methodology/">Read the method ${icon("arrow")}</a></div>
  </div></div>
  ${catalog(catalogTypes, suggestedIds, method, setupAware(rankings))}`;
  return shell({
    title: "OmaPicks",
    description: modern ? "Reviewed Omarchy plugin options with task evidence, requirements, and weekly popularity comparisons." : "Independent weekly rankings of Omarchy plugins, one champion and one runner-up per app type.",
    pathname: "/",
    image: socialImage("OmaPicks weekly picks for Omarchy plugins"),
    body,
    headExtra: featured.length > 1 ? `${featuredBoot(featured.length)}\n  ${featuredSlotStyle(featured.length)}` : "",
    structuredData: {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "OmaPicks",
      url: ORIGIN,
      description: modern ? "Reviewed Omarchy plugin options with task evidence, requirements, and weekly popularity comparisons." : "Independent weekly rankings of Omarchy plugins, one champion and one runner-up per app type."
    }
  });
}

// The scoreboard between the two cards. The numbers are already printed in the comparison
// section; for reviewed snapshots the footer repeats that the score only orders the shortlist,
// and the "apart" badge appears only where legacy pages show a delta.
function scoreboard(type, method) {
  const { winner, runnerUp } = type;
  if (!winner || !Number.isFinite(winner.score)) return "";
  const modern = reviewedPresentation(method);
  const share = scoreShare(type);
  const lead = runnerUp ? scoreLead(winner, runnerUp) : null;
  const score = (candidate, win) => `<div class="score-pair"><span class="score-num${win ? " win" : ""}" data-count="${candidate.score.toFixed(3)}" data-decimals="3">${candidate.score.toFixed(3)}</span><span class="score-name">${escapeHtml(candidate.name.toLowerCase())}</span></div>`;
  return `<div class="glass scoreboard">
    <p class="kicker">combined popularity score</p>
    ${score(winner, true)}
    ${runnerUp && Number.isFinite(runnerUp.score) ? `<span class="score-vs" aria-hidden="true">VS</span>
    ${score(runnerUp, false)}
    ${share !== null && !modern ? `<div class="meter" role="img" aria-label="${escapeHtml(winner.name)} holds ${share}% of the combined score"><span style="--v: ${share}%"></span></div>` : ""}
    ${!modern && lead !== null && lead !== 0 ? `<span class="score-apart"><b>${escapeHtml(scorePercent(lead))}</b> apart</span>` : ""}` : ""}
    <span class="score-count">${modern ? `${type.eligibleCount} qualified ${type.eligibleCount === 1 ? "option" : "options"}` : competedLabel(type.eligibleCount)}</span>
    ${modern ? `<p class="score-note">Orders this reviewed shortlist; not a quality grade, confidence percentage or measure of task success.</p>` : ""}
  </div>`;
}

function shortlistNote(type, rankings, method) {
  if (!type.winner || !reviewedPresentation(method)) return "";
  if (!setupAware(rankings)) return type.runnerUp ? "" :
    `<p class="shortlist-note">One option currently qualifies for this task. Additional options appear after they meet the same task requirements.${recheckNote(type, " ")}</p>`;
  if (type.projection?.fallback) return "";
  const count = withSetup(type, method).length;
  if (count === 0) {
    const message = type.runnerUp ? "Setup is unavailable for all of this week’s choices."
      : type.winner.availability?.status === "unavailable" ? "This week’s only pick is currently unavailable."
      : type.winner.taskFit?.evidenceStatus === "recheck-pending" ? "This week’s pick keeps its place during a limited review period. Setup is paused."
      : type.winner.availability?.reason === "revision-changed" ? "This week’s only pick changed after review. Setup is paused until the update is reviewed."
      : "Setup for this week’s pick could not be confirmed.";
    return `<p class="shortlist-note warn">${message}</p>`;
  }
  if (!type.runnerUp) return `<p class="shortlist-note">One reviewed option this week.${recheckNote(type, " ")}</p>`;
  return count === 1 ? '<p class="shortlist-note">Only one weekly choice currently has setup available.</p>' : "";
}

function emptyShortlist(type, method) {
  const current = isV2Methodology(method);
  const reason = {
    calendar: "The shared task requires browsing events. A date grid alone is insufficient.",
    "idle-sleep": "A plugin needs to save both the inactivity timers and the actions they trigger.",
    audio: "A qualifying mixer must control both output and microphone volume and switch audio devices.",
    firewall: "A pick must let you inspect, add and remove host firewall rules. A firewall switch alone is insufficient.",
    "app-network-blocking": "A pick must show app connections and let you block and unblock an individual app. Domain blocks affect every program."
  }[type.id];
  return `<section class="glass shortlist-empty" aria-labelledby="shortlist-empty-heading">
    <h2 id="shortlist-empty-heading">${current ? "No community pick this week" : "No reviewed option yet"}</h2>
    <p>${current ? reason ?? "No plugin cleared the task and setup checks for this weekly shortlist." : "No candidate currently meets this task's review requirements. Research leads remain unranked until their capabilities and requirements are established."}</p>
    ${recheckNote(type)}<a href="/#catalog">Browse other tasks</a></section>`;
}

function typePage(type, rankings) {
  const method = snapshotMethodology(rankings);
  const modern = reviewedPresentation(method);
  const isV2 = method.scoring?.model === "v2";
  const displayed = displayedOptions(type, method);
  const third = displayed[2];
  const description = modern
    ? type.runnerUp ? `Compare reviewed ${type.name.toLowerCase()} options for Omarchy, their task evidence and requirements.`
      : type.winner ? `Review the documented capabilities and requirements of ${type.winner.name} for ${type.name.toLowerCase()} on Omarchy.`
        : `Follow the review of ${type.name.toLowerCase()} options for Omarchy; no candidate currently qualifies.`
    : `${type.winner ? type.winner.name : "No champion yet"} leads this week's ${type.name.toLowerCase()} ranking for Omarchy.`;
  const itemList = displayed.map((candidate, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: candidate.name,
    url: candidate.detailUrl
  }));
  const outcome = method.eligibility.taskCoherence && type.taskContract?.outcome;
  const pending = Number(type.pendingCount ?? 0);
  const podiumClass = modern && !type.runnerUp ? " single-option" : third ? " three-options" : "";
  const count = published(type).length;
  const howWePick = `<aside class="method-note reveal">
      <h2>How we pick</h2>
      <p>${escapeHtml(methodologyCopy(method).note)} <a href="/methodology/">Full scoring notes</a></p>
    </aside>`;
  const scores = scoreComparison(type, method, rankings.week);
  const body = `<nav class="split crumb breadcrumbs" aria-label="Breadcrumb"><a class="link back" href="/#catalog">${icon("back",16)} Browse categories</a>
      <span class="micro">${escapeHtml(dateLabel(rankings.generatedAt) ?? rankings.week)}</span></nav>
    <section class="type-intro">
      ${modern ? "" : `<p class="eyebrow">${weekLabel(rankings.week, rankings.generatedAt)}</p>`}
      <div class="split title"><h1>${escapeHtml(type.name)}</h1></div>
      <p class="intro">${escapeHtml(type.description)}.${modern ? "" : ` ${competedLabel(type.eligibleCount)} this week. This page shows the champion and runner-up.`}</p>
      ${snapshotNotice(rankings)}
      ${modern && type.id === "music" ? '<p class="hint">Using Spotify? These controls work with local players that expose MPRIS playback controls. They do not provide a Spotify client.</p>' : ""}
    </section>
    ${fallbackBanner(type)}
    ${builtInNote(type, method)}
    ${shortlistNote(type, rankings, method)}
    ${modern && (!isV2 || type.winner) ? `<div class="split factline">
      <b>${type.eligibleCount} qualified ${type.eligibleCount === 1 ? "option" : "options"}${type.eligibleCount > count ? `<small>${count} published</small>` : ""}</b>
      ${count > 1 ? `<button class="compareBtn" hidden data-open="pair">${icon("compare")} Compare${setupAware(rankings) && withSetup(type, method).length < 2 ? " weekly picks" : count > 2 ? " two" : ""}</button>` : ""}</div>
      ${type.eligibleCount > count ? '<p class="limit">The weekly shortlist includes the first two places and up to five more qualified options, in rank order. <a class="link" href="/methodology/">How we rank</a></p>' : ""}
      ${compareDialog(type,rankings)}` : ""}
    ${modern && !type.winner ? emptyShortlist(type, method) : modern ? `<div class="podium${podiumClass}">${optionCards(type, displayed, method, rankings)}</div>${rationale(type,method)}` : `<div class="podium${podiumClass}" data-animate>
      ${legacyCandidateCard(type.winner, "winner", { runnerUp: type.runnerUp, topScorer: type.topScorer, method, generatedAt: rankings.generatedAt })}
      ${scoreboard(type, method)}
      ${legacyCandidateCard(type.runnerUp, "runner-up", { method, generatedAt: rankings.generatedAt })}
      ${third ? legacyCandidateCard(third, "third", { method, generatedAt: rankings.generatedAt }) : ""}
    </div>`}
    ${modern ? moreTaskChoices(type, method, rankings) : ""}
    ${currentAvailabilityNotice(rankings)}
    ${type.winner ? `<p class="safe safety-notice">Installation and task completion have not been tested. A ranking is not an endorsement or a safety review. The command installs the repository's current code, not a verified snapshot. Inspect the plugin yourself before installing. <a href="/methodology/#safety">Read the full note</a></p>` : ""}
    ${modern ? `<details class="review-coverage"><summary>Review scope ${icon("down")}</summary>
      ${outcome && outcome !== type.description ? `<p class="task-outcome"><strong>Shared task:</strong> ${escapeHtml(outcome)}.</p>` : ""}
      <p>${pending} pending research ${pending === 1 ? "lead" : "leads"}. Pending matches have not been established as suitable alternatives. This is a reviewed shortlist, not an assessment of every marketplace listing.</p>
      ${type.runnerUp ? `<p>${isV2 ? "Quality and adoption scores order the reviewed options." : "Popularity orders the reviewed options."}</p>` : ""}
      ${howWePick}</details>` : ""}
    ${modern && type.runnerUp ? `<details><summary>Side-by-side summary ${icon("down")}</summary>${atAGlanceTable(type,method)}</details>` : ""}
    ${isV2 && scores ? `<details class="score-review"><summary>Scores and marketplace signals ${icon("down")}</summary>${scores}</details>` : scores}
    ${modern ? "" : moreTaskChoices(type, method, rankings)}
    ${authorBadge(type, rankings.week, method)}
    ${
      type.winner
        ? shareLinks(
            modern ? type.runnerUp ? `Compare ${type.winner.name} and other reviewed ${type.name} options on OmaPicks.` : `Explore ${type.winner.name}, a reviewed ${type.name} option on OmaPicks.` : `${type.winner.name} is this week's ${type.name} champion on OmaPicks.`,
            `${ORIGIN}/picks/${encodeURIComponent(type.id)}/`,
            "Share this ranking on X",
            "pill"
          )
        : ""
    }
    ${modern ? "" : howWePick}
    ${categoryNavigation(type, rankings)}`;
  return shell({
    title: `${type.name} plugins for Omarchy`,
    description,
    pathname: `/picks/${type.id}/`,
    image: { url: `/${categoryImagePath(type, rankings.week)}`, type: "image/png", width: 1200, height: 630,
      alt: `${type.name}: ${type.winner?.name ?? (modern ? "No reviewed option yet" : "No champion yet")}, ${type.runnerUp?.name ?? (modern ? "no additional reviewed option yet" : "no runner-up yet")} — OmaPicks ${rankings.week}` },
    body,
    structuredData: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: `${type.name} plugins for Omarchy`,
      numberOfItems: itemList.length,
      itemListElement: itemList
    }
  });
}

function retiredCategoryChanges(rankings) {
  const current = new Set(rankings.types.map((type) => type.id));
  return migrationsForSnapshot(rankings).flatMap((migration) => migration.changes)
    .filter((change) => change.retired && !current.has(change.from.id));
}

function categoryBridgePage(change, rankings) {
  const byId = new Map(rankings.types.map((type) => [type.id, type]));
  const successors = change.to.map((entry) => {
    const type = byId.get(entry.id);
    if (!type) throw new Error(`Missing category successor: ${change.from.id} → ${entry.id}`);
    return type;
  });
  return shell({
    title: `${change.from.name}: choose a task`,
    description: `${change.from.name} now has separate recommendations for distinct tasks.`,
    pathname: `/picks/${change.from.id}/`,
    image: socialImage(),
    body: `<nav class="split crumb breadcrumbs" aria-label="Breadcrumb"><a class="link back" href="/#catalog">${icon("back", 16)} Browse categories</a></nav>
      <section class="page-section category-bridge">
        <p class="eyebrow">Category update</p>
        <h1>${escapeHtml(change.from.name)} now has separate tasks</h1>
        <p class="page-lede">${escapeHtml(change.reason)}</p>
        <p>Choose the task you want to complete. Each shortlist uses its own reviewed requirements.</p>
        <div class="category-grid">${successors.map((type) => `<a href="/picks/${encodeURIComponent(type.id)}/"><strong>${escapeHtml(type.name)}</strong><span>${escapeHtml(type.description)}</span></a>`).join("")}</div>
        <p>Earlier snapshots retain their original category definitions. <a href="/changelog/">Read the publication history</a> or <a href="/#catalog">browse all current categories</a>.</p>
      </section>`
  });
}

function methodologyPage(rankings) {
  const method = snapshotMethodology(rankings);
  const isV2 = method.scoring?.model === "v2";
  const copy = methodologyCopy(method);
  const weights = Object.entries(method.weights)
    .map(
      ([metric, weight]) =>
        `<li><span>${escapeHtml(metricLabel(metric))}</span><span class="weight-track" aria-hidden="true"><span style="width:${Math.round(weight * 100)}%"></span></span><span class="pct">${Math.round(weight * 100)}%</span></li>`
    )
    .join("");
  const body = `<section class="page-section prose">
    <p class="eyebrow">Methodology v${escapeHtml(rankings.methodologyVersion)}</p>
    <h1>How the rankings work</h1>
    ${reviewedPresentation(method) ? `<ol class="method-overview">
      <li><a href="#qualification">Qualification</a> requires ${isV2 ? "active Omarchy compatibility, repository evidence for the task, and reviewed setup requirements" : "repository evidence for the task and a review of setup requirements"}.</li>
      <li><a href="#weights">${isV2 ? "Quality and adoption scores" : "Popularity scores"}</a> order the qualifying options using <a href="#data-sources">public data</a> about each plugin.</li>
      <li><a href="#safety">Marketplace verification</a> covers a past snapshot. We haven’t tested installation or audited the code for safety.</li>
    </ol>
    <details><summary>How the signals work together ${icon("down")}</summary><p>${escapeHtml(copy.lede)}</p></details>` : `<p class="page-lede">${escapeHtml(copy.lede)}</p>`}
    <p>OmaPicks refreshes its rankings once per ISO week. Your browser never calls the source APIs. ${reviewedPresentation(method) ? "Current availability is checked separately and can suppress an install action without changing the dated ranking." : "Each page is built from that week’s published snapshot."}</p>
    <p class="pullout">${isV2 ? "Task evidence establishes scope. Compatibility and requirements establish suitability. Quality and adoption scores order the reviewed options." : reviewedPresentation(method) ? "Task evidence establishes scope. Requirements establish suitability. Popularity orders the reviewed options." : "A plugin can win on evidence, not on being first to the registry."}</p>
    <h2 id="qualification">${reviewedPresentation(method) ? "Which options qualify" : "Who can compete"}</h2>
    <p>${escapeHtml(copy.eligibility)} Only plugins matching at least one focused app type compete; unmatched listings remain unranked instead of being forced into a catch-all category. Category eligibility requires evidence that the plugin directly performs the stated task. ${reviewedPresentation(method) ? "Names, descriptions and tags supply research leads. Qualification requires repository evidence at a recorded revision, reviewed installation requirements and current source checks; keyword matches alone never qualify." : "Names and descriptions supply that evidence; tags, supporting technologies, and incidental alerts do not qualify on their own."} A plugin can appear in several app types when it directly performs each task. ${method.eligibility.taskCoherence ? "Every ranked option must perform the same action on the same target and complete the category's minimum outcome. Joining a network is separate from hosting a hotspot; host firewall rules are separate from blocking an app's outbound traffic. Hardware, accounts and provider support remain explicit requirements." : "Computer batteries, peripheral batteries, and phone integration have separate categories; Bluetooth means device discovery, pairing, connections, or adapter controls. Audio codecs belong under Audio."} Assignments awaiting review remain unranked.</p>
    ${method.eligibility.taskCoherence ? `<p>Review has two distinct questions: does the source support the claimed capability, and does that capability complete the shared task? A narrow feature does not qualify merely because it relates to the same topic. Each assignment of a multipurpose plugin needs its own evidence. A category may show one reviewed option or none; extra places are never filled with tools for a different task. These are checks of documented scope, not installation or task-completion tests.</p>` : ""}
    <h2>The score</h2>
    ${method.eligibility.reviewedTaskEvidence ? `<p>Category matching supplies research leads. A recommendation needs a source-backed task decision in <code>data/task-reviews.json</code> that satisfies the category's minimum capabilities. ${isV2 ? "Native core and substantial secondary capabilities both qualify, with a modest 5% focus preference for dedicated core plugins." : "Native core and substantial secondary capabilities qualify equally."} Thin integrations are shown as related tools; pending, rejected and stale decisions cannot enter the podium. ${reviewedPresentation(method) ? "Repository identity, task contracts, and the recorded evidence determine validity. Listing changes enter reconciliation; changed supporting evidence needs re-review." + (method.eligibility.recheckGrace ? ` A previous pick whose repository changed keeps its place for up to ${method.eligibility.recheckGrace.publications} weekly publications, labelled re-check pending, while every reviewed passage still appears at the new commit and its manifest entry points and kinds are unchanged.${method.eligibility.suppressInstallInGrace ? " Install controls are paused until updated code is re-reviewed." : ""} After that it waits for the re-check like any other changed review.` : "") + " Shared plugin requirements accompany every task assignment." : "A changed name, description, repository or task contract invalidates the decision until review."} Reviews describe publicly documented capabilities, not installation testing. Requirements and limitations appear with each choice.</p>
    <p>Each capture includes the complete review file and its checksum. The priority queue includes new claims, previous picks with changed evidence and prospective challengers. These research scores cannot confer eligibility. ${isV2 ? "Signals are anchored globally across compatible marketplace listings with up to 25% within-category blending; scores remain evidence about the whole plugin, not measured adoption of an individual capability." : "Popularity is normalized within the reviewed cohort; it remains evidence about the whole plugin, not measured adoption of an individual capability."}</p>` : ""}
    <p>${copy.score}</p>
    <ul class="weight-list" id="weights" data-animate>${weights}</ul>
    ${copy.afterWeights.map((paragraph) => `<p>${paragraph}</p>`).join("\n    ")}
    <h2>Stability</h2>
    <p>${escapeHtml(copy.stabilityRule)}</p>
    <h2 id="data-sources">Data sources</h2>
    <p>OmaPicks calculates its rankings from two public feeds operated by Omarchy Plugins. The source services do not select, approve, or sponsor OmaPicks ${reviewedPresentation(method) ? "selections" : "winners"}.</p>
    <ul class="source-list">
      <li><strong><a href="https://plugins.omarchy.org/catalog.json">Plugin catalog</a></strong> — names, descriptions, authors, repositories, licenses, GitHub stars, maintenance dates, verification status, install availability, and preview locations.</li>
      <li><strong><a href="https://api.omarchyplugins.com/v1/stats">Engagement statistics</a></strong> — install-command copies, hearts, and views by plugin ID.</li>
      <li><strong><a href="https://plugins.omarchy.org/?sort=copies">Browsable marketplace</a></strong> — the human-readable original listings behind the catalog data.</li>
      <li><strong><a href="https://github.com/omacom/omarchy-plugin-marketplace/blob/main/registry.json">Marketplace registry</a></strong> — ${isV2 ? "retired plugin IDs, repository migration records, and source repository identities from the MIT-licensed marketplace source, used for feed validation, retirement explanations, and repository identity checks." : "the list of retired plugin IDs from the MIT-licensed marketplace source, used only to explain why a previous pick left the catalog. If it cannot be fetched, the change log says neutrally that the plugin is no longer listed."}</li>
      <li><strong><a href="https://plugins.omarchy.org/explorer-data.json">Explorer data</a></strong> — keyword clusters and nearest neighbours, read only by the report-only category discovery research; never used for eligibility or scores.</li>
      <li><strong><a href="https://github.com/omacom/omarchy">Omarchy</a></strong> — the built-in plugins named beside some categories, as listed in the catalog with their official commands. Built-ins are shown for context and never ranked.</li>
    </ul>
    <p>The feeds are fetched once during the weekly refresh; visitors never call them. Source timestamps, response metadata, SHA-256 checksums, metric contributions, and methodology version are included in the published <a href="/rankings.json">ranking snapshot</a>. Preview images remain attributable to their plugin authors and source marketplace. A failed or suspiciously small feed cannot replace the previous week.</p>
    <p>Each pick in the snapshot records its raw <code>metrics</code>, <code>normalized</code> signals, weighted <code>contributions</code>, <code>score</code>, <code>evidence</code> weight and <code>freshnessDays</code> (days since the last repository push). Newer snapshots also record <code>upstreamCheckStatus</code> (the latest marketplace check), <code>verificationCoverage</code> and <code>verificationMethod</code>, <code>metrics.copyViewRatio</code> (copies per detail view, capped at 100%) and <code>metrics.installRateLowerBound</code> (its Wilson lower bound, <code>null</code> below 20 views), <code>version</code>, <code>releaseTag</code>, <code>shippedAt</code> (the latest version-change or release observation, which is not the push date) and <code>listedAt</code>. Categories list Omarchy <code>builtIns</code>; <code>newListings</code> and <code>newListingsInterval</code> count eligible, classified listings added since the previous week's snapshot; and <code>source</code> records the catalog schema, upstream warning and built-in counts, and the retirement registry's status, count and checksum.</p>
    <h2 id="safety">Safety and responsibility</h2>
    <p>OmaPicks ranks public evidence of use and upkeep. It does not audit plugin source code, maintainers, or install behavior, and it does not certify that a plugin is safe, high quality, compatible, licensed for your use, or still maintained.</p>
    <p>${reviewedPresentation(method) ? "A reviewed option describes documented capabilities; it is not an installation test or warranty." : "A champion or runner-up listing is not an endorsement, recommendation, or warranty."} Before you install anything, inspect the repository, permissions, and marketplace listing yourself. You are responsible for what you run on your machine.</p>
    <p>Install commands fetch the repository's current code at the moment you run them. They are not bound to the commit the marketplace verified, even when that commit matched the latest upstream check, so a verification badge describes a past snapshot rather than what you will install. <a href="${VERIFICATION_POLICY_URL}">Marketplace verification policy</a>.</p>
  </section>`;
  return shell({
    title: "How the rankings work",
    description: "Eligibility, scoring weights, and weekly cadence used by OmaPicks.",
    pathname: "/methodology/",
    image: socialImage(),
    body
  });
}

// A same-methodology republish appends transitions in order, separately for each slot.
function selectionEvents(changes) {
  const last = new Map(changes.map((change, index) => [change.typeId, index]));
  const seen = new Set();
  return changes.map((change, index) => {
    const changedAgain = index < last.get(change.typeId);
    const repeatedCategory = changedAgain || seen.has(change.typeId);
    seen.add(change.typeId);
    return { ...change, changedAgain, repeatedCategory };
  });
}

function historyChanges(history) {
  return historyPublications(history)
    .slice()
    .sort((a, b) => String(b.week).localeCompare(String(a.week)) || String(b.generatedAt).localeCompare(String(a.generatedAt)))
    .map((snapshot) => ({
      week: snapshot.week,
      generatedAt: snapshot.generatedAt,
      methodologyVersion: snapshotMethodology(snapshot).version,
      anchor: publicationAnchor(snapshot),
      superseded: Boolean(snapshot.superseded),
      publicationBaseline: snapshot.publicationBaseline,
      modern: reviewedPresentation(snapshotMethodology(snapshot)),
      taskCoherence: Boolean(snapshotMethodology(snapshot).eligibility.taskCoherence),
      changes: selectionEvents(snapshot.changes ?? []),
      categoryChanges: snapshot.categoryChanges ?? [],
      // Snapshots before runner-up events were persisted have none recorded, not "no changes".
      runnerUpChanges: selectionEvents(snapshot.runnerUpChanges ?? [])
    }));
}

function publicationBaselineNote(baseline) {
  if (!baseline) return "";
  return `<p class="publication-baseline">The starting point was the <a href="/changelog/#${publicationAnchor(baseline)}">${escapeHtml(baseline.week)} publication from ${escapeHtml(dateLabel(baseline.generatedAt) ?? baseline.generatedAt)}</a> (methodology ${escapeHtml(baseline.methodologyVersion ?? snapshotMethodology(baseline).version)}).</p>`;
}

function privacyPage() {
  const body = `<section class="page-section prose">
    <p class="eyebrow">Privacy</p>
    <h1>How OmaPicks treats visitors</h1>
    <p class="page-lede">OmaPicks has no accounts, comments, advertising, or marketing trackers. The published pages are static files. Your browser does not receive an analytics script, analytics cookie, or analytics storage from this site.</p>
    <p>Optional share links open X in a new tab after you leave OmaPicks; this site does not load an X script. The Sponsor on GitHub link likewise opens GitHub in a new tab; this site does not load GitHub scripts.</p>
    <h2>Theme preference</h2>
    <p>The theme follows your device by default. If you switch themes, a light or dark preference appears in the page URL and follows internal links. Search terms stay in your browser.</p>
    <h2>Traffic measurement</h2>
    <p>To understand how many people use the site and which category pages are popular, Cloudflare's edge records a small server-side event for successful HTML page views. The browser is not asked to run extra code for this.</p>
    <p>Each event keeps the time it was recorded, the page path such as <code>/picks/network/</code>, and whether the request came from a person's browser or looked automated. Browser visits also keep a one-way identifier that is salted for that day. Raw IP addresses, user-agent strings, network operators, query strings, referrers, and device fingerprints are not stored. The daily identifier cannot follow a visitor across days or websites, so weekly or monthly visitor totals are estimates, not an exact headcount.</p>
    <p>Requests that look automated are counted separately so they do not inflate visitor numbers: known crawlers, clients that do not send a browser's page-load headers, link prefetches, and requests from large cloud-hosting networks. OmaPicks checks the user-agent against a local copy of the isbot crawler list. Changes to that list can change how a visit is classified. These automated events record only the reason and the page, never an identifier, and only one in ten is kept.</p>
    <p>Measurement is skipped entirely when a request sends Global Privacy Control or Do Not Track, or is not a successful HTML page. Events are processed by Cloudflare and retained for three months.</p>
    <h2>Search statistics</h2>
    <p>OmaPicks also reviews Google Search Console's aggregate search statistics, such as how often its pages appear in Google results and which searches lead to them. Google provides these figures; the site sends Google nothing about visitors.</p>
    <h2>Contact</h2>
    <p>Questions about this page can go to the ${outboundLink("https://github.com/BVisagie/omapicks/issues/new", "OmaPicks GitHub repository")}. Do not post sensitive personal information in a public issue.</p>
  </section>`;
  return shell({
    title: "Privacy",
    description: "How OmaPicks measures traffic without analytics cookies or a browser tracker.",
    pathname: "/privacy/",
    image: socialImage(),
    body
  });
}

function changelogPage(history) {
  const weeks = historyChanges(history);
  const modern = weeks.some((entry) => entry.modern);
  const selectionItem = (change, entry, label, second = false) => {
    const type = escapeHtml(change.typeName);
    const pick = change.current && `<strong>${escapeHtml(change.current.name)}</strong>`;
    let event;
    if (change.reason === "task-definition-changed") {
      event = `${pick ? `${pick} was the ${type} ${label}` : `${type} had no ${label}`} under the updated task definition.`;
      if (!second) event += " This is a category correction. A plugin with the same capabilities can qualify under one definition and fall outside the other.";
    } else if (change.kind === "displaced") {
      event = `${pick} replaced ${escapeHtml(change.previous.name)} ${second ? `as the ${type} ${label}` : `in ${type}`}.`;
    } else {
      event = pick ? `${pick} became the ${type} ${label}.` : `${type} had no ${label}.`;
    }
    const why = change.reason === "task-definition-changed" ? "" : removalSentence(change, { atPublication: entry.modern });
    return `<li>${change.changedAgain ? "In an earlier update that week, " : ""}${event}${why ? ` ${escapeHtml(why)}` : ""}</li>`;
  };
  const changeList = (entry) => {
    const label = entry.modern ? "leading reviewed option" : "champion";
    if (!entry.changes.length) return `<p>${entry.modern ? "The leading reviewed options are unchanged." : "No champion changes."}</p>`;
    // Keep a chain together, including a selection made after a vacancy.
    const firsts = entry.changes.filter((change) => !change.repeatedCategory && change.current && change.kind !== "displaced" && !change.previous);
    const updates = entry.changes.filter((change) => !firsts.includes(change));
    return `${firsts.length ? `<p class="timeline-summary">${firsts.length === 1 ? "1 category received its" : `${firsts.length} categories received their`} first ${label}.</p>
      <dl class="first-champions">${firsts.map((change) => `<div>
        <dt>${escapeHtml(change.typeName)}</dt>
        <dd><strong>${escapeHtml(change.current.name)}</strong></dd>
      </div>`).join("")}</dl>` : ""}
      ${updates.length ? `<ul class="change-list">${updates.map((change) => selectionItem(change, entry, label)).join("")}</ul>` : ""}`;
  };
  const runnerUpList = (entry) => {
    if (!entry.runnerUpChanges.length) return "";
    const label = entry.modern ? "second reviewed option" : "runner-up";
    return `<h3 class="timeline-subhead">${entry.modern ? "Other reviewed option changes" : "Runner-up changes"}</h3>
      <ul class="change-list">${entry.runnerUpChanges.map((change) => selectionItem(change, entry, label, true)).join("")}</ul>`;
  };
  const body = `<section class="page-section">
    <p class="eyebrow">Change log</p>
    <h1>What changed</h1>
    <p class="page-lede">${modern ? "Changes are listed in the order recorded for each selection. A place can change hands more than once during the week. Historical entries keep the terminology and rules used when they were published." : "When a champion is replaced, the previous week stays on disk. This page is built from those snapshots."}</p>
    ${weeks.length ? `<details class="publication-index">
      <summary>Jump to a publication ${icon("down")}</summary>
      <nav class="chips" aria-label="Publications">${weeks.map(entry =>
        `<a class="chip" href="#${entry.anchor}">${escapeHtml(entry.week)} · ${escapeHtml(dateLabel(entry.generatedAt) ?? entry.generatedAt ?? entry.week)}${entry.superseded ? " · Superseded" : ""}</a>`
      ).join("")}</nav>
    </details>` : ""}
    <div class="timeline">
      ${
        weeks.length
          ? weeks
              .map(
                (entry) => `<section class="glass reveal" id="${entry.anchor}">
                  <h2${entry.superseded ? "" : ` id="week-${escapeHtml(entry.week)}"`}>${weekLabel(entry.week, entry.generatedAt)}</h2>
                  <p class="publication-label">${entry.superseded ? "Superseded publication" : "Published snapshot"} · ${escapeHtml(dateLabel(entry.generatedAt) ?? entry.generatedAt ?? entry.week)} · methodology ${escapeHtml(entry.methodologyVersion)}${entry.superseded ? ". These events retain the judgments recorded at that publication; they do not describe current qualification." : ""}</p>
                  ${publicationBaselineNote(entry.publicationBaseline)}
                  ${entry.categoryChanges.length ? `<section class="category-corrections"><h3 class="timeline-subhead">Category corrections</h3><p>Task boundaries or descriptions were updated in this publication. Each entry distinguishes changed requirements from wording clarifications.</p><ul class="change-list">${entry.categoryChanges.map((change) => `<li><strong>${escapeHtml(change.from.name)}</strong>: ${change.kind === "split" ? `${change.retired ? "separated into" : "now distinguishes"} ${change.to.map((type) => `<a href="/picks/${encodeURIComponent(type.id)}/">${escapeHtml(type.name)}</a>`).join(", ")}` : change.kind === "clarified" ? "description clarified" : "minimum requirements updated"}. ${escapeHtml(change.reason)}</li>`).join("")}</ul></section>` : ""}
                  ${changeList(entry)}
                  ${runnerUpList(entry)}
                </section>`
              )
              .join("")
          : "<p>No weekly history has been published yet.</p>"
      }
    </div>
    <aside class="glass rss-callout">
      <p class="kicker">Follow the ranking</p>
      <h2>Get ${modern ? "weekly selection" : "champion"} changes in your reader</h2>
      <p>The RSS feed only publishes meaningful changes, so quiet weeks stay quiet.</p>
      <a class="text-link" href="/feed/">Subscribe via RSS</a>
    </aside>
  </section>`;
  return shell({
    title: "What changed",
    description: modern ? "Changes to the weekly OmaPicks reviewed selections." : "Champion replacements in the weekly OmaPicks rankings.",
    pathname: "/changelog/",
    image: socialImage(),
    body
  });
}

function badgeSvg(type, candidate, week, method) {
  const left = "OmaPicks";
  const right = `${candidate.name} · ${type.name} · ${week}`;
  const leftWidth = 78;
  const rightWidth = Math.max(140, Math.min(520, Math.round(20 + right.length * 6.6)));
  const width = leftWidth + rightWidth;
  const label = `${left} ${type.name} ${pickLabels(method).first.toLowerCase()}: ${candidate.name}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escapeHtml(label)}">
  <title>${escapeHtml(label)}</title>
  <defs>
    <clipPath id="badge">
      <rect width="${width}" height="20" rx="3"/>
    </clipPath>
  </defs>
  <g clip-path="url(#badge)">
    <rect width="${leftWidth}" height="20" fill="${BADGE_PALETTE.ink}"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${BADGE_PALETTE.accent}"/>
  </g>
  <text x="10" y="14.5" fill="${BADGE_PALETTE.bg}" font-family="'Cascadia Mono',ui-monospace,monospace" font-size="11" font-weight="700">${escapeHtml(left)}</text>
  <text x="${leftWidth + 8}" y="14.5" fill="${BADGE_PALETTE.bg}" font-family="'Cascadia Mono',ui-monospace,monospace" font-size="11">${escapeHtml(right)}</text>
</svg>
`;
}

async function write(relative, content) {
  const destination = path.join(DIST, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

async function readHistory() {
  const directory = path.join(ROOT, "data", "history");
  try {
    const files = (await readdir(directory)).filter((file) => /^\d{4}-W\d{2}\.json$/.test(file)).sort();
    return Promise.all(files.map(async (file) => JSON.parse(await readFile(path.join(directory, file), "utf8"))));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function feedEntries(history) {
  const occurrences = new Map();
  // Allocate identifiers oldest first so a later return to the same place keeps both items.
  const publications = historyChanges(history).reverse().map((snapshot) => {
    const context = { week: snapshot.week, modern: snapshot.modern, generatedAt: snapshot.generatedAt,
      methodologyVersion: snapshot.methodologyVersion, superseded: snapshot.superseded, anchor: snapshot.anchor };
    const pickEntry = (change, second = false) => {
      const guid = `${snapshot.week}:${second ? "runner-up:" : ""}${change.typeId}:${change.current?.id ?? "vacant"}`;
      const occurrence = (occurrences.get(guid) ?? 0) + 1;
      occurrences.set(guid, occurrence);
      return { ...change, ...context, slot: second ? "runner-up" : "winner", guid: occurrence === 1 ? guid : `${guid}:${occurrence}` };
    };
    return [
      ...(snapshot.categoryChanges.length ? [{ ...context, categoryChanges: snapshot.categoryChanges }] : []),
      ...snapshot.changes.map((change) => pickEntry(change)),
      ...(snapshot.taskCoherence ? snapshot.runnerUpChanges.map((change) => pickEntry(change, true)) : [])
    ];
  });
  return publications.reverse().flat()
    .slice(0, 100)
    .map((entry) => {
      const date = new Date(entry.generatedAt ?? NaN);
      const dated = !Number.isNaN(date.getTime());
      const label = entry.slot === "runner-up" ? "second reviewed option" : entry.modern ? "leading reviewed option" : "champion";
      if (entry.categoryChanges) {
        const changes = entry.categoryChanges;
        const count = (kind) => changes.filter((change) => change.kind === kind).length;
        return {
          modern: entry.modern,
          title: changes.length === 1 ? `${changes[0].from.name}: category tasks updated` : `Task categories updated: methodology ${entry.methodologyVersion}`,
          description: changes.length === 1 ? changes[0].reason
            : `${changes.length} category updates: ${count("split")} splits, ${count("narrowed")} minimum-requirement changes and ${count("clarified")} wording clarifications. Affected categories: ${changes.map((change) => change.from.name).join(", ")}. The publication history records every decision and preserves earlier definitions.`,
          path: `/changelog/#${entry.anchor}`,
          guid: `${entry.week}:categories:${entry.methodologyVersion}`,
          publishedAt: dated ? date.toISOString() : "",
          published: dated ? date.toUTCString() : ""
        };
      }
      return {
        modern: entry.modern,
        title: (entry.current
          ? `${entry.current.name} became the ${entry.typeName} ${label}`
          : `${entry.typeName} ${label} spot became vacant`) + (entry.changedAgain ? " (changed again that week)" : "") + (entry.superseded ? " (superseded publication)" : ""),
        description: (entry.superseded ? `Recorded at the superseded ${dateLabel(entry.generatedAt) ?? entry.week} publication under methodology ${entry.methodologyVersion}. ` : "") + (entry.reason === "task-definition-changed"
          ? `${entry.current ? `${entry.current.name} was selected${entry.slot === "runner-up" ? " as the second reviewed option" : ""}` : `No ${label} was selected`} under the updated ${entry.typeName} task definition. This publication corrects the category comparison.`
          : !entry.current
          ? `${entry.typeName} had no ${label} at that point.`
          : entry.previous
            ? `${entry.current.name} replaced ${entry.previous.name}.`
            : `${entry.current.name} became the ${label}.`),
        path: `/changelog/#${entry.superseded ? entry.anchor : `week-${entry.week}`}`,
        guid: entry.guid,
        publishedAt: dated ? date.toISOString() : "",
        published: dated ? date.toUTCString() : ""
      };
    });
}

function feedPage(entries, modern = entries.some((entry) => entry.modern)) {
  const title = modern ? "Weekly selection changes" : "Weekly champion changes";
  const description = modern ? "Changes to the weekly OmaPicks reviewed selections." : "Champion changes in the weekly OmaPicks rankings.";
  const body = `<section class="page-section">
    <p class="eyebrow">RSS feed</p>
    <h1>${title}</h1>
    <p class="page-lede">${description} Feed readers receive the same RSS 2.0 entries.</p>
    <p class="glass feed-subscribe"><strong>Subscribe:</strong> copy <a href="/feed.xml">${ORIGIN}/feed.xml</a> into your feed reader. ${copyControl("feed URL")}</p>
    <section class="feed-entries" aria-label="Recent changes">
      ${entries.length ? entries.map((entry) => `<article class="glass">
        ${entry.published ? `<time datetime="${escapeHtml(entry.publishedAt)}">${escapeHtml(entry.published)}</time>` : "<span></span>"}
        <div><h2><a href="${escapeHtml(entry.path)}">${escapeHtml(entry.title)}</a></h2>
        <p>${escapeHtml(entry.description)}</p></div>
      </article>`).join("") : `<p class="feed-empty">No ${modern ? "selection" : "champion"} changes have been published yet.</p>`}
    </section>
  </section>`;
  return shell({
    title,
    description,
    pathname: "/feed/",
    image: socialImage(),
    body
  });
}

function rss(entries, modern = entries.some((entry) => entry.modern)) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>OmaPicks weekly changes</title>
  <link>${ORIGIN}/changelog/</link>
  <description>${modern ? "Changes to the weekly OmaPicks reviewed selections." : "Champion changes in the weekly OmaPicks rankings."}</description>
  <language>en</language>
  ${entries
    .map((entry) => `<item><title>${xml(entry.title)}</title><link>${ORIGIN}${xml(entry.path)}</link><guid isPermaLink="false">${xml(entry.guid)}</guid>${entry.published ? `<pubDate>${xml(entry.published)}</pubDate>` : ""}<description>${xml(entry.description)}</description></item>`)
    .join("")}
</channel></rss>
`;
}

async function copyOptionalDirectory(source, destination) {
  try {
    await cp(source, destination, { recursive: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export function withAvailability(rankings, availability) {
  const projected = structuredClone(rankings);
  const method = snapshotMethodology(rankings);
  if (!reviewedPresentation(method)) return projected;
  const valid = [1, 2].includes(availability?.schemaVersion) && availability.rankingsGeneratedAt === rankings.generatedAt &&
    Number.isFinite(Date.parse(availability.generatedAt)) && availability.plugins && typeof availability.plugins === "object" && !Array.isArray(availability.plugins);
  projected.currentAvailability = valid ? {
    generatedAt: availability.generatedAt,
    catalogGeneratedAt: availability.catalogGeneratedAt,
    schemaVersion: availability.schemaVersion
  } : null;
  for (const type of projected.types) {
    const weekly = [type.winner, type.runnerUp, ...(type.alternatives ?? [])].filter(Boolean);
    for (const candidate of weekly) {
      const observation = valid ? availability.plugins[candidate.id] : null;
      if (observation && ["available", "unavailable", "unknown"].includes(observation.status) && Number.isFinite(Date.parse(observation.checkedAt))) {
        const cloned = structuredClone(observation);
        // Transition safety: legacy v1 availability observations lack omarchyCompat checks.
        // Preserve weekly rankings, mark compatibility unobserved, and withhold install actions.
        if (cloned.status === "available" && !cloned.compatibility) {
          cloned.status = "unknown";
          cloned.reason = "compatibility-unobserved";
          cloned.legacyAvailable = true;
          cloned.compatibility = { status: "unchecked", source: "marketplace", revision: null, observedAt: null, issues: [], issueSummaries: [], scanVersion: null };
        }
        candidate.availability = cloned;
      } else {
        candidate.availability = { status: "unknown", reason: "missing-observation", checkedAt: null };
      }
    }
    const slots = weekly.map((candidate, index) => ({ rank: index + 1, id: candidate.id, name: candidate.name, status: candidate.availability.status }));
    const availableSlots = slots.filter((slot) => slot.status === "available");
    const actionable = slots.filter((slot, i) => canShowInstallControl(weekly[i], method));
    const leadingAvailable = (setupAware(projected) ? actionable : availableSlots)[0] ?? null;
    const winnerStatus = type.winner?.availability?.status ?? null;
    type.projection = {
      weeklyCount: slots.length,
      availableCount: availableSlots.length,
      setupCount: actionable.length,
      unavailableCount: slots.filter((slot) => slot.status === "unavailable").length,
      unknownCount: slots.filter((slot) => slot.status === "unknown").length,
      leadingAvailable,
      fallback: type.winner && leadingAvailable && leadingAvailable.rank > 1
        ? {
            winnerStatus,
            winnerId: type.winner.id,
            winnerName: type.winner.name,
            availableRank: leadingAvailable.rank,
            availableId: leadingAvailable.id,
            availableName: leadingAvailable.name,
            checkedAt: projected.currentAvailability?.generatedAt ?? null
          }
        : null
    };
  }
  return projected;
}

function currentAvailabilityNotice(rankings) {
  if (!reviewedPresentation(snapshotMethodology(rankings))) return "";
  const at = rankings.currentAvailability?.generatedAt;
  return `<p class="availability-summary">Ranked ${escapeHtml(dateLabel(rankings.generatedAt) ?? rankings.week)} · ${at ? `Current availability observed <time datetime="${escapeHtml(at)}">${escapeHtml(dateLabel(at) ?? at)}</time><span data-availability-at="${escapeHtml(at)}"></span>.` : "Current availability has not been observed for this snapshot."}</p>`;
}

export async function render({ root = ROOT } = {}) {
  if (root !== ROOT) throw new Error("Custom render roots are not supported; pass fixture data to exported helpers instead");
  const rankings = JSON.parse(await readFile(path.join(ROOT, "data", "rankings.json"), "utf8"));
  if (!Array.isArray(rankings.types)) throw new Error("data/rankings.json has no types array");
  if (snapshotMethodology(rankings).eligibility.reviewedTaskEvidence) assertTaskQualifiedSnapshot(rankings);
  if (rankings.week !== null && !/^\d{4}-W\d{2}$/.test(rankings.week)) throw new Error(`Unsafe week: ${rankings.week}`);
  for (const type of rankings.types) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(type.id)) throw new Error(`Unsafe app type id: ${type.id}`);
    for (const candidate of [type.winner, type.runnerUp, ...(type.alternatives ?? [])]) {
      if (candidate && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(candidate.id)) {
        throw new Error(`Unsafe plugin id: ${candidate.id}`);
      }
    }
  }
  const history = await readHistory();
  const publications = historyPublications(history);
  for (const snapshot of publications) {
    if (snapshotMethodology(snapshot).eligibility.reviewedTaskEvidence) assertTaskQualifiedSnapshot(snapshot);
  }
  await rm(DIST, { recursive: true, force: true });
  await mkdir(path.join(DIST, "assets"), { recursive: true });
  await mkdir(path.join(DIST, "og"), { recursive: true });
  await cp(path.join(ROOT, "site", "styles.css"), path.join(DIST, assetUrls().styles.slice(1)));
  await cp(path.join(ROOT, "site", "app.js"), path.join(DIST, assetUrls().app.slice(1)));
  await cp(path.join(ROOT, "site", "search.js"), path.join(DIST, assetUrls().search.slice(1)));
  for (const image of ["day.png", "night.png"]) {
    await cp(path.join(ROOT,"site",image), path.join(DIST,"assets",image));
  }
  await cp(path.join(ROOT, "site", "icon.svg"), path.join(DIST, "assets", "icon.svg"));
  await cp(path.join(ROOT, "site", "icon-192.png"), path.join(DIST, "assets", "icon-192.png"));
  await cp(path.join(ROOT, "site", "icon-512.png"), path.join(DIST, "assets", "icon-512.png"));
  await cp(path.join(ROOT, "site", "icon-maskable-512.png"), path.join(DIST, "assets", "icon-maskable-512.png"));
  await cp(path.join(ROOT, "site", "favicon.ico"), path.join(DIST, "favicon.ico"));
  await cp(path.join(ROOT, "site", "apple-touch-icon.png"), path.join(DIST, "apple-touch-icon.png"));
  await cp(path.join(ROOT, "site", "placeholder.svg"), path.join(DIST, "assets", "placeholder.svg"));
  await cp(path.join(ROOT, "site", "og-home.jpg"), path.join(DIST, "og", "home.jpg"));
  await cp(path.join(ROOT, "site", "og-home.jpg"), path.join(DIST, "og", "terminal.jpg"));
  await copyOptionalDirectory(path.join(ROOT, "data", "assets", "plugins"), path.join(DIST, "assets", "plugins"));

  let availability = null;
  try { availability = JSON.parse(await readFile(path.join(ROOT, "data", "availability.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const currentRankings = withAvailability(rankings, availability);
  const searchMethod = snapshotMethodology(currentRankings);
  const suggestions = suggestedIdsFor(currentRankings, featuredTypes(currentRankings, 5));
  const index = currentRankings.types.slice().sort(byCategoryName)
    .map(type => searchRecord(type, searchMethod, suggestions.has(type.id)));
  await write("assets/catalog.json", JSON.stringify(index));
  const retiredCategories = retiredCategoryChanges(rankings);
  const entries = feedEntries(history);
  await write("index.html", homePage(currentRankings, history));
  await write("methodology/index.html", methodologyPage(rankings));
  await write("privacy/index.html", privacyPage());
  await write("changelog/index.html", changelogPage(history));
  await write("feed/index.html", feedPage(entries, reviewedPresentation(snapshotMethodology(rankings))));
  for (const type of currentRankings.types) {
    await write(`picks/${encodeURIComponent(type.id)}/index.html`, typePage(type, currentRankings));
    const weeklyType = rankings.types.find((entry) => entry.id === type.id);
    await write(categoryImagePath(type, rankings.week), renderSocialImage(weeklyType, rankings.week, { methodologyVersion: rankings.methodologyVersion }));
  }
  for (const change of retiredCategories) {
    await write(`picks/${encodeURIComponent(change.from.id)}/index.html`, categoryBridgePage(change, currentRankings));
  }
  for (const snapshot of publications) {
    for (const type of snapshot.types ?? []) {
      if (!type.winner) continue;
      await write(
        `badges/${encodeURIComponent(snapshot.week)}/${encodeURIComponent(type.id)}/${encodeURIComponent(type.winner.id)}.svg`,
        badgeSvg(type, type.winner, snapshot.week, snapshotMethodology(snapshot))
      );
    }
  }
  if (rankings.week && !history.some((snapshot) => snapshot.week === rankings.week)) {
    for (const type of rankings.types) {
      if (type.winner) {
        await write(
          `badges/${encodeURIComponent(rankings.week)}/${encodeURIComponent(type.id)}/${encodeURIComponent(type.winner.id)}.svg`,
          badgeSvg(type, type.winner, rankings.week, snapshotMethodology(rankings))
        );
      }
    }
  }

  const urls = ["/", "/methodology/", "/privacy/", "/changelog/", "/feed/", ...rankings.types.map((type) => `/picks/${type.id}/`), ...retiredCategories.map((change) => `/picks/${change.from.id}/`)];
  await write(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
      .map((url) => `<url><loc>${ORIGIN}${xml(url)}</loc></url>`)
      .join("")}</urlset>\n`
  );
  await write("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
  await write("feed.xml", rss(entries, reviewedPresentation(snapshotMethodology(rankings))));
  await write("rankings.json", `${JSON.stringify(rankings, null, 2)}\n`);
  await write(
    "site.webmanifest",
    `${JSON.stringify(
      {
        name: "OmaPicks",
        short_name: "OmaPicks",
        start_url: "/",
        display: "standalone",
        background_color: PALETTE.bg,
        theme_color: PALETTE.bg,
        icons: MANIFEST_ICONS
      },
      null,
      2
    )}\n`
  );
  await write(
    "_headers",
    // Cloudflare merges the headers of every matching rule rather than picking the most
    // specific one, so these patterns must not overlap: a broad /assets/* rule here would
    // attach a second Cache-Control to the immutable fingerprinted files.
    `/assets/styles-*.css\n  Cache-Control: public, max-age=31536000, immutable\n/assets/search-*.js\n  Cache-Control: public, max-age=31536000, immutable\n/assets/app-*.js\n  Cache-Control: public, max-age=31536000, immutable\n/assets/day.png\n  Cache-Control: public, max-age=604800\n/assets/night.png\n  Cache-Control: public, max-age=604800\n/assets/plugins/*\n  Cache-Control: public, max-age=604800\n/assets/icon.svg\n  Cache-Control: public, max-age=604800\n/assets/icon-*.png\n  Cache-Control: public, max-age=604800\n/assets/placeholder.svg\n  Cache-Control: public, max-age=604800\n/favicon.ico\n  Cache-Control: public, max-age=604800\n/apple-touch-icon.png\n  Cache-Control: public, max-age=604800\n/og/*\n  Cache-Control: public, max-age=86400\n/badges/*\n  Cache-Control: public, max-age=31536000, immutable\n/*.xml\n  Content-Type: application/xml; charset=utf-8\n`
  );
  await write("_routes.json", `${JSON.stringify(FUNCTION_ROUTES, null, 2)}\n`);
  await write(
    "404.html",
    shell({
      title: "Not found",
      description: "This OmaPicks page does not exist.",
      pathname: "/404.html",
      image: socialImage(),
      body: `<section class="page-section prose not-found"><p class="eyebrow">404</p><h1>This page isn't here</h1><p class="page-lede"><a href="/">Back to this week's picks</a></p></section>`
    })
  );
  return { typeCount: rankings.types.length, historyCount: history.length, output: DIST };
}

export function renderFixtureHome(rankings, history = []) {
  return homePage(rankings, history);
}

export function renderFixtureChangelog(history) {
  return changelogPage(history);
}

export function renderFixtureFeed(history) {
  const entries = feedEntries(history);
  const modern = history.some((snapshot) => reviewedPresentation(snapshotMethodology(snapshot)));
  return { page: feedPage(entries, modern), rss: rss(entries, modern) };
}

export function renderFixtureBadge(type, rankings) {
  return badgeSvg(type, type.winner, rankings.week, snapshotMethodology(rankings));
}

export function renderFixtureMethodology(rankings) {
  return methodologyPage(rankings);
}

export function renderFixtureType(type, rankings) {
  return typePage(type, rankings);
}

export function renderFixtureCategoryBridge(change, rankings) {
  return categoryBridgePage(change, rankings);
}

export function deriveChanges(previous, current) {
  return changesBetween(previous, current);
}
