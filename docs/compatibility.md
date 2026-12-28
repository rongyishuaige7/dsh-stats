# DSH compatibility matrix

| DSH | Node | Host boot | Bundle registration | Stats RPC | Projection source | Browser runtime |
| --- | --- | --- | --- | --- | --- | --- |
| `0.1.0-rc.6` | `>=22` | verified | verified | verified | official-first, fallback | pending |
| `0.1.1-rc.2` | `^22.19.0 || >=24.0.0` | verified | verified | verified | official-first, fallback | verified |
| `0.1.3-alpha.2` | tested on `22.22.0` | module boot verified | not rerun | service + schema verified | real cache/restore/v2 handles/live Session | fixture verified |
| `0.1.5-rc.1` | tested on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v3 handles/live Session | full Web verified |
| `0.1.5-rc.2` | tested on `22.22.0` | module boot verified | not rerun | service + schema verified | real cache/restore/v3 handles/live Session | fixture verified |
| `0.1.5-rc.3` | tested on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v3 handles/live Session | full Web verified |
| `0.1.6-alpha.1` | tested on `22.22.0` | module boot verified | not rerun | service + schema verified | real cache/restore/v3 handles/live Session | fixture verified |
| `0.1.7-rc.2` | tested on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v4 handles/live Session | full Web verified |
| `0.2.0-rc.2` | tested on `22.22.0` | module boot verified | not rerun | service + schema verified | real cache/restore/v4 handles/per-record/live Session | fixture verified |
| `0.2.1-rc.2` | tested on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v4 handles/per-record/live Session | full Web verified |
| `0.2.1-rc.4` | tested on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v4 handles/per-record/live Session | full Web verified |
| `0.2.2-rc.5` | Web on `24.24.0`, contracts on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real cache/restore/v4 handles/per-record/live Session | full Web verified |
| `0.3.0-rc.1` | Web on `24.24.0`, contracts on `22.22.0` | full Web boot verified | official plugin install verified | full Web + schema verified | real sessionData read/getProjections/cache write/live Session | full Web verified |
| `0.3.0-rc.4` | Web on `24.24.0`, contracts on `22.23.5` | full Web boot verified | official plugin install verified | full Web + schema verified | real sessionData read/getProjections/getProjectionsFromCache/cache write/live Session | full Web verified |
| `0.3.0-rc.5` | Web on `24.24.0`, contracts on `22.23.5` | full Web boot verified | official plugin install verified | full Web + schema verified | real sessionData read/getProjections/getProjectionsFromCache/cache write/live Session | full Web verified |

`0.1.2-rc.1` is intentionally excluded from the verified matrix: it contains a known projection defect. Use `0.1.3-alpha.2` or later as the minimum verified baseline. Older rows are retained as historical context.

The rc2 row was verified with a fresh `@deepseek-ai/dsh@0.1.1-rc.2` process on 2026-08-27. `npm run smoke:rc2` launched a temporary Chrome 151 runtime, loaded the Web profile, confirmed the plugin entry and `.dss-panel`, rendered populated project/session data, selected `yi-api` and verified its USD balance card, and observed zero console errors, runtime exceptions, or failed network requests. A separate isolated run also covered the explicit empty-workspace state. The rc6 browser cell remains pending because no separate rc6 browser run was requested.

## September 2026 verification

On 2026-09-08 npm reported `latest`/`next` as `0.1.2-rc.1` and `alpha` as
`0.1.3-alpha.2`. The new rows use the published packages in independent temporary
installations, not reconstructed service mocks. The script boots Cordis, storage,
projection/cache, token-meter, session-stats, JSONL persistence and StatsService.
Workspace membership is a deterministic fixture. It checks:

- Official writes and reads through rc1 `inspect` and alpha2 `open/read/close`.
- Projection initialization, cold snapshots, JSON checkpoint restore and real
  `Session.snapshotEvents()` reads with the inherited fork prefix excluded.
- Two MiniMax-M3 requests at 300000 input tokens each remain two calls and
  CNY 1.2768 in both live and cold aggregation.
- Sessions without workspace membership survive both header and snapshot list
  formats, and aggregate output passes the shared RPC wire schema.

The browser fixture loads the published-format `lib/client.js` through its module
loader wrapper, with real React and the installed Harness icons. It checks the
overview, timeline, trends and balance views at 1440x1000, 390x844 and 320x740,
including Chinese/English text, provider selection, forced refresh, stale data,
partial pricing, diagnostics and explicit legacy fallback. It writes screenshots
and `report.json` to a temporary result directory (or `DSH_SMOKE_OUTPUT`).

This is module integration plus an isolated browser fixture. A complete rc1/alpha2
Web profile installation and real account API requests were not run. No running
Harness installation was restarted or modified.

## Reproduce

```bash
npm ci
npm run build
npm test
TZ=UTC npm test
npm run smoke:browser
```

`smoke:browser` needs Chrome; set `CHROME_BIN` outside the default macOS location.
It starts and stops its own loopback server and temporary browser profile.

To check the DeepSeek sign-in balance against the real Platform, run `smoke:web`
on a Web profile that is signed in to DeepSeek and has no DeepSeek API key, with
`DSH_SMOKE_EXPECT_DEEPSEEK_ACCOUNT=1`. The `deepseek-account` row must show an
amount, with no stale, credential or service chip. The contract smoke below
checks that this read carries the Harness version in `x-client-version`.
It also checks that the plugin keeps its files under the home the host's
`dshHomePath` service names, read through that release's cordis; without the
service the plugin resolves `$DSH_HOME` with the same rules as Harness.

For each version, pin the entire upstream module closure in a fresh directory:

```bash
smoke_root=$(mktemp -d)
node scripts/install-harness-fixture.mjs 0.1.5-rc.1 "$smoke_root"
DSH_HARNESS_ROOT="$smoke_root" npm run smoke:harness
```

Repeat for every release in `scripts/harness-versions.json`, the single list of
verified releases. CI builds its contract matrix from that file, and a unit test
checks that the peer ranges cover each listed release and exclude the next
unverified patch. The daily `Harness watch` workflow runs the same contracts
against npm `latest`, `next` and `alpha`; it fails when `latest` or `next` breaks
the contracts or is not yet listed (`alpha` is informational). Add a release to
the list only after complete Web verification. Exact module versions
prevent npm from mixing prerelease peers across RCs. These temporary installations
do not change a DSH profile or the plugin's resolved Harness dependency versions.

## September 17 update

npm reports `latest=0.1.5-rc.1`, `next=0.1.5-rc.2`, `alpha=0.1.6-alpha.1`.
All three use Session format v3. The plugin accepts v3 headers and plain/zstd v3
files while retaining the older formats and rejecting unknown future formats.
Current session and remote services are declared in the client arrival list.
The retired `dsh-client-runtime` remains an optional legacy peer at its actual
published versions; current service packages are optional peers for old hosts.

The module probes check real persistence and projections; browser fixtures check
the plugin UI. For the 0.3.1 release, a fresh complete `0.1.5-rc.1` Web profile
also passed: 231 upstream modules pinned to that release, official `dsh plugin`
tarball installation, bundle registration, authenticated browser entry, exact
host statistics, all four tabs, and desktop/mobile screenshots. A synthetic v3
zstd session displays one project, one session, 12.3K input and 678 output tokens.
Chrome reports no console errors, runtime exceptions or failed requests. The
account page correctly reports missing credentials; no real provider API is used.
Current pnpm requires `add -w` because the profile is a workspace root.

Full Web runs for `0.1.5-rc.2` and `0.1.6-alpha.1` remain unverified; their module
contract and independent UI fixture coverage is unchanged. See
[0.3.1 release verification](release-0.3.1.md).

## December 10, 2026 contract harness update (0.2.3 session split)

npm reports `latest`/`next` as `0.2.2-rc.5` and `alpha` as `0.2.3-alpha.4`.
The alpha splits `dsh-session`: `dsh-session-store` now provides `ctx.sessions`
and the `Session` class, `dsh-session-data-persisted` provides `ctx.sessionData`,
and `Session.fromRestore` is gone. The plugin was unaffected; only the contract
script failed, which kept the daily Harness watch red.

- `install-harness-fixture.mjs` probes the two new packages and skips them when a
  release does not publish them. It installs with `--ignore-scripts` and only
  rebuilds `fs-ext`, the native addon 0.1.x releases load.
- `harness-contract-smoke.mjs` mounts the session store and persisted session
  data when present. Without `fromRestore`, the live-session check opens the
  session data for writing (restore appends an end-seed marker) and uses
  `Session.fromData(data, { mode: 'restore' })`.

All six checks passed on Node 22.22.0 against clean installs of every listed
release plus `0.2.2-rc.5` and `0.2.3-alpha.4`.

`0.2.2` session list rows carry only projection units that do not declare
`wire.summary: false`; the official heavy units (context breakdown/pressure,
session stats) opted out. `statsRoute` grows by one row per model call and only
the plugin's own host reads use it, so it now opts out too. Host reads use full
`snapshot`/`coldSnapshot` values and are unaffected; on 0.2.2+ the browser-only
fallback (shown before host data arrives or without the stats RPC) falls back
to the official token totals. A seventh contract check asserts the exclusion
wherever `summaryKeys()` exists. `register()` now returns an awaitable disposer
that rejects asynchronously, so the plugin observes that rejection as well as
synchronous throws from older hosts.

`0.2.3-alpha.4` also deprecates the synchronous `Session.snapshotEvents`,
`eventAt` and `ownEvents` ("new calls are prohibited") in favour of the
awaitable `readEvents(from?, to?)`, which captures the same half-open range when
called. Live reads now prefer `readEvents` and fall back to `snapshotEvents` on
`0.2.2` and older, which do not ship it. The contract smoke names the method the
real Session used: `readEvents` on `0.2.3-alpha.4`, `snapshotEvents` on
`0.2.2-rc.5`, `0.2.1-rc.4` and `0.1.3-alpha.2`. All passed.

## December 10, 2026 DSH install gate (`engines.dsh`)

From `0.2.2-rc.5` (unchanged in `0.2.3-alpha.4`), `dsh-app-boot` and the plugin
manager refuse to install or activate a plugin whose DSH requirement misses the
running version, unless the user grants an exact-version exemption
(`dsh plugin allow-version`). An own `engines.dsh` decides alone, and the DSH
peers are then ignored. The range is evaluated with
`semver.satisfies(..., { includePrerelease: true })`.

- The explicit peer list therefore does not gate installation on `0.2.2`/`0.2.3`;
  it remains the verified-release record, while `engines.dsh` is the runtime gate.
- With prereleases included, `<0.3.0` admitted `0.3.0-alpha.*` (npm's default
  semantics excluded them). The bound is now `>=0.1.0-rc.6 <0.3.0-0`: every
  `0.2.x` build loads, and any `0.3.0` prerelease is refused like `0.3.0`. A test
  evaluates the range the way DSH does.
- When a `0.3.0` prerelease appears, run the contract smoke and a full Web
  verification first, then raise the bound to `<0.4.0-0` with the peers and
  `scripts/harness-versions.json`. Until then users on that build can grant the
  exact-version exemption.

## December 10, 2026 runtime coverage (React 19, Node 24)

The `0.2.2-rc.5` Web bundle still ships React 18.3.1, but `0.2.3-alpha.4` is
built against React 19.3.1, and DSH CLI releases from `0.2.2` declare
`engines.node` (`>=24.9.0`, then `^24.22.3 || >=26.13.1`).

- The client only uses `createElement` and hooks, and `lib/` contains no
  React 18-only internals. A scratch copy with React/ReactDOM 19.3.1 and
  scheduler 0.28.0 passed the full suite (154 files, 721 tests), so the
  `react` peer is now `^18.2.0 || ^19.0.0`. `package-lock.json` was resynced; its
  root entry had also lagged behind the `0.2.x` Harness peer ranges and
  `engines.dsh`.
- CI adds a `Node 24 tests` job (build, `lib/` drift check, tests). The Harness
  contract matrix asks npm for `@deepseek-ai/dsh@<version>` `engines.node` and
  runs on Node 24 when a release declares one, otherwise on Node 22.

## December 12, 2026 DSH 0.3.0 projection reads

`0.3.0-alpha.1` (npm `alpha`) and `0.3.0-rc.1` (npm `next`) remove the
projection checkpoint API: `sessionProjections.restore`, `restoreFloor` and
`checkpoint`, and `sessionProjectionCache.coldSnapshot`. Projection state now
lives in `sessionData` state cells.

- A `sessionData.open(id, { mode: 'read' })` folds them over the stored log,
  seeded from the projection cache rows it accepts.
- `sessionProjections.getProjections(subject)` reads one cut of a Session or
  that data. `snapshot` stays as its deprecated alias.
- `getProjectionsFromCache(header)` is a zero-I/O read that may lag the log, so
  the plugin does not use it for statistics.

The plugin does not hold a release check here. When the host has
`getProjections` and `sessionData.open`:

- A cold session is read with one `sessionData` read open. The plugin derives
  usage from those events, as on every other host, and takes the title and list
  metadata from `getProjections` over the same data.
- The cut is ignored if its `asOfSeq` is not the log end. A unit whose
  transition stopped is dropped with `OFFICIAL_PROJECTION_UNIT_STOPPED`.
- `session_projcache.json` is no longer read.
- Live sessions use `getProjections` in place of `snapshot`.

Older hosts keep their paths unchanged.

The contract smoke now branches on `sessionProjections.restore`. On 0.3.0 it:

- checks `getProjections` over a read open, including fork exclusion and
  `asOfSeq`;
- counts `sessionData.open` toward the "no reopen on unchanged revisions"
  check;
- writes the cache from a live Session, then reads it back through
  `getProjectionsFromCache` and a seeded read open.

| Harness | Contract smoke (Node 22.22.0) |
| --- | --- |
| `0.2.1-rc.4` | 6/6 |
| `0.2.2-rc.5` | 7/7 |
| `0.2.3-alpha.4` | 7/7 |
| `0.3.0-alpha.1` | 8/8 |
| `0.3.0-rc.1` | 8/8 |

At this commit `engines.dsh` still ended at `<0.3.0-0`. The full Web
verification below then cleared 0.3.0-rc.1.

## December 13, 2026 real Web verification (Harness 0.2.2-rc.5 and 0.3.0-rc.1)

Both runs used a plugin tarball packed from `2ceb846`, so its version field
still read `0.5.3`. The repository and `~/.dsh` were not modified.

Environment:

- Isolated Node `24.24.0` (npm `11.21.3`, official darwin-arm64 build).
- Headless Chrome `158.0.8127.109`.
- A temporary prefix per Harness, with separate `DSH_HOME` and
  `DSH_AGENTS_HOME`, an empty workspace and no real account credentials.
- A random loopback port. The launch URL was passed through a private URL
  file, so the token never appeared in output.

| Check | `0.2.2-rc.5` | `0.3.0-rc.1` |
| --- | --- | --- |
| `dsh plugin --profile web add -w <tgz>` | installed | refused by `engines.dsh` (`<0.3.0-0`), as intended. Installed and activated after `dsh plugin --profile web allow-version @rongyi7/dsh-stats@0.5.3 --dsh-version 0.3.0-rc.1 --accept-risk` in the temporary home |
| `DSH_SMOKE_EXPECT_HOST=1 npm run smoke:web` | passed | passed |
| Plugin loaded, panel, data visible, host statistics | yes | yes |
| Data status | `exact`, no diagnostics | `exact` |
| Overview, timeline, trends and balance tabs (1440x1000 and 390x844) | rendered | rendered (5 screenshots) |
| Console errors, runtime exceptions, failed requests | 0 / 0 / 0 | 0 / 0 / 0 |
| Pricing drawer (checked over CDP) | catalog `2026101878` (published 2026-12-13 03:07 Beijing time), 471 models, 1195 rules, updates section rendered, 0 errors | same |

The run found that `DSH_SMOKE_EXPECT_PRICING=1` was out of date. It looked for
the catalog number in the drawer text, but since `39bbf36` the models page shows
the publish time and keeps the number in the hover title. `951072c` now reads
the number from the updates section and checks that it matches the title.

With both releases verified:

- `scripts/harness-versions.json` lists `0.2.2-rc.5` and `0.3.0-rc.1`.
- Every DSH peer adds `^0.2.2-rc.5 || ^0.3.0-rc.1`.
- `engines.dsh` is `>=0.1.0-rc.6 <0.4.0-0`. It admits every `0.3.x` build,
  including `0.3.0-alpha.1`, which passed the contract smoke but had no Web run.
  It refuses `0.4.0` prereleases.
- The CI contract matrix runs the two new releases on Node 24, as their
  `engines.node` requires.

## December 27, 2026 real Web verification (Harness 0.4.0-rc.1)

`0.4.0-rc.1` is the npm `next` tag. Plugin 0.8.1 is refused there by its
`engines.dsh` (`<0.4.0-0`), as intended for a release that was not verified.

- Module contracts: 9/9 on Node 22.22.0, with the same checks as `0.3.0-rc.5`.
- Real Web, one-off GitHub Actions job
  ([52114229822](https://github.com/rongyishuaige7/dsh-stats/actions/runs/52114229822)),
  same environment and synthetic sessions as the runs below. The plugin was
  packed from 0.8.1 with only the version ranges widened, so its `lib/` is that of
  0.8.1. It installed without an exemption and **passed** in an English and a
  Chinese browser: status `exact`, CNY 4.90, the same read paths, 0 console
  errors, 0 runtime exceptions, 0 failed requests. The budget, search, monthly
  trends, shortcuts, reload and Year in Review steps passed too.
- `0.3.0-rc.5` ran alongside as a control, with the same results.
- The packed 0.8.2 candidate then went through the same job on both releases
  ([52115532583](https://github.com/rongyishuaige7/dsh-stats/actions/runs/52115532583)),
  again with every step passed in both languages.
- The packed 0.8.3 candidate went through it on 2026-12-28
  ([52245223602](https://github.com/rongyishuaige7/dsh-stats/actions/runs/52245223602)),
  with the same amounts on both releases and every step passed in both languages.
- Scope: no provider account, and no desktop app on `0.4.0`.

With this release verified:

- `scripts/harness-versions.json` lists `0.4.0-rc.1`, and every DSH peer adds
  `^0.4.0-rc.1`.
- `engines.dsh` is `>=0.1.0-rc.6 <0.5.0-0`. It admits every `0.4.x` build,
  including the `0.4.0-alpha` ones, which had no Web run, and refuses `0.5.0`
  prereleases.

## December 27, 2026 real Web verification (Harness 0.3.0-rc.4 and 0.3.0-rc.5 + plugin 0.8.1)

Same job, environment and synthetic sessions as the 0.8.0 run below, on the
branch `verify-dsh-0.8.1`
([52100994732](https://github.com/rongyishuaige7/dsh-stats/actions/runs/52100994732)),
with the packed 0.8.1 candidate. All steps **passed** in an English and a
Chinese browser on both releases, with the same amounts and read paths, 0
console errors and 0 failed requests.

- The Year in Review prompt reached the composer whole: the three steps match
  the prompt the plugin builds character by character, spaces included, on
  five lines, followed by the DSH figures. DSH shows
  `@rongyi7/agent-report-2026` in blue like a file mention, which is styling
  only.
- With a draft in the composer, the draft stays and the prompt goes to the
  clipboard.
- Scope: no provider account, and the prompt was not sent to a model.

## December 27, 2026 real Web verification (Harness 0.3.0-rc.4 and 0.3.0-rc.5 + plugin 0.8.0)

`0.3.0-rc.5` is the npm `latest` tag. The runs used the one-off GitHub Actions
job of December 22 on the branch `verify-dsh-0.8.0`, once per Harness release:
`ubuntu-24.04`, Node `24.24.0`, npm `11.21.3`, pnpm `11.29.1`, Chrome
`158.0.8127.88`, a fresh `DSH_HOME` and `DSH_AGENTS_HOME`, no credentials. The
plugin was the `npm pack` tarball of the checked-out commit, installed with
`dsh plugin --profile web add -w` without an `allow-version` exemption.

- The three sessions of December 22 gave the same amounts and read paths. A
  second host process read all three from the new session cache without opening
  a log.
- `npm run smoke:web` with `DSH_SMOKE_EXPECT_HOST=1` and
  `DSH_SMOKE_EXPECT_PRICING=1` **passed** in an English and a Chinese browser on
  both releases: data status `exact`, CNY 4.90 in the all-time view, catalog
  `2026101919`, 0 console errors, 0 runtime exceptions, 0 failed requests,
  screenshots at 1440 and 390 px.
- Extra steps for 0.8.0, all passed: an empty search and its reset, a session
  opened in place, a monthly budget saved in one browser and read from the host
  in the other, monthly trends with the three breakdowns, the `1` and `3` keys,
  and the same total after a page reload.
- The Year in Review entry was clicked with an empty composer and with a draft.
  The first run found two faults: the toast reported a failure although the
  prompt was in the composer, and the prompt lost its line breaks. After the
  fix (`8b7e7dc`) the prompt arrives with its line breaks, the toast is right,
  and the draft stays.
- Scope: synthetic sessions and no provider account, so live balances,
  subscription alerts and the DeepSeek sign-in read were not exercised. The
  report prompt was not sent to a model.

`scripts/harness-versions.json` now lists `0.3.0-rc.5`. The peer ranges and
`engines.dsh` already covered it.

## December 22, 2026 real Web verification (Harness 0.3.0-rc.4 + plugin 0.7.1)

`0.3.0-rc.4` is the npm `latest` and `next` tag. The daily Harness watch passed
its contracts and then failed the "full Web verification" gate because the
version was not listed. This is also the first Web run of the `0.7.x` cold read
through `getProjectionsFromCache`.

The run used a one-off GitHub Actions job
([51098640748](https://github.com/rongyishuaige7/dsh-stats/actions/runs/51098640748))
on `ubuntu-24.04`: Node `24.24.0`, npm `11.21.3`, pnpm `11.29.1`, Chrome
`158.0.8127.88`, a fresh `DSH_HOME` and `DSH_AGENTS_HOME`, and no credentials.

- `dsh plugin --profile web add -w @rongyi7/dsh-stats@0.7.1` installed the
  published package without an `allow-version` exemption.
- Three sessions were written with the release's own persistence modules, all on
  `deepseek-official` / `deepseek-flash`:

| Session | Read path in the Web response | Cost |
| --- | --- | --- |
| Sunday 10:00, no projection cache | `OFFICIAL_SOURCE_USED` (log read) | CNY 1.40, off-peak |
| Monday 10:00, projection cache written | `OFFICIAL_ROUTE_PROJECTION_USED` (log not opened) | CNY 2.80, peak |
| Monday 20:00, fork | `OFFICIAL_SOURCE_USED` (log read) | CNY 0.70, inherited 9999 tokens excluded |

- `npm run smoke:web` with `DSH_SMOKE_EXPECT_HOST=1` and
  `DSH_SMOKE_EXPECT_PRICING=1` **passed** in an English and a Chinese browser:
  data status `exact` without diagnostics, CNY 4.90 and three sessions in the
  all-time view, four tabs, pricing drawer with catalog `2026101888`, 0 console
  errors, 0 runtime exceptions, 0 failed requests, screenshots at 1440 and
  390 px.
- The first attempt passed while the Harness preview notice covered every
  screenshot, because the script only knew the Chinese buttons. `smoke:web` now
  closes the preview notice and the sign-in dialog in both languages and fails
  when anything still covers the panel.
- Scope: the sessions are synthetic and no provider account was configured, so
  the balance tab showed its empty state. The DeepSeek sign-in balance and the
  balance alert lines were not exercised.

`scripts/harness-versions.json` now lists `0.3.0-rc.4`. The peer ranges
(`^0.3.0-rc.1`) and `engines.dsh` already covered it.

## October 29, 2026 real Web verification (Harness 0.2.1-rc.4 + plugin 0.5.2)

Harness `0.2.1-rc.4` is the npm `next` tag; the daily Harness watch ran the
contract suite for it and then failed its "full Web verification" gate because
the version was not listed. This run closes that gap:

- Temporary prefix with `@deepseek-ai/dsh@0.2.1-rc.4` on Node `22.22.0`;
  temporary `DSH_HOME` and `DSH_AGENTS_HOME`; the published `0.5.2` tarball
  (`fad7616`) installed with the official `dsh plugin --profile web add -w`
  command.
- `npm run smoke:web` **passed**: plugin entry present, panel open, four tabs
  reachable, pricing drawer and account tab rendered, 0 console errors,
  0 runtime exceptions, 0 failed requests; screenshots at 1440 and 390 px.
- `DSH_SMOKE_EXPECT_PRICING=1` opened the drawer: current catalog `2026101855`,
  391 models and 992 rules rendered. The temporary home started without pricing
  state, so the store fetched the catalog during the run — the first automatic
  check waited for the new 15-25 s startup delay and then succeeded
  (`last success 2026-10-29 15:55 Beijing time`).
- Scope: no credentials were copied into the temporary home, so the balance page
  rendered its empty state, and the workspace had no sessions.
- The temporary host was stopped, its prefix and browser profile were deleted,
  and no file under `~/.dsh` was changed.

## October 21, 2026 real Web verification (Harness 0.2.1-rc.2 + plugin 0.5.0 at `9611c25`)

The October 18 run below was built from `8b047ce`. Another 45 commits touched
`src/` afterwards (balance, trends, the pricing drawer and the title link), so
that run no longer described `main`. A fresh isolated run at `9611c25` repeated
the same shape:

- Temporary prefix with `@deepseek-ai/dsh@0.2.1-rc.2`; temporary `DSH_HOME` and
  `DSH_AGENTS_HOME`; the tarball built at `9611c25`
  (`@rongyi7/dsh-stats@0.5.0`) installed with the official
  `dsh plugin --profile web add -w` command.
- `npm run smoke:web` **passed**: plugin entry present, panel open, four tabs
  reachable, data status `exact`, account tab rendered, 0 console errors,
  0 runtime exceptions, 0 failed requests, screenshots at 1440 and 390 px.
- `DSH_SMOKE_EXPECT_PRICING=1` exercised the new drawer: the models section
  rendered with catalog `2026101817`, 876 rules, 384 models and the three
  section tabs. The check previously waited for `input[type=checkbox]`, which
  only existed on the pre-0.5.0 long pricing page; it now waits for the drawer's
  section nav and catalog sync line.
- Scope: no credentials were copied into the temporary home, so the balance page
  rendered its empty state (`yi-api` absent) instead of live provider data, and
  the workspace had no sessions, so the overview showed the zero state. The
  R1/R16 Esc checks were not repeated because no generation or approval was
  created.

The temporary host was stopped, its prefix and browser profile were deleted, and
no file under `~/.dsh` was changed.

## October 18, 2026 verification (Harness 0.2.1-rc.2)

npm reports `latest=0.2.0-rc.2`, `next=0.2.1-rc.2`. The `0.2.1-rc.2` package
keeps the same storage/projection/token-meter contracts as `0.2.0-rc.2`, but
changed several plugin entry points from a `default` export to a named `apply`
object (for example `dsh-session-persistence-jsonl`). `scripts/harness-contract-smoke.mjs`
now accepts both shapes and passes all six checks against an isolated
`0.2.1-rc.2` installation. The module contract remained valid; a separate
plugin-0.5.0 full Web run was later completed and is recorded below.

## October 18, 2026 real Web verification (Harness 0.2.1-rc.2 + plugin 0.5.0)

This run describes the plugin tarball built from `8b047ce`; the October 21 run
above supersedes it for `main`.

A clean Web profile was created in a temporary prefix with
`@deepseek-ai/dsh@0.2.1-rc.2`. The plugin tarball was built from the fix commit
`8b047ce` (`@rongyi7/dsh-stats@0.5.0`) and installed with the official
`dsh plugin --profile web add -w` command. `DSH_HOME` and `DSH_AGENTS_HOME`
pointed at the temporary directory; the workspace was a new temporary directory.
The host credentials file was copied read-only into the temporary home with
directory `700` / file `600`, never printed, and deleted with the environment.
No global npm package, running production Web instance, or file under `~/.dsh`
was changed. The launch address was kept in a private file for `smoke:web`; no
launch secret or complete address is recorded here.

The temporary Web instance passed `npm run smoke:web` with the plugin loaded,
the panel open, real host statistics visible, and all four tabs available.

| Check | Result |
| --- | --- |
| R1 — Esc during generation | **Passed.** One long streaming answer; opening the stats panel and pressing Esc once closed only the panel. The host response kept streaming; it was then stopped with the host stop control. |
| R16 — Esc during pending approval | **Passed.** A read-only `pwd && ls -la` shell call produced a pending approval. The stats panel opened above it; one Esc closed only the panel. The approval card remained pending and was then rejected normally; no command ran. |
| Panel open/close without host impact | **Passed.** Esc closed the empty-layer panel and the host composer stayed active. |
| Status, banner, diagnostics | **Exact host data**: “已同步”, no banner and no diagnostics; partial/stale not triggered (see uncovered). |
| Filter and hidden persistence | **Passed.** Hiding the only project changed the KPI/strip/table, showed “已隐藏 1”, survived close/reopen, and “全部显示” restored it. |
| Table sort, expand, open session | **Passed.** Name sort moved to `aria-sort="ascending"`; expansion showed the session header and two session rows; opening a session closed the panel and revealed the host conversation. |
| CSV/JSON export | **Passed.** Downloads produced a 4-row × 38-column CSV and a JSON document with one project object. |
| 390 px layout | **Passed.** Panel width 390 px, no horizontal body overflow, KPI two-column layout, and the narrow sort controls visible. |
| Light and dark themes | **Passed.** Light panel rendered on white; toggling the real host `data-ds-dark-theme` attribute rendered the dark panel with the dark cost color. |
| `smoke:web` | **Passed** against the temporary launch address; no launch secret was written to the report. |

Real generations used: **2** (one long streaming answer, one tool-approval
request). The optional unpriced-model generation was **not** run because the
temporary profile had no unpriced model; no provider was added.

Uncovered in this real-Web run, and still covered only by the synthetic fixture:

- Pending-price chip and custom-price save/refresh (no unpriced model in the
  temporary profile; optional run intentionally skipped).
- Partial and stale data banners/diagnostics (stale scenario intentionally
  skipped).
- The dark theme was switched through the host’s `data-ds-dark-theme` contract,
  not through a settings-page control.

After verification the test Web process was stopped, the temporary prefix,
home, profiles, credentials copy, downloads and browser profiles were deleted,
and port 18080 had no listener. The global `dsh` remains `0.2.1-alpha.4`;
`~/.dsh/profiles/web` still declares `@rongyi7/dsh-stats@0.4.3` and its bundle
list is unchanged.

## October 2026 verification (Harness 0.2.0-rc.2)


npm reports `latest` and `next` as `0.2.0-rc.2`, `alpha` as `0.2.1-alpha.3`.
`0.2.0-rc.2` introduces architectural updates across storage, projection domains, and token metering:
- **Storage layout**: `dsh-storage-json` added per-record storage layout (`storages/session_projcache/sessions/<id>.json`). The plugin implements dual reading: checking per-record directories when the single-file `storages/session_projcache.json` is absent.
- **Projection domain versions**: `dsh-session-projection-cache` bumped its domain version from 3 to 7 (`compatibleVersions: [3, 4, 5, 6]`). The plugin accepts projection domain versions 3 through 7.
- **Token meter state**: `dsh-token-meter` bumped `stateVersion` to 2 to track `last` state for `llm/retry-started` transaction rollback. The plugin supports both version 1 and 2 row payloads.
- **Module verification**: Pinned in an isolated fixture, passing all 6 checks in `scripts/harness-contract-smoke.mjs` (manifest, official persistence read/write, projection checkpoint/restore, StatsService aggregate with MiniMax M3 slot pricing, revision caching, and live Session snapshot agreement).
