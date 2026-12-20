# 0.6.1 release

Prepared 2026-12-20. It changes how numbers, costs and export files read,
remembers the project sort, and fetches a fresh balance after a top-up. It
also adds npm keywords and market assets. A second batch reads the DeepSeek
sign-in wallet, keeps balance alert lines on the host, and lets the sidebar
entry show the last balance read.

**Status: prepared, not published.** The version bump, the tag and the npm
publish wait for the owner's approval.

**Version number.** The second batch adds a host RPC (`stats/alerts`) and a
host-side file, so `0.7.0` fits semantic versioning better than `0.6.1`. The
owner picks the number before the release commit; this file is renamed to
match.

## Why

A December review against the top usage plugins found a few small problems:

- Large token counts read `5407M`.
- Costs lost their decimals once they passed ¥1,000.
- Every amount was orange, so real warnings did not stand out.
- Each export overwrote the last one.
- The project sort reset every time the panel opened.
- A balance checked right after a top-up still showed the cached amount.

The same review found two distribution gaps. The plugin did not appear in
searches for the `dsh-plugin` keyword, and the market card had no icon or
screenshots.

It also found three balance gaps:

- Users who signed in to DeepSeek without an API key saw no balance.
- Alert lines lived in one browser, so desktop and Web disagreed.
- Nothing outside the panel said a balance was low.

## What changed

**Numbers**

- Token counts of a billion or more use B: `5.4B`, not `5407M`. A value that
  rounds to 1000 moves up a unit, so 999,960 reads `1M`.
- Costs from ¥0.01 up show two decimals with thousands separators:
  `¥1,348.50`, not `¥1349`. Sub-cent costs keep four decimals. Chart axes keep
  their compact labels (`¥1.5k`).

**Colour**

- Amounts use the text colour in both themes and stay bold. Orange and amber
  are left for warnings: a low cache hit, a low balance, a pending price.
- The project cost-share bar is grey.

**Export**

- File names say what they cover:

  | Scope | CSV file name |
  | --- | --- |
  | One day | `dsh-usage-2026-12-18.csv` |
  | One month | `dsh-usage-2026-11.csv` |
  | 全部 | `dsh-usage-all-<today>.csv` |
  | Trends, last 7, 30 or 90 days | `dsh-usage-last30d-<today>.csv` |

  JSON exports use the same names with `.json`. The file contents are
  unchanged.

**Project table**

- The sort column and direction are saved with the other panel preferences
  (`dsh-stats.projectSort`) and stay set after the panel closes. An unknown
  value falls back to cost, highest first.

**Balance**

- After a 充值, 管理 or 控制台 link opens a provider console, the first
  balance read after the window regains focus skips the host's five-minute
  cache.
- That read runs in the background, once per link opened. There is no timer
  and no polling.
- The host API has a single `force` flag, so every connected account is
  re-read, not only the one whose link was opened.

**DeepSeek sign-in balance**

- On hosts that provide the DeepSeek account service, a signed-in account
  without an API key gets its own row (`deepseek-account`), with top-up and
  granted amounts and a 充值 link.
- When a DeepSeek API key is configured, only the API-key row is listed.
- Signing out removes the row and its cached balance. Hosts without the
  service show no sign-in row.

**Alert lines on the host**

- Lines are saved in `$DSH_HOME/plugins/dsh-stats/balance-alerts.json`
  (mode 0600), so the desktop app and Web share them.
- The balance tab reads the file once per visit. Saving a line writes it at
  once; a failed save re-reads the file.
- Lines an earlier version kept in the browser move to the host the first
  time the balance tab opens. A line the host already has for that account
  wins.
- At most 64 lines; a damaged or oversized file reads as no lines.

**Sidebar entry**

- The "用量" entry keeps the balance tab's last read in `localStorage`
  (`dsh-stats.balanceGlance`).
- A dot appears on the icon when an account is used up (red), below its
  alert line, or under about 3 days left (yellow). The accessible name then
  reads "用量，有账户需要关注".
- Hover or keyboard focus shows each balance and when it was read. With a
  DeepSeek account listed, one more row gives the peak or off-peak period
  and when it ends, from the bundled price calendar.
- The entry never queries, polls or pops anything up. It changes only when
  the balance tab reads a new result.

**Distribution**

- npm keywords now include `dsh-plugin` and `deepseek-harness`. They take
  effect with this release.
- The repository now has two market files. Neither is in the npm package,
  which still has 10 files.
  - `screenshots.json` lists six existing screenshots. awesome-dsh-plugin
    picks it up on its next build.
  - `assets/icon-180.png` is proposed as the market icon in
    [awesome-dsh-plugin#24808](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24808),
    together with an updated description. That PR is still open.

**Pricing**

The bundled signed catalog is `2026101888`, with 1280 rules for 492 models.
Since `0.6.0` (`2026101883`):

- it adds five OpenRouter models: `prime-intellect/intellect-4` and its
  `:free` variant, `meta/muse-glimmer-1.5`, `qwen/qwen4-35b-a3b:batch` and
  `deepseek/deepseek-v4.1-flash-1214`;
- it gives five OpenRouter models nine new price periods.

Existing installs already receive these prices through the signed catalog
update. If the pricing bot publishes again before the release, the release
commit records the final catalog.

## Compatibility

The `0.6.0` compatibility table still applies. `engines.dsh` and the peer
ranges are unchanged.

Host changes since `0.6.0`:

- New RPC method `stats/alerts` (`get`, `set`, `merge`). The panel
  treats a missing method as an older host and keeps alert lines in the
  browser, as before.
- The host reads the optional `deepseekAccount` service. It is not declared
  in `inject`, so hosts without it load the plugin unchanged.
- Session reads and the closed-panel contract are unchanged: the sidebar dot
  adds no aggregation and no RPC call.

All 11 Harness contract jobs passed at `2f675cd` (first batch); the second
batch's results are under Verification.

## Verification

- Full test suite: **796 tests / 162 files** pass in the default timezone and
  `TZ=UTC`. Locally, `tests/pricing-delivery.test.js` needs a longer
  timeout because each `git` call takes about 2 s on this machine; it passes
  with `--testTimeout=90000`.
- Second batch, CI: `c6d1291` and `23e8728` passed all 14 jobs. The fixture
  smoke now also checks:
  - that a saved alert line reaches the host store and stays out of
    `localStorage`;
  - that browser lines move to the host once, and stay in the browser when
    the host lacks `stats/alerts`;
  - the sidebar dot, its accessible name and the quick view after a line is
    set.
- Second batch, unit tests: `tests/deepseek-account.test.js`,
  `tests/alerts-store.test.js` and `tests/glance.test.js`.
- CI at `2f675cd`: all 14 jobs passed. Its browser fixture smoke checks:
  - the export file names, read from the captured download;
  - that the project sort survives closing and reopening the panel;
  - exactly one forced balance read after a link is opened and the window
    regains focus.
- The cost colour has no automated check. The smoke screenshots from
  `e906df9` were checked by eye: amounts are in the text colour in both
  themes.
- Unit tests:
  - `tests/pure.test.js` covers the number formats and the export names;
  - `tests/overview-model.test.js` covers the sort fallback.
- `npm run verify:pricing` verifies signed catalog `2026101888`.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.6.1

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.6.1
```

Restart the host after replacing the plugin.

## Release steps (after approval)

1. **Release commit.**
   - Set the version to `0.6.1` in `package.json`, `package-lock.json` and
     `lib/client.js`.
   - In both READMEs, update the version paragraph and the release links.
   - In both usage guides, update the version lines and §5.3 Export (file
     names), and add the saved sort and the refresh after a top-up link.
     The sign-in balance, the host alert lines and the sidebar entry are
     already documented.
2. **Tag.** Put a lightweight `v0.6.1` tag on that commit and push it.
   `publish.yml` then publishes through npm trusted publishing with
   provenance.
3. **Record.** Mark this file as published, with the shasum, the file count
   and the Sigstore index.

## Known limitations

- After a top-up link, every connected account is re-read; see Balance above.
- The forced read waits for the window to regain focus. If a link opens
  without the window losing focus, it happens on the next focus instead.
- The market icon appears only after awesome-dsh-plugin#24808 is merged.
- The sidebar shows the last read, not a live balance. Its copy lives in each
  browser, so desktop and Web can show different reads even though they share
  alert lines.
- The sidebar does not show today's cost: computing it would break the
  closed-panel no-aggregation contract.
- The DeepSeek sign-in row needs the host's account service; the plugin
  does not read DeepSeek web credentials itself.
- Carried over from `0.6.0`:
  - `0.3.0-rc.4` has passed the contracts but not a Web run;
  - Gemini 4 cache writes (1.25x input from 2027-01-12) are not modelled.
