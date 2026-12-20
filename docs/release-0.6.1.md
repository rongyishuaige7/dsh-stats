# 0.6.1 release

Patch release, prepared 2026-12-20. It changes how numbers, costs and
export files read, remembers the project sort, and fetches a fresh balance
after a top-up. It also adds npm keywords and market assets. The host code,
RPC schemas and session reads are unchanged from `0.6.0`.

**Status: prepared, not published.** The version bump, the `v0.6.1` tag and
the npm publish wait for the owner's approval.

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

The `0.6.0` compatibility table still applies. Since `0.6.0` only client files
changed. `engines.dsh`, the peer ranges, the host code and the RPC schemas
are unchanged. All 11 Harness contract jobs passed at `2f675cd`.

## Verification

- Full test suite: **771 tests / 159 files** pass in the default timezone and
  `TZ=UTC`.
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
- Carried over from `0.6.0`:
  - `0.3.0-rc.4` has passed the contracts but not a Web run;
  - Gemini 4 cache writes (1.25x input from 2027-01-12) are not modelled.
