# 0.8.0 release

Prepared 2026-12-27. It adds a monthly budget, session search and details,
monthly trends with a breakdown by project and channel, subscription alerts in
the sidebar and a seasonal Year in Review entry. The panel opens from a saved
snapshot, and the host re-reads far fewer logs after a restart.

**Status: published 2026-12-27 as `v0.8.0` (tag on `bf0526d`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. All 10 files in the tarball
(shasum `f2579ff4`) match `bf0526d`. Its provenance is in the Sigstore
transparency log at index `4595852551`.

CI at `bf0526d` passed all 16 jobs before the tag was pushed.

**Version number.** There is a new host RPC (`stats/budget`) and a new
host-side file, so this is a minor release, by the same rule as `0.7.0`.

## What changed

**Overview**

- The month view can hold a monthly budget in CNY. The cost card shows the
  progress: yellow from 85%, red from 100% with the amount over. It compares
  the priced cost of that month and never blocks a call.
- A search box above the project table matches session titles, projects, paths,
  models and providers, and opens the projects whose sessions match.
- A session opens in place to show turns, hit rate, durations and the usage of
  each model. A project with sub-agent sessions shows their cost and share.
- The date and month open a picker. Development time is the fourth card.
- The export menu can copy a Markdown summary of the current scope.

**Timeline and trends**

- The day chart has a crosshair that snaps to the half hour and shows its
  amount and projects.
- Trends has a Monthly range, one bar per calendar month, 24 at most.
- The share section breaks down by model, project or channel (pay-as-you-go,
  subscription, unpriced), with a ring and a scrollable table.

**Balance and sidebar**

- A subscription window with less than 20% left shows the sidebar dot, red
  below 5%. The quick view adds today's estimated cost from the last sync.
- "About N days left" falls back to the last 30 days when 7 are not enough.
- A custom route whose base URL is `https://api.deepseek.com` or
  `https://api.moonshot.cn` reads that platform's official balance with its
  own key. Routes sharing a key are listed once. The idea comes from #1 by
  Joxos.

**Year in Review**

- From December 15 to January 25 (Beijing time) the header shows an entry that
  opens a new conversation and fills in a prompt. The user sends it. The export
  menu has the same item all year.
- The numbers match the panel, projects hidden in the panel are left out, and
  a draft in the composer is never replaced.

**Keyboard**

- `1`–`4` switch tabs, `[` and `]` step through dates, `T` jumps to the latest
  one and `R` refreshes. They do nothing in an input or with a menu open.

**Speed**

- The host keeps per-session totals in
  `$DSH_HOME/cache/dsh-stats-sessions.v1.json` (48 MB at most, no conversation
  text). Unchanged logs are not decompressed again after a restart.
- The browser keeps the last result in IndexedDB for up to 7 days, scoped to
  the DSH home. The panel paints from it and then shows the live read.
- Pricing merges usage rows after quoting and looks each identity up once.

**Fixes**

- `deepseek-v4-flash` usage from 2026-09-10 is billed at the V4.1 Flash prices
  DeepSeek announced for that date, not from 2026-09-25. Installs already
  receive this through the signed catalog.
- On the desktop app the panel no longer sits under the window's drag area.
- Sessions that cross midnight split their durations by Beijing day.
- Custom prices no longer fall back to the bundled cache saving or peak rates.

**Pricing**

The bundled signed catalog is `2026101919`, with 1391 rules for 510 models
(`0.7.0` shipped `2026101888`, 1280 rules).

## Compatibility

`engines.dsh` (`>=0.1.0-rc.6 <0.4.0-0`) and the peer ranges are unchanged, so
the `0.7.0` compatibility notes still apply. `0.4.0` prereleases are refused.

- New RPC method `stats/budget` (`get`, `set`, `merge`). On a host without it
  the panel keeps the budget in the browser.
- `stats/providers` also returns `hostScope`, a hash that says which DSH home
  answered.
- The `statsRoute` projection moves to state version 4, so DSH rebuilds that
  row for each session once after the upgrade.
- New local files: the budget
  (`$DSH_HOME/plugins/dsh-stats/monthly-budget.json`) and the session cache
  above. Deleting the cache is safe.

## Verification

- Full test suite: **923 tests / 175 files**. They pass in the default timezone
  and `TZ=UTC`. Locally, `tests/pricing-delivery.test.js` needs a longer
  `--testTimeout`, because each `git` call is slow on this machine.
- CI covers the browser fixture smoke and the module contracts of every listed
  Harness release, from `0.1.3-alpha.2` to `0.3.0-rc.5`.
- Real Web runs on Harness `0.3.0-rc.4` and `0.3.0-rc.5`, each in an English and
  a Chinese browser; see [compatibility.md](compatibility.md). They found and
  confirmed the fix of two faults in the Year in Review entry (`8b7e7dc`).
- Not run yet:
  - the desktop app with this package, including the window drag fix;
  - live balances, subscription alerts and custom routes on official hosts
    against real accounts;
  - a real DeepSeek sign-in read, carried over from `0.7.1`;
  - sending the Year in Review prompt to a model.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.8.0

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.8.0
```

Restart the host after replacing the plugin.

## Release steps

1. **Release commit.** Set the version in `package.json`, `package-lock.json`
   and `lib/client.js`, and update both READMEs and usage guides.
2. **Tag.** After CI passes on the release commit, put a lightweight `v0.8.0`
   tag on it and push the tag. `publish.yml` then publishes through npm trusted
   publishing with provenance and sets `latest`.
3. **Record.** Mark this file as published, with the shasum, the file count and
   the Sigstore index.

## Known limitations

- The Year in Review report is made by the model in the conversation from the
  local logs, so that model can see hidden projects. The prompt only asks it
  not to name them.
- The README screenshots are from an earlier version.
- `0.4.0` prereleases of DSH pass the module contracts but are refused by
  `engines.dsh`.
- Carried over from `0.7.1`: the sidebar shows the last read, kept per browser;
  Gemini 4 cache writes from 2027-01-12 are not modelled.
