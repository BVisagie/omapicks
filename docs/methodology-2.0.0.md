# Methodology 2.0.0: compatibility-gated, quality-led recommendations

Methodology 2.0.0 aligns OmaPicks with the Omarchy Plugin Marketplace's recurring 30-day QA and compatibility lifecycle, repairs the stale-source eviction bias that removed actively maintained plugins, and replaces cohort-local popularity scaling with a globally anchored, quality-led scoring model.

## Why this version exists

Comparing the published `2026-W51` snapshot against the live marketplace catalog captured at `2026-12-16T12:41:38.314Z` exposed four structural failures under 1.5.0:

1. **Incompatible and delisted recommendations:** Only 17 of 73 categories had a leading pick that was still live and marked `omarchyCompat.status === "ready"` (24 winners were delisted during the marketplace QA cleanup, 27 failed Qt 6.12 / Omarchy 4.5+ static checks as `needs-fixes`, 4 were empty, and 1 lacked a scan). Only 3 of 73 categories displayed two or more compatible choices.
2. **Stale-source inversion:** Actively developed plugins that shipped Omarchy 4.5/4.6+ fixes changed their repository trees and were evicted as `stale-source`, while stagnant plugins kept their pins. Among 192 unique repository-evidenced qualified plugins in `data/task-reviews.json`, unchanged commits were 27.6% `ready` (median push age 61.7 days) whereas updated commits evicted as `stale-source` were 66.2% `ready` (median push age 7.6 days).
3. **Cohort-local scaling distortion and 50% upward shrinkage:** Under 1.0.0–1.5.0, sparse engagement pulled raw counts toward 0.5 and 70% within-category percentiles swung sharply when a single listing entered or left a small category. On the December 16 capture, adding one zero-engagement plugin to a two-plugin cohort shifted an existing plugin's score by `0.232338`.
4. **Excluded manual-install plugins:** Valid `root-plugin` repositories that require manual setup steps (rather than a single `omarchy plugin add` command) were excluded outright instead of being eligible after pinning and reviewing their documented installation instructions.

## Eligibility and compatibility gates

A listing must pass all of these gates before competing in a category:

- **Marketplace health (`upstreamCheckStatus === "passed"`):** Absent, `failed`, and `unreachable` check states do not qualify.
- **Tri-state Omarchy compatibility (`omarchyCompat.status === "ready"`):** Upstream static QML scan results are modeled explicitly as `ready`, `needs-fixes`, or `unchecked`. Both `needs-fixes` and `unchecked` (omitted/oversized/missing) listings are excluded from recommendations.
- **Structural installation layout:** Built-in Omarchy modules (`sourceType === "builtin"`) and multi-plugin shell suites (`repositoryLayout === "suite"`) are excluded. Standard command-install plugins (`installAvailable === true` with a non-empty `installCommand`) and valid `root-plugin` manual-setup candidates (`repositoryLayout === "root-plugin"`, `installAvailable === false`, root `manifest.json`) are structurally eligible for classification and research.
- **Reviewed installation evidence for manual-root recommendations:** A manual-setup `root-plugin` can only enter published recommendations when its `data/plugin-profiles.json` entry includes a pinned `installationSource` citation with a 64-character hex `sha256` digest string at the same commit and repository as its task and requirements reviews, bound verbatim to `installation.instructionsUrl` (raw-byte content hash verification against the pinned commit runs in `scripts/capture-review-evidence.mjs`), and its installation mode has not switched (`command` ↔ `manual`) since review.
- **Stage 4 repository migration validation:** Migrated repositories recorded in `registry.json` (`repositoryMigrations` and `sources[].repositoryIdentity`) are verified offline in daily availability (held as `unknown` / `repository-migrated-review`) and verified against GitHub REST metadata and commit reachability with redirect rejection during weekly evidence capture. Migrations never auto-qualify: same-owner renames require editorial repinning, and cross-owner transfers require an explicit trust and requirements review.

## Source evidence v2 and hardened cumulative grace

Methodology 2.0.0 introduces `evidenceObservations` `schemaVersion: 2`, evaluated by a single pure function (`evaluateSourceObservation`) shared by `explainTaskFit` and `assertTaskQualifiedSnapshot`:

- **Fail-closed sensitive-file policy before doc/media exclusions:** Only regular `100644` blobs outside dot-directories and sensitive directories (including scripts, hooks, CI, packaging, privilege/service directories, and ecosystem build directories such as `magefiles/`, `xtask/`, `buildSrc/`, `build/`, `cmake/`, `gradle/`, `meson/`, `bazel/`, `autotools/`, `build-aux/`, `nix/`, and `hack/`) that match the plugin's validated canonical `manifest.json` path (`manifestPath`, serialized independently on `2.0.0` snapshot candidates and restricted to `manifest.json` outside dot-directories and sensitive directories), plain documentation/media/legal assets, harmless dotfiles (`.gitignore`, `.gitkeep`, `.editorconfig`, `.nomedia`), or explicit non-build UI/compiled source extensions (`.qml`, `.qss`, `.css`/`.scss`/`.sass`/`.less`, `.c`/`.cpp`/`.h`/`.m`/`.mm`, `.rs`, `.go`, `.zig`, `.vala`/`.vapi`, shaders, and `.po`/`.pot`/`.qm`/`.ftl`, excluding build/install/setup/configure basenames such as `build*.rs`/`.zig`/`.go`/`.c`/`.h`/`.cpp`/`.m`, `magefile*.go`, `nob.c`/`nobuild.c`, and `install*`/`setup*`/`configure*`/`autogen*`) are non-sensitive. Any executable (`100755`), symlink (`120000`), submodule (`commit`), build manifest, lockfile, script, CI workflow/action, shell config, service/privilege file, non-canonical `manifest.json`, or any other file class outside the allowlist is recorded in `sensitiveChanges` regardless of directory and blocks both non-material auto-revalidation and grace. `evaluateSourceObservation` re-validates recorded file classifications, canonical `manifestPath`, and manifest diff proofs against the same allowlist up front before accepting any qualifying branch.
- **Per-assignment citation isolation:** Shared profile citations (`profileCitations`), manual `installationSource` citations (`installationCitation`), and per-category task citations (`assignments[typeId]`) are tracked separately, so an edit to a document cited only by Category B does not invalidate Category A.
- **Non-material auto-revalidation (`revalidated-non-material`):** A new commit auto-revalidates only when `sensitiveChanges` is empty, all relevant citations are byte-and-mode identical, and either no implementation file changed (uncited plain docs/media only) or only the `"version"` field changed in the canonical `manifestPath`. Auto-revalidation never refreshes editorial `reviewedAt`; it queues an `audit-due` reminder at 60 days and expires into `stale-source` at 90 days from the actual editorial review date.
- **Hardened cumulative grace (`recheck-pending`):** A previously displayed pick (slots 1–3) whose non-sensitive implementation code changed keeps its dated weekly placement for fewer than 2 weekly publications only if `upstreamCheckStatus === "passed"`, `omarchyCompat.status === "ready"`, `verificationCoverage !== "unverified"`, listing metadata and installation mode are unchanged, `sensitiveChanges` is empty, canonical manifest `entryPoints` and `kinds` are unchanged, and every cited passage appears verbatim and uniquely at the new commit. Cumulative grace start dates (`graceHistory`) persist in `data/task-review-queue.json` keyed by `(pluginId, typeId, reviewRevision, contractVersion)` so temporary displacement cannot reset the two-week clock. While in `recheck-pending`, community install controls are suppressed because the new code is unreviewed.

## Scoring 2.0.0

Scores stay strictly on `[0, 1]` and are computed once per snapshot against global reference populations derived from the live catalog:

- **`Ref_all`:** All structurally eligible community listings with `upstreamCheckStatus === "passed"` and `omarchyCompat.status === "ready"` (`3,246` on the December 16 capture).
- **`Ref_cmd`:** The command-install subset of `Ref_all` (`2,354` on the December 16 capture).

### Signals and normalization

- **Count signals (`H` hearts, `S` GitHub stars, `C` command copies):** Missing stats entries remain `null` (distinct from explicit `0`; they contribute `0` and are never converted into the manual prior). Explicit `0` maps to `0`. Positive counts compute:
  - `scale(x) = min(1, log1p(x) / log1p(p99))` using linear interpolation at the 99th percentile of `Ref_all` (`H`, `S`) or `Ref_cmd` (`C`).
  - `globalNorm(x) = 0.80 * scale(x) + 0.20 * globalMidrank(x)`.
  - `localWeight = min(0.25, max(0, (n - 3) / 20))` over measured cohort members `n` (strictly `0` for cohorts of size ≤ 3).
  - `damped(x) = (x / (x + k_metric)) * ((1 - localWeight) * globalNorm(x) + localWeight * localMidrank(x))`, with `k_hearts = 2`, `k_stars = 2`, `k_copies = 5`.
- **Freshness (`F`):** 90-day half-life combining `0.80 * pushDecay + 0.20 * shipDecay` (repository push + manifest version / release date; future timestamps clamped to `now`; missing component scores `0`).
- **Verification (`V`):** `snapshot-verified = 1.0`, `update-unverified = 0.6`, `unverified = 0.0`, independent of `omarchyCompat`.
- **Command copies per detail view (`R`, Wilson 95% lower bound, `z = 1.96`, minimum 20 views):** Rated command listings normalize linearly against `p99` (80%) + global midrank (20%) over rated `Ref_cmd`, blended with local rated midrank via `localWeight`. Unrated command listings (`views < 20`) keep `null` in the public metric and use an internal prior of `0.25 * median(ratedRawWilson)` normalized on the same scale when `copies > 0` (`0` when `copies === 0`). Raw listing `views` are dropped as an independent weight.
- **Composite score and manual-install prior (`P`):**
  - `B = (0.32 * H + 0.22 * F + 0.13 * S + 0.08 * V) / 0.75`
  - `E = (0.18 * C + 0.07 * R) / 0.25` *(command-install listings)*
  - `P = median(E_Ref_cmd) * (hearts / (hearts + 5))` *(manual-install listings; `0` if `hearts <= 0` or missing)*
  - `focus = 0.95` for `substantial-secondary` reviewed capabilities; `1.00` for `core` capabilities and unreviewed research leads.
  - `score = round((0.75 * B + 0.25 * (manual ? P : E)) * focus, 6)`
- **Deterministic tie-breaks:** `score` desc → `B` desc → `hearts` desc → `stars` desc → `id` asc.
- **Weekly display slots:** Up to 3 reviewed options are presented as full cards per category (`winner`, `runnerUp`, and the first qualified alternative), with additional qualified options listed below.

## Fixed-input ablation evidence (`2026-12-16`)

Evaluated offline via `scripts/compare-ablation.mjs` against fixed live feeds captured at `2026-12-16T12:41:38.314Z` (`5,931` catalog plugins, sha256 `d690449ff9ee`; `8,001` stats entries, sha256 `c4aae50a9a7d`; `73` categories, sha256 `96d2399df3af`):

- **Reference anchors:** `Ref_all = 3,246`, `Ref_cmd = 2,354`, `p99Hearts = 48.55`, `p99Stars = 60`, `p99Copies = 1,229.96`, `p99Rate = 0.462283`, `medianRate = 0.106506`, `E_median = 0.336397`.

| Candidate | Baseline | #1 Changes | #2 Changes | Top-3 Changes | Rank Moves | Mean \|Δscore\| | Max \|Δscore\| |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Factor 1a: + `omarchyCompat:ready` & passed health gate only | `1.5-raw` | 26 | 48 | 62 | 1478/1570 | 0.0178 | 0.2694 |
| Factor 1b: + manual-root structural eligibility *(+397 assignments)* | `1.5-compat` | 6 | 11 | 17 | 825/1570 | 0.0222 | 0.2782 |
| Factor 2: + global p99 anchor, zero-preserving damping & drop raw views | `1.5-compat-manual` | 7 | 17 | 26 | 1519/1967 | 0.2155 | 0.4376 |
| Factor 3: + quality-led weight rebalance (hearts 32%, freshness 22%) | `f2-global-anchor` | 4 | 12 | 27 | 1390/1967 | 0.0651 | 0.1522 |
| Factor 4: + 90-day push+ship freshness (80/20) | `f3-weights` | 7 | 11 | 27 | 1405/1967 | 0.0311 | 0.0688 |
| Factor 5 control: unrated Wilson prior `0` vs `0.25*median` | `v2-full` | 0 | 0 | 0 | 27/1967 | 0.0001 | 0.0051 |
| Factor 6 (reviewed assignments): secondary focus `0.95` vs `1.00` *(11 competing secondary)* | `f6-focus-1.0` | 0 | 0 | 0 | 0/122 | 0.0035 | 0.0483 |
| Combined 2.0.0 scoring (`k_manual = 5`) on identical eligible cohort | `1.5-compat-manual` | 12 | 27 | 44 | 1629/1967 | 0.1842 | 0.4133 |
| Factor 7 sensitivity: `k_manual = 3` | `v2-full` | 0 | 0 | 2 | 342/1967 | 0.0012 | 0.0107 |
| Factor 7 sensitivity: `k_manual = 8` | `v2-full` | 0 | 2 | 2 | 320/1967 | 0.0009 | 0.0098 |

*Factor 1a isolates the compatibility and health gate without changing installation-layout eligibility; Factor 1b isolates adding manual-root candidates. Factor 2 transitions from 1.5.0 cohort-local scoring to 2.0.0 global p99 anchoring, zero-preserving damping, the manual engagement prior, and dropping raw views (redistributing 1.5.0's 3% raw-view weight as +1 percentage point each to copies, hearts, and stars while keeping the 5% Wilson weight); Factor 3 then isolates the quality-led weight rebalance. Top-3 Changes compares ordered slots 1–3 from every scored cohort across all 73 categories. Evaluating Factor 6 under full repository-evidenced 2.0.0 staging (`115` competing reviewed assignments, `10` `substantial-secondary`) produces the same zero-displacement result (`0/115` rank moves, mean `|Δscore| = 0.0035`, max `|Δscore| = 0.0482`).*

### Counterfactual mode-switch stability (`command → manual` across all 2,354 `Ref_cmd` plugins)

| `k_manual` | N | Min Δ | p10 Δ | Median Δ | Mean Δ | p90 Δ | Max Δ | Within ±0.05 | Gain > +0.05 | Loss < -0.05 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `k = 3` | 2354 | -0.1840 | -0.1331 | -0.0619 | -0.0637 | 0.0000 | 0.072681 | 1013 (43.0%) | 1 (0.042%) | 1340 (56.9%) |
| `k = 5` | 2354 | -0.1922 | -0.1404 | -0.0685 | -0.0701 | -0.0040 | 0.068078 | 918 (39.0%) | 1 (0.042%) | 1435 (61.0%) |
| `k = 8` | 2354 | -0.1994 | -0.1476 | -0.0736 | -0.0754 | -0.0070 | 0.062131 | 836 (35.5%) | 1 (0.042%) | 1517 (64.4%) |

Choosing `k_manual = 5` keeps `99.958%` of command plugins at or below `+0.05` when dropping an install command (`p90 = -0.0040`, median `-0.0685`); exactly one outlier (`anavarre.jira-search`, `28` hearts with only `1` recorded copy) gains `+0.068078` (`1 / 2,354 = 0.042%`). This preserves a strong structural disincentive against dropping standard command installation while letting strongly hearted manual-setup root plugins compete fairly on base quality.

### Sensitivity checks and editorial recovery impact

- **Tiny-cohort perturbation (`dizziee.system-stats`):** Adding one zero-engagement plugin shifted its score by `0.232338` under 1.5.0 versus `0.000017` under 2.0.0.
- **Engagement-spike resistance:** Comparing a synthetic 500-view / 50-copy / 0-heart / 0-star / unverified listing against a 5-heart / 10-star / 15-copy / verified listing widened the margin from `0.122` (`0.651` vs `0.529` under 1.5.0) to `0.221` (`0.552` vs `0.331` under 2.0.0).
- **Editorial source recovery:** Re-reviewing stale compatible picks, migrating `ssupt.bluetooth-audio`, rescuing empty categories without relaxing any task contract, and piloting 6 manual-setup root plugins increased live compatible coverage from 17/73 to 68/73 categories with a ready leading pick and from 3/73 to 35/73 categories with two or more ready options (104 unique live ready reviewed plugins; 317/317 live cited documents verified with 0 errors via `scripts/capture-review-evidence.mjs`).

## Immutability and verification

- Historical definitions `1.0.0` through `1.5.0` and all older snapshots in `data/history/` remain unchanged; each snapshot renders using its own recorded `methodologyVersion`.
- `test/scoring-v2.test.mjs`, `test/evidence-v2.test.mjs`, `test/compatibility.test.mjs`, `test/migrations.test.mjs`, and `test/methodology.test.mjs` cover every 2.0.0 rule, and `test/task-coherence-migration.test.mjs` confirms identical offline replay of the 1.4.0 migration.
- Source and documentation reviews confirm documented capabilities and requirements only; runtime installation and execution on live Omarchy desktops remain untested.
