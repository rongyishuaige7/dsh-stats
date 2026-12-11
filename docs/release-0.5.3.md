# 0.5.3 release

Patch release, 2026-12-11. It collects the fixes and interface refinements made
since `0.5.2` and prepares the plugin for DSH `0.2.2` and `0.2.3`. No new
pages, no catalog format change, no new runtime dependency.

**Status: published 2026-12-11 as `v0.5.3` through npm trusted publishing, with
provenance; npm `latest` points at it.**

## Why

DSH moved on while `0.5.2` stood still. `0.2.2-rc.5` is now the npm `latest`
and `next` tag, and `0.2.3-alpha.4` the `alpha` tag:

- `0.2.2` session list rows carry every projection unit that does not opt out,
  and `statsRoute` grows by one row per model call.
- `0.2.2` gates plugin install and activation on `engines.dsh`, and it
  evaluates prereleases too.
- `0.2.3-alpha.4` splits `dsh-session`, deprecates the synchronous
  `Session.snapshotEvents`, and ships React 19.

The November host, pricing-delivery and interface fixes were also still
unreleased.

## What changed

**DSH 0.2.2 / 0.2.3 readiness**

- `statsRoute` declares `wire.summary: false`, so it stays out of `0.2.2`
  session summaries. Only the plugin's own host reads use it, and they read full
  snapshots. `register()` now returns an awaitable disposer whose rejection is
  observed.
- Live sessions are read through the awaitable `readEvents` when the host has
  it (`0.2.3`), falling back to `snapshotEvents` on `0.2.2` and older.
- The `react` peer accepts `^18.2.0 || ^19.0.0`.
- `engines.dsh` is `>=0.1.0-rc.6 <0.3.0-0`. DSH evaluates it with
  `includePrerelease`, so the old `<0.3.0` admitted unverified `0.3.0-alpha`
  builds.
- Deriving a long official session yields to the host between batches instead
  of blocking it until replay finishes.
- `engines.node` is `>=22.15`. The session log reader needs `zlib` zstd, which
  Node added in 22.15.0.

**Host statistics**

- Cold sessions served from official projection values are no longer marked
  partial. Healthy sessions stop showing "validation failed", and the page is
  no longer flagged as degraded.
- The official read cache and the legacy log cache evict only rows the
  previous walk did not touch. A working set over the budget keeps a stable
  cached subset instead of re-reading every log on each refresh.

**Pricing**

- When GitHub is unreachable, catalog checks alternate with a jsDelivr mirror
  of the same signed file. The pinned key and every validation still apply,
  and the drawer marks a mirror-answered check.
- Only the newest 20 catalog snapshots and 10 settings revisions are kept. One
  install had accumulated 81 snapshots (52 MB).
- Single-rule tiered models show their standard-tier price range and what it
  depends on. The plugin version and repository link moved to the foot of the
  model list.
- The bundled signed catalog is `2026101875`: 1170 rules for 468 models.
  - Since `0.5.2` it adds the DeepSeek peak calendar through 2027 and the
    Gemini 3.8/3.6 Flash prices from 2027-01-01.
  - It adds the Anthropic Mythos and Claude 4.x rules.
  - It fixes Haiku 5.5: long prompts had been priced at the short-tier rates.
  - Existing installs already receive these through the signed catalog
    update. The bundled copy only matters on first start or offline.

**Interface**

- Background refresh no longer switches the header to "refreshing". Auto
  refresh pauses while the window is hidden. Failed account reads expire after
  30 seconds instead of five minutes.
- Overview:
  - The strip shows development time from the same per-slot durations as the
    timeline.
  - Session rows are lighter, and their details move into the row tooltip.
- Timeline: active days, the daily average and streaks count token days over
  the whole history. Hints move into ⓘ tips.
- Trends: the heatmap fills the width, adds per-weekday totals and outlines
  the selected 7/30/90-day range.
- Balance:
  - Reasons that only restate their chip fold into the chip, and "已过期"
    becomes "数据过期".
  - The official DeepSeek row has its own skin.

## Compatibility

- The DSH peer ranges are unchanged.
- The `react` peer is widened, `engines.dsh` is tightened against `0.3.0`
  prereleases, and `engines.node` rises from `>=22` to `>=22.15`.
- Catalog format and signing rules are unchanged.

| Harness | Verification |
| --- | --- |
| `0.1.3-alpha.2` … `0.2.1-rc.4` (the 9 releases in `scripts/harness-versions.json`) | Isolated real-module contracts pass in CI at `6c8812d`. |
| `0.2.1-rc.4` | Full Web verification with `0.5.2` on 2026-10-29. Not repeated for `0.5.3`. |
| `0.2.2-rc.5` (npm `latest`/`next`) | Real-module contract 7/7 on Node `22.22.0`. `engines.dsh` admits it. **Full Web verification pending**, so it is not yet a verified release. |
| `0.2.3-alpha.4` (npm `alpha`) | Real-module contract 7/7 through `readEvents`. The test suite passes with React 19.3.1. Not a verified release. |

## Verification

- Full test suite: **725 tests / 154 files** pass in the default timezone and
  `TZ=UTC`, up from 667 at `0.5.2`. A scratch copy with React/ReactDOM 19.3.1
  passed the whole suite.
- CI at `6c8812d`:
  - Build & verify passed, including the signed catalog, `lib/` drift, both
    timezones and `npm pack`.
  - The browser fixture ran 53 check groups with 81 screenshots and
    0 errors.
  - The new Node 24 test job and all 9 Harness contract jobs passed.

## Publishing

The first `v0.5.3` publish run failed with `E404` because the `NPM_TOKEN`
secret had expired. npm write tokens last at most 90 days, and that one was
set on 2026-08-15.

`publish.yml` now uses npm trusted publishing (GitHub OIDC) instead of a stored
token:

- It runs on Node 24 with npm 11.5.1 or later and has the `id-token: write`
  permission.
- The npm package must list `rongyishuaige7/dsh-stats` with workflow
  `publish.yml` as its trusted publisher.
- Because the repository and package are public, each release carries npm
  provenance.
- The early `1.1.x` versions on npm are higher than `0.5.3`, and npm 11 will
  not apply `latest` to a lower version implicitly. The workflow therefore
  passes `--tag latest` explicitly.

Nothing had been published before the successful run.

- The tag `v0.5.3` was moved from `bee89b4` to `d52341b`, the commit that
  contains the new workflow. Its `lib/` is identical to `bee89b4`, and the
  published tarball matches it byte for byte (shasum `5f33d4cd`).
- Two attempts failed while writing provenance, because Sigstore's
  transparency log returned HTTP 500 (`TLOG_CREATE_ENTRY_ERROR`).
- The third attempt published `0.5.3` with SLSA v1 provenance.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.5.3

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.5.3
```

Restart the host after replacing the plugin. The signed catalog updates
independently of the plugin version.

## Known limitations

- `0.5.3` itself has not had a real Web run. Its verification is the contract
  suite, the browser fixture and the test suite above. The full Web run on
  `0.2.2-rc.5` is still to do.
- A DSH `0.3.0` prerelease refuses this version until it is verified. Users who
  accept the risk can grant the exact-version exemption with
  `dsh plugin allow-version`.
- These stay outside the catalog:
  - seven OpenRouter candidates (`~` aliases and two `:batch` variants);
  - Gemini Omni video output, which keeps a provisional rule.
