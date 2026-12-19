# 0.6.0 release

Minor release, 2026-12-19. It adds a month view, balance runway, cache
savings, the range's most expensive sessions and peak-rate hours to the
panel. Sessions are read the same way as in `0.5.4`. No catalog format
change, no new runtime dependency.

**Status: published 2026-12-19 as `v0.6.0` (tag on `047fcf4`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. The tarball (shasum
`e9fb639d`, 10 files) matches `047fcf4` byte for byte. Its provenance is in the
Sigstore transparency log at index `4484519393`.

CI at `047fcf4` passed all 14 jobs. The pricing bot published a newer catalog
in `f597b59` after the release commit; installs receive it through the signed
catalog update.

## Why

`0.5.4` answers "what did this day or this range cost". It does not answer
what people check most often after that:

- how this month compares with the last one;
- how long a balance will last;
- what the cache and the off-peak hours are worth;
- which sessions the money went to.

Every answer here comes from statistics the panel already loads. Nothing
new is read from the host or the providers.

## What changed

**Month view**

- The overview and timeline nav is 按日 / 按月 / 全部. Month mode clips
  projects to one Beijing-time calendar month and steps through months
  with activity.
- The cost card shows the change against last month, active days and the
  daily average. The current month is compared with the same days of last
  month; the hover text names both date ranges.
- The project table, development time and the timeline matrix cover only
  that month. The matrix fits the whole month on one page.
- 按月 → 按日 lands on a day of the month being viewed; 按日 → 按月 opens the
  month of the day being viewed.

**Balance runway**

- Balance accounts show 约可用 N 天 after the amount: the balance divided by
  the daily average of the estimated cost through that account in the last
  7 days. The hover text gives the 7-day total and the average.
- Costs stay in their own currency, so an OpenRouter dollar balance is
  compared with dollar costs. There is no FX conversion.
- It is hidden with fewer than 3 active days, any unpriced usage, costs in
  another currency, sessions without per-slot usage, or a stale balance.

**Cache savings**

- The Token cards on the overview and trends pages follow the hit rate
  with 省 ¥X: how much more the cache-hit input would have cost at the
  uncached price, quoted with the same rule at the same moment.
- Subscription and free usage save nothing. Rows that cannot be priced in
  full are left out, and the hover text says so.
- An expanded project shows its own figure right after its cache hit.

**Most expensive sessions**

- The trends page ends with the range's five most expensive sessions, or
  the five with the most tokens on the Token metric. Only the part inside
  the range counts.
- Each row shows project and day, model, duration, tokens, cost and share
  of the range. The title opens the conversation.

**Peak-rate hours**

- The day timeline shades the weekday peak hours of prices with a
  peak/off-peak split, names them in the legend and tags peak bars and
  half-hour details.
- The summary adds the day's peak-rate spend and its share. The info tip
  gives the hours, the multiple and what moving that usage would save.
- Weekends and public holidays stay unshaded. Today only DeepSeek prices
  have the split.

**Host and RPC**

- A quote from a price with a peak/off-peak split carries
  `pricing.timeOfUse` (`peak` or `offPeak`). Peak quotes also carry
  `pricing.offPeakAmount`, the same usage at the off-peak price.
- Both fields are optional in the RPC schema. Costs recorded by an older
  host are re-quoted in the panel, so the peak view works on them too.

**Pricing**

The bundled signed catalog is `2026101883`, with 1266 rules for 487 models.
Since `0.5.4` (`2026101878`):

- it adds OpenAI `gpt-6.3-astra`, Google `gemini-helium` and 14 OpenRouter
  models;
- it gives 38 OpenRouter models 55 new price periods.

The collector reads Google's pricing page in its new Markdown form and stops
the OpenAI Standard section at the next heading. Existing installs already
receive these prices through the signed catalog update.

## Compatibility

| Harness | Verification |
| --- | --- |
| `0.1.3-alpha.2` … `0.3.0-rc.1` | Real-module contracts in CI at `3ecae19`, all 11 jobs passed. |
| `0.2.2-rc.5`, `0.3.0-rc.1` | Full Web verification on 2026-12-13 with the `0.5.4` host code. Not rerun for `0.6.0`. |
| `0.3.0-rc.4` (npm `latest` and `next`) | Real persistence and projection contracts passed in the Harness watch on 2026-12-19 at `3ecae19`. Admitted by `engines.dsh`, not a verified release. |
| `0.3.0-alpha.1` (npm `alpha`) | Same as above. |

`engines.dsh` and the peer ranges are unchanged from `0.5.4`. The host code
changed only in `src/pricing.cjs` (the two quote fields) and
`src/rpc-schemas.cjs` (the two optional fields). The session read paths that
passed the 2026-12-13 Web runs are the same.

Details are in [the compatibility matrix](compatibility.md).

## Verification

- Full test suite: **768 tests / 159 files** pass in the default timezone and
  `TZ=UTC`.
- CI at `3ecae19`:
  - Build & verify passed. Its browser fixture smoke checks the runway,
    cache savings, most expensive sessions and peak-rate hours; the month
    view is covered by `tests/month-view.test.js`;
  - the Node 24 test job passed;
  - all 11 Harness contract jobs passed.
- `npm run verify:pricing` verifies signed catalog `2026101883`.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.6.0

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.6.0
```

Restart the host after replacing the plugin.

## Known limitations

- `0.3.0-rc.4`, now npm `latest`, has passed the contracts but not a Web run.
- Peak-rate hours are shown for DeepSeek only, the one provider with a
  peak/off-peak price in the catalog.
- The runway uses only the last 7 days, so a burst or a pause moves it
  quickly.
- These stay outside the catalog:
  - seven OpenRouter candidates (four `~` aliases, `deepseek/deepseek-v3.2`
    and two `openai/gpt-4o` `:batch` variants);
  - Gemini 4 cache writes at 1.25x the input price from 2027-01-12 (Batch
    excluded), not yet modelled.
