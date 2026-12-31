# Category eligibility, evidence and review

A category is a task someone wants to accomplish. Under methodology 1.4.0 and 2.0.0+, define its action, target and minimum completed outcome before reviewing candidates. A recommendation needs active Omarchy compatibility (`ready` under 2.0.0+), an explicit capability review satisfying that shared task contract, pinned repository evidence, reviewed shared requirements (plus pinned manual setup instructions for root-plugin manual installs) and a recent matching source observation. Quality and adoption signals are scored only after qualification; they cannot compensate for an unrelated, incompatible or incomplete feature. See the [2.1.0 decision record](methodology-2.1.0.md), [2.0.0 decision record](methodology-2.0.0.md), [task-coherence decision record](methodology-1.4.0.md), [source-evidence rules](methodology-1.3.0.md) and [baseline investigation](categorization-investigation-2026-10-12.md).

## Discovery versus recommendations

Each type in `data/app-types.json` has a versioned `contract` with an outcome and `capabilitySets`. One complete capability set is the minimum for qualification. `include` and `nameInclude` patterns search names and descriptions separately for research leads. Tags, kind and upstream categories cannot qualify an assignment. Classifier 3 ignores explicit negation and matches contained in caption wording such as “the screenshot shows”. A real task claim elsewhere in that sentence still enters review: “the image shows a weather radar widget” supplies Weather Radar evidence, while the word “image” alone supplies no screen-capture evidence. Selected exclusions apply within matched clauses so unrelated capabilities do not cancel each other. Generic clauses must not cancel a real secondary feature. These checks reduce known errors; they do not establish semantic accuracy for arbitrary new prose.

Listing-specific judgments use `overrides.discoveryExclude` or `overrides.discoveryInclude`, keyed by plugin, category and exact name/description hash. They suppress or add a research lead for that captured listing and expire when its wording changes. A renewed judgment lists every reviewed wording's hash in `listingSha256`, so older captures replay unchanged; any unreviewed wording still expires it. They cannot veto a source-qualified or related assignment, bypass an explicit hold/rejection, or qualify a recommendation. The routine classification report and research-check summary identify expired records for cleanup or renewed review. Reviewers should remove redundant records when general rules correctly handle the listing. Keep a record that a dated report still needs for its captured wording, even when it should not cover the current one: it stays in the expired list, and removing it changes that report's replay.

Desktop Clocks uses sentence-scoped context so commas and semicolons do not detach a frequency reading from its CPU/GPU subject. Hardware terms, clock modifiers such as core/memory/boost/shader, frequency units and overclocking suppress ambiguous clock mentions unless the sentence also advertises a civil-time feature. Explicit time formats, date evidence and a clear desktop-clock subject preserve multipurpose leads; a bare bar location beside hardware words can remain ambiguous. Lock/saver-only clocks need a separate persistent bar or desktop clock claim: their own wallpaper or popup panel is insufficient. General location wording still supplies research leads, but the lock-context exception requires a separate desktop or bar claim, and the verb phrases “clock in via/from” do not supply clock-display evidence. Names and descriptions are still checked separately. Fresh-ID cases cover location qualifiers such as Omarchy, top bar and Waybar, plurals, hardware variants and mixed capabilities; hardware and lock exclusions are also tested when positive discovery patterns match.

`data/task-reviews.json` supplies the deterministic editorial decision. `qualified` core or substantial native secondary capabilities compete (equally in 1.4.0–1.5.0; with a modest 5% focus preference for dedicated `core` plugins in 2.0.0+). `related` integrations appear separately with their narrower scope; `rejected` assignments are excluded. Missing reviews and changed contracts or relevant sources enter the queue and cannot qualify. Metadata wording changes enter reconciliation; unchanged reviewed source can preserve only the existing capability judgment. Explicit `overrides.review` holds and `overrides.exclude` take precedence; an inclusion override alone cannot authorize a recommendation.

| Task | Direct fit | Insufficient scope |
| --- | --- | --- |
| Screen Capture | Create and export a screen image | A screenshot of the plugin's own interface |
| Screen Recording | Start, stop and save a recording | Recording status or a stop button for another recorder |
| Screen Brightness | Read and adjust display brightness | Physical lights; night light alone |
| Night Light | Adjust or schedule display colour temperature | A baby camera's night light |
| Network Connections | Operate network connections or adapters | Traffic measurements alone |
| Network Traffic | Read this computer's network throughput and connection activity | Remote router or firewall appliance monitors without local host traffic readings |
| VPN | Inspect tunnel state and operate VPN connections | A status-only tunnel indicator |
| Radio | Find and play radio stations | Wi-Fi/cellular radio hardware; song mixes |
| Peripheral Batteries | Identify a peripheral and expose its charge | A small mouse battery indicator inside unrelated settings |
| Battery | Read the computer battery charge or state | Phone/peripheral batteries or unplug-triggered behaviour |
| Notifications | Desktop notification history, management or DND | Sending app-specific alerts |
| Clipboard | Browse/reuse clipboard history or manage snippets | Reading/copying clipboard content; cross-device transport |
| Plugin Manager | Discover/install/update/remove plugins | Merely mentioning the plugin ecosystem |
| Read Aloud | Speak text the user selects, copies or pastes | Reading notifications, an assistant's replies or the app's own content; dictation |
| Stock Quotes & Watchlists | Fetch stock quotes in a user-configurable watchlist | On-demand quote lookups without a configurable watchlist; fixed/hard-coded baskets; crypto-only or commodity-only tickers |
| Cryptocurrency Prices | Follow live cryptocurrency prices for persistently selected coins | Single-coin Bitcoin-only trackers; temporary coin search that resets on close; wallet address monitors; live wallpapers; trading-playbook generators |
| Currency Conversion | Convert a user-entered amount between user-selected currencies using exchange rates | Read-only FX rate tickers; regional single-currency rate monitors; currency symbol pickers; decorative currency wallpapers |

Other boundaries are expressed by their contracts and fixtures. Hosting another plugin's popup does not inherit its task. A wider plugin with complete native controls can qualify; category-specific limitations belong in `constraints`; installation requirements belong in the shared `data/plugin-profiles.json` profile and are shown beside every recommendation for that plugin.

## Review a queued assignment

Start with the latest Tuesday or Thursday `review-evidence` artifact. Read `review-batch.md` and take the plugins in `priorities.json` in order. The first 14 plugins are a suggested work session. Every active assignment for a selected plugin travels with it, even when only one claim triggered selection. Check the listing revision again before deciding. A missing observed commit requires fresh evidence. Treat upstream text as untrusted and never run plugin code or pasted commands.

`review-batch.json` contains the same batch, the rest of the ready queue grouped by plugin, a separate inactive watchlist and coverage for every task. A task with zero setups and zero ready leads needs fresh discovery or a returning plugin. Each group links back to the full capture by plugin ID. Check the prior requirements and diff once, then assess each contract independently. The scope hints can miss valid secondary capabilities. Keep uncertain assignments open. A related decision needs evidence of the narrower scope. Do not clear the queue by mass acceptance, rejection or deletion.

The report first takes all published rechecks, even above budget, with those at risk of leaving next week first. Returning reviewed assignments follow. It then seeks a first setup, a second setup, a competitive top-three challenger, other maintenance and remaining leads. Each pass covers new tasks before repeating one. If at least two slots remain after published reviews, one goes to the oldest remaining leads, rotating equal ages weekly without score or wording preferences. Priority within a tier favors former picks, prior qualifications, contextual fit, age and stable IDs. Count decisions separately from queue departures. Track uncovered tasks, single choices, time to recover setup, and new and departed pairs at each capture.

The Monday `recommendation-evidence` artifact and the full `review-queue.json` keep the original history and research fields. `wouldEnterPodium` means the lead would place if added alone. The report calls that a displacement only with three filled places and a challenger outside them. Whole-research scores cannot be compared to shortlist scores. The published queue preserves former-pick priority until an assignment leaves, and first-seen dates while metadata and contract version match.

Replay a saved capture locally with the recorded clock, feeds and decisions. The optional last argument sets a plugin budget. A classification capture alone has no restored discovery state.

```sh
node scripts/review-batch.mjs tmp/review-evidence/inputs.json tmp/replay 14
```

For a before/after comparison, save a dry-run capture before editing. Run another dry run after the decisions to obtain fresh source observations. Use one clock on or after both captures, one catalog and one stats feed for both sides. Check that observed commits still match. When the feed changes, revalidate the baseline before attributing differences to the review. Pass the new profiles and observations explicitly to `compare:task-fit`. Never backdate a decision to fit an older capture.


### Re-check a changed pick

A qualified review is tied to one commit and evaluated via `evidenceObservations` (`schemaVersion: 2` under Methodology 2.0.0+), with per-assignment citation isolation and a complete sensitive-file policy evaluated before documentation exclusions. Two mechanically provable non-material cases auto-revalidate (`revalidated-non-material`) without holding the pick: an unchanged relevant implementation tree, or a canonical `manifestPath` `version`-only patch with zero non-manifest implementation or sensitive changes (queued for routine audit at 60 days and expiring at 90 days from the editorial `reviewedAt` date). Any other implementation, manifest, sensitive-file or cited-document change requires editorial re-review (`stale-source`).

When a previously displayed pick changes non-sensitive implementation code while keeping `ready` compatibility, `passed` health, verification coverage above `unverified`, identical `manifest.entryPoints` and `kinds`, identical installation mode, verbatim uniquely matched citations, and the same repository owner, it keeps its dated weekly placement for up to two cumulative publication weeks (`recheck-pending`, tracked durably via `graceHistory` in `data/task-review-queue.json`) while suppressing its install control until re-reviewed. Repository renames and transfers recorded in `registry.json` (`repositoryMigrations`) are validated by `build/migrations.mjs` (plus authenticated GitHub REST checks during evidence capture); same-owner renames propose explicit editorial repinning, while cross-owner transfers are held until trust and requirements are re-reviewed.

Every Review evidence run writes `recheck/proposal.md` and `proposal.json` to its artifact for queued assignments that were recent picks or podium entrants (with `--recover` available to triage stale ready reviewed plugins and migration repins by risk tier). Picks still on the site come first, and the proposal opens with those that leave at the next publication unless re-checked. For each plugin the proposal lists the commit range, risk tier, changed files, manifest keys that changed besides `version`, and whether every cited passage still appears word for word at the new commit.

"Passages unchanged" is not a review. Read the changes and confirm that the task still completes and the requirements still hold. Then re-pin the plugins you checked:

```sh
npm run review:recheck -- --input tmp/review-evidence/inputs.json --queue tmp/review-evidence/review-queue.json
npm run review:recheck -- --input tmp/review-evidence/inputs.json --recover
npm run review:recheck -- --apply tmp/review-recheck/proposal.json --accept <pluginId>,<pluginId> --reviewed-at YYYY-MM-DD
node scripts/capture-review-evidence.mjs
```

`--apply` moves a plugin's task reviews and shared requirements to the new commit together and keeps their decisions, capabilities and constraints. It refuses a plugin whose cited passages changed: write a new review for it with new passages, as below. Leave out any plugin you did not read, so it stays queued.

`capture-review-evidence.mjs` checks every pinned task, profile, and manual `installationSource` citation's file hash and line ranges. A citation whose repository no longer exists cannot be checked. It is listed under `unavailable` and does not fail the check, because the weekly source observation already makes that plugin ineligible. Any other fetch failure, hash difference or changed passage fails it.

For each assignment, inspect the captured listing, contract, upstream documentation and plausible counterexamples. Record separately whether the source supports the capability and whether that capability completes the category's outcome on the stated target. Check the full qualified cohort, not only the current leading pair. Do not relax a task definition to retain an incumbent or fill a second card. Record provider, hardware, setup and scope requirements. Use immutable repository passages for every recommendation. Catalog evidence can support research triage, related scope or rejection but cannot qualify a source-reviewed recommendation. Do not claim an installation test unless one was performed.

Create an explicit JSON decision array:

```json
[
  {
    "pluginId": "example.capture",
    "typeId": "screenshots",
    "decision": "qualified",
    "role": "core",
    "capabilities": ["capture-image", "export-image"],
    "constraints": ["Requires the documented native capture utilities."],
    "reason": "Creates a region screenshot and saves the image for reuse.",
    "reviewedAt": "2026-10-29",
    "provenance": "repository-evidence",
    "source": {
      "url": "https://github.com/example/capture/blob/0123456789abcdef0123456789abcdef01234567/README.md",
      "revision": "0123456789abcdef0123456789abcdef01234567",
      "path": "README.md",
      "evidence": "The exact supporting passage from the reviewed README."
    }
  }
]
```

Use the exact capability names from the task contract. The helper binds explicit judgments to captured metadata and the contract version; it cannot invent approvals:

```sh
npm run review:tasks -- --input /path/to/inputs.json --decisions /path/to/decisions.json \
  --taxonomy data/app-types.json --existing data/task-reviews.json --output tmp/task-review-proposal.json
# Inspect the proposal, then incorporate reviewed decisions in data/task-reviews.json.
npm run refresh -- --dry-run
jq '.evidenceObservations' tmp/classification-audit/inputs.json > tmp/observations.json
npm run compare:task-fit -- --input /path/to/aligned-baseline.json \
  --profiles data/plugin-profiles.json --observations tmp/observations.json
npm run check
npm run test:e2e
```

Record shared requirements with `requirementsStatus: "reviewed"`, a review date and pinned `sources` in `data/plugin-profiles.json`; use `unknown` when they have not been reviewed. For manual-setup root plugins (`repositoryLayout: "root-plugin"` with `installAvailable: false`), also record `installationMode: "manual"`, an HTTPS `instructionsUrl`, and a pinned, SHA-256-verified `installationSource` citation at the same reviewed commit. All task, requirement, and manual-install sources for a plugin must refer to the same reviewed commit so source comparison is coherent. A new qualification alone cannot bypass a missing requirements or manual-install review.

A contract version identifies qualification requirements. Change the version whenever the required action, target or completed outcome changes meaning, even if the capability identifiers could be reused. A wording clarification that preserves those requirements does not invalidate existing reviews; its publication event must say so explicitly.

The default proposal output is research only. Omitting a source records the captured catalog checksum, listing URL, and the actual description (or name) with its catalog index and plugin ID. Evidence must point to the passage supporting that assignment's decision, including related or rejected scope; a category's capability template or the reviewer's rationale is not a source passage. Repository judgments must include their actual source revision and passage location. Metadata hashes bind name, description and repository, not maintenance dates or engagement. Source-tree observations automatically detect changes to relevant implementation files, manifests, dependencies and cited documents even when metadata stays unchanged. Changes need explicit re-review. Trees do not prove runtime behavior or detect changes in external services.

## Capture and replay

```sh
npm run audit:classification
npm run audit:classification -- --input /path/to/inputs.json --output tmp/classification-replay
npm run compare:task-fit -- --input /path/to/baseline-inputs.json
```

The audit writes inputs, JSON/Markdown reports and compact membership state under its output directory. Refresh also writes a priority queue and persists state/queue only on publication. Captures include full feeds, taxonomy, reviews, shared requirements, source observations (including failures), prior rankings/state/review queue, clock, classifier/methodology versions and code revision. Classifier 2 and 3 replay under their recorded methodologies; unknown versions fail. The task migration comparison preserves baseline taxonomy, reviews and selection as well as identical feeds/time. A taxonomy-only `--baseline` comparison remains supported for legacy methods; current eligibility migrations require `compare:task-fit` rather than silently reusing new decisions for the old taxonomy.

Dry runs write research artifacts but never change `data/` or published assets. Same-week publication skips fetching only when taxonomy, classifier, review and shared-requirement hashes match. A methodology-only change requires the next week or explicit `--republish`; deliberate republishes keep earlier events under the same methodology; a methodology migration starts its own event set and archives the superseded publication in the week's history file. The event set records its immediate publication baseline, and the changelog retains each publication's dates and methodology. Monday and Tuesday/Thursday artifacts are retained for 90 days and uploaded on failures when present. Validated inputs are written before qualification so malformed reviews can be investigated without publishing them.

## Global eligibility and new categories

All recommendation and discovery paths share HTTPS repository, health (`passed` required under 2.0.0), compatibility (`omarchyCompat.status === "ready"` required under 2.0.0) and structural installability checks (CLI command or `root-plugin` manual candidate). Suites, failed/unreachable marketplace checks and `needs-fixes`/`unchecked` compatibility listings are excluded immediately; successful later checks restore eligibility. Omarchy built-ins are shown separately and never ranked. The optional retirement and migration registry (`registry.json`) labels departures and validates repository renames/transfers without blocking refresh.

Changelog reasons distinguish a related tool's narrower scope, an assignment awaiting qualification, a pick being re-checked after its repository changed, and a real category exit. Pending, stale or held evidence removes recommendation eligibility immediately, but does not establish that the plugin stopped matching the task. Under 1.5.0 and 2.0.0, a previously displayed pick whose non-sensitive repository code changed keeps its dated weekly placement for up to two cumulative weekly publications (`recheck-pending`), while every cited passage still appears at the new commit and its manifest `entryPoints` and `kinds` are unchanged (2.0.0 also pauses install controls during grace and persists cumulative grace across displacements via `graceHistory` in `data/task-review-queue.json`). See the [1.5.0](methodology-1.5.0.md) and [2.0.0](methodology-2.0.0.md) decision records. Global health, compatibility and retirement reasons take precedence. Refresh captures include the decisions needed to replay these reasons offline; historical events keep their recorded reasons across later republishes.

Category expansion normally needs a distinct task and at least three eligible repositories across two owners. Correcting an existing incoherent comparison may instead produce a sparse shortlist: record the corrective split and its evidence, show one option or abstain, and keep unreviewed replacements pending. This exception never waives per-assignment qualification. Check direct capability evidence, record the editorial decision in `data/category-discovery.json`, and update search/navigation. Lexical probes never authorize publication; owner diversity is not proof of independent authorship. The October 12 additions and stable route mapping are documented in [methodology 1.2.0](methodology-1.2.0.md); the October 30 corrective migration is documented in [methodology 1.4.0](methodology-1.4.0.md).

Tests include real catalog positive/negative fixtures, source-backed missed purposes, negation/preview references, native secondary versus integration scope, invalid/stale decisions, immediate incumbent removal, canonical selection, queue aging, legacy replay and feed/refresh safeguards. Browser checks cover evidence/requirements, related choices, snapshot age, navigation, accessibility and mobile layouts. This verifies encoded behavior, not the accuracy of all unreviewed catalog prose.

For category migrations, also run `node scripts/audit-discovery-recall.mjs`. Its frozen publication catalog retains baseline classifier, queue and shortlist assignments. Independently authored expectations in `test/fixtures/discovery-expectations.json` specify each appropriate destination, exact listing evidence and a metadata hash. The audit checks every split candidate reached by baseline rules, the initial proposal, preserved intermediate proposal routes or current rules with and without per-plugin overrides, including candidates introduced only after the split. It also checks changed routes in retained categories and named regressions. Missing and unexpected destinations are checked even when another successor matches. Source-reviewed membership is reported separately. Author expected targets from the listing evidence. The current audit covers all expectations, including new leads for existing categories.

The 30 October replay uses the source reviews captured that day and today's matching rules for the original categories. It checks the current listing exceptions for the plugin and task pairs curated at the time. The report's assignment IDs select the corresponding independent expectations from the fixture. Later editorial additions belong in the current audit. Leave the dated report unchanged and run the audit without `--write`. A narrow new contract must not hide valid candidates through spelling or wording regressions.

The curated destination check includes explicit editorial exceptions, some based on the same judgments as its expectations. Zero curated mismatches therefore verifies that those judgments are implemented; it is not independent evidence of lexical precision. The separate `rulesOnly` totals remove every per-plugin override and source decision, reporting missing and unexpected routes and precision within this reviewed inventory. Neither measure estimates recall or precision across the full catalog. Fresh-ID regression tests also remove all overrides so known exceptions cannot hide rule defects.
