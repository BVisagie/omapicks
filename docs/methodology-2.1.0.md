# Methodology 2.1.0: scope Network Traffic to this computer

Network Traffic (`network-diagnostics`) previously defined its minimum outcome as "Read network throughput and connection activity" without stating the target machine. Every qualified option in the category monitored the local computer's network interfaces, while remote router and firewall appliance dashboards—such as OPNsense or MikroTik monitors—report WAN counters from an external network device over an API.

Under Methodology 1.4.0's task-coherence principle, recommendations in one shortlist must be interchangeable for the same task on the stated target. A desktop user looking for a local network traffic meter cannot substitute a remote firewall appliance dashboard unless they operate that hardware.

This release narrows one task contract. Scoring weights, global p99 anchoring, damping, freshness, compatibility and health gates, manual-root rules, source-evidence schema v2, cumulative grace, and three-pick display rules are unchanged from [Methodology 2.0.0](methodology-2.0.0.md). Earlier methodology definitions (`1.0.0` through `2.0.0`) remain immutable.

## Contract change

- **Category:** Network Traffic (`network-diagnostics`)
- **Contract version:** `1` → `2`
- **Minimum outcome:** `"Read this computer's network throughput and connection activity"`
- **Capability set:** `["inspect-host-network-activity"]`
- **Scope boundary:** Local interface traffic readings on this computer are the shared minimum. Ping, latency tests, packet-loss diagnostics and active connection troubleshooting remain optional capabilities requiring their own evidence. Remote router or firewall appliance monitors are treated as related tools, matching the host-target boundaries already enforced for System Monitor (`system-monitor`) and Firewall Rules (`firewall`).

## Re-reviewed assignments and fixed-input verification

On the December 31, 2026 live catalog capture (`6,404` listings, `245` competing reviewed assignments across `76` categories), all ten existing `network-diagnostics` reviews were checked against contract version 2:

- **Five unchanged active plugins re-reviewed and qualified under v2:** `davedes.omcontrol` (Omasense), `io.github.diegopluna.argus` (Argus), `dev.bvisagie.quadrant` (Quadrant), `davedes.netspeed` (Net Speed), and `ubruckhaus.wlan-monitor` (WLAN Monitor). Each pinned citation establishes local host network interface readings (such as `/proc/net/dev`, `sysfs`, or `ss`).
- **Five stale or delisted plugins left at v1:** `crmne.omastats`, `marska.wireguard`, `io.github.tammyx44.omaglimpse`, and `jvdp.netwatch` (all already `stale-source` on the live catalog after upstream changes) plus `vitals` (delisted). They remain at contract version `1` and stay pending re-review (`stale-contract`) without breaking commit coherence across their other reviews.
- **Related remote appliance monitor added:** `cyberzensec.opnsense` (OPNsense, pinned at `152b8a341367a24c460c5cc0fd325f8e7bc2e719`) is recorded as `related` (`integration`) in `network-diagnostics`, `firewall`, and `system-monitor`, with a reviewed shared-requirements profile at the same commit.

Holding catalog, engagement stats, source observations and clock fixed (`2026-12-31T18:01:26.299Z`, `0` commit differences between baseline and post-edit captures):

- **Full cohorts and top-3 placements:** `0` full-cohort changes and `0` top-3 (`winner`, `runnerUp`, `alternatives[0]`) changes across all `76` categories (`245` competing assignments unchanged; unresolved queue `2,132` → `2,129` after reviewing the three `cyberzensec.opnsense` assignments).
- **Category change event:** `network-diagnostics` emits a `narrowed` event recording the v2 host-target minimum.
- **Related tools rendered:** `cyberzensec.opnsense` appears in `relatedTools` for `network-diagnostics` (`1` of `1`), `firewall` (`2` of `2`), and `system-monitor` (`4` of `4`).

## Immutability and verification

- Historical definitions `1.0.0` through `2.0.0` and all archived snapshots in `data/history/` remain unchanged; each snapshot renders with its own recorded `methodologyVersion`.
- Renderer v2-family checks in `build/render.mjs` preserve byte-for-byte `2.0.0` presentation while applying the same v2 presentation rules to `2.1.0`.
- `test/methodology.test.mjs`, `test/task-coherence.test.mjs`, and `test/task-coherence-migration.test.mjs` verify `2.1.0` registration, v2 host-traffic boundaries, legacy v1 `stale-contract` handling, and identical offline replay of the `1.4.0` migration archive.
- Source and documentation reviews confirm documented capabilities and requirements only; no runtime plugin installation or execution tests were performed.
