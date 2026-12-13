# 0.5.4 release

Patch release, 2026-12-13. It supports DSH `0.3.0` and lists `0.2.2-rc.5` and
`0.3.0-rc.1` as verified releases. No interface change, no catalog format
change, no new runtime dependency.

**Status: published 2026-12-13 as `v0.5.4` (tag on `363a353`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. The tarball (shasum
`677f48bc`, 10 files) matches `363a353` byte for byte. Its provenance is in the
Sigstore transparency log at index `4373074108`.

## Why

DSH `0.3.0-rc.1` is now the npm `next` tag and `0.3.0-alpha.1` the `alpha` tag.
`0.3.0` removes the projection checkpoint API the plugin used for stored
sessions:

- `sessionProjections.restore`, `restoreFloor` and `checkpoint`;
- `sessionProjectionCache.coldSnapshot`.

`0.5.3` declares `engines.dsh: <0.3.0-0`, so DSH `0.3.0` refuses to install or
activate it.

## What changed

**DSH 0.3.0 support**

- On hosts with `sessionProjections.getProjections` and `sessionData.open`, a
  stored session is read with one `sessionData` read open.
  - Usage and durations are derived from those events, as on every other host.
  - The title and list metadata come from `getProjections` over the same data.
  - That cut is ignored unless it ends at the log end. A projection unit
    whose transition stopped is dropped with `OFFICIAL_PROJECTION_UNIT_STOPPED`.
- Live sessions use `getProjections`. The deprecated alias `snapshot` is used
  only where `getProjections` does not exist.
- On `0.3.0` the plugin no longer reads `session_projcache.json`.
- Hosts without these services keep their existing paths.

**Compatibility**

- `engines.dsh` is `>=0.1.0-rc.6 <0.4.0-0`. It admits every `0.3.x` build and
  refuses `0.4.0` prereleases.
- Every DSH peer adds `^0.2.2-rc.5 || ^0.3.0-rc.1`.
- `scripts/harness-versions.json` lists `0.2.2-rc.5` and `0.3.0-rc.1`. CI runs
  their contracts on Node 24, as their `engines.node` requires.

**Pricing**

The bundled signed catalog is `2026101878`, with 1195 rules for 471 models. Since
`0.5.3` (`2026101875`):

- it adds OpenRouter's `openai/gpt-5`, `gpt-5-mini` and `gpt-5-nano`;
- it gives 18 OpenRouter models a new price period.

Existing installs already receive these through the signed catalog update.

**Verification tooling**

- The contract smoke covers the `0.3.0` read faces:
  - `getProjections` over a read open, with fork exclusion and `asOfSeq`;
  - `sessionData.open` in the "no reopen on unchanged revisions" count;
  - a projection cache write read back through `getProjectionsFromCache` and
    a seeded read open.
- `DSH_SMOKE_EXPECT_PRICING=1` reads the catalog number from the pricing
  updates section. Since `39bbf36` the models page shows the publish time
  instead.

## Compatibility

| Harness | Verification |
| --- | --- |
| `0.1.3-alpha.2` … `0.2.1-rc.4` | Real-module contracts in CI, unchanged. |
| `0.2.2-rc.5` (npm `latest`) | Full Web verification on 2026-12-13 (Node 24.24.0, Headless Chrome 158). Contract 7/7. |
| `0.3.0-rc.1` (npm `next`) | Full Web verification on 2026-12-13 (Node 24.24.0, Headless Chrome 158). Contract 8/8. |
| `0.3.0-alpha.1` (npm `alpha`) | Contract 8/8. Admitted by `engines.dsh`, but not a verified release. |

Both Web runs used a tarball packed from `2ceb846`. Its version field still
read `0.5.3`, but its host code is the same as `0.5.4`'s. On `0.3.0-rc.1` it was
installed after an exact-version exemption, because the version field still
carried the old `engines.dsh`.

Each run passed `smoke:web`:

- data status `exact`;
- all four tabs rendered at 1440 and 390 px;
- 0 console errors, runtime exceptions and failed requests;
- the pricing drawer showed catalog `2026101878` with 471 models and 1195 rules.

Details are in [the compatibility matrix](compatibility.md).

## Verification

- Full test suite: **732 tests / 154 files** pass in the default timezone and
  `TZ=UTC`.
- The contract smoke passes locally on `0.2.1-rc.4` (6/6), `0.2.2-rc.5` (7/7),
  `0.2.3-alpha.4` (7/7), `0.3.0-alpha.1` (8/8) and `0.3.0-rc.1` (8/8).
- CI at `9e9f17a`:
  - Build & verify passed;
  - the Node 24 test job passed;
  - all 11 Harness contract jobs passed, including `0.2.2-rc.5` and
    `0.3.0-rc.1` on Node 24.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.5.4

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.5.4
```

Restart the host after replacing the plugin. If you granted
`dsh plugin allow-version` for `0.5.3` on a `0.3.0` build, `0.5.4` no longer
needs that exemption.

## Known limitations

- `0.3.0-alpha.1` loads but had only the contract smoke, not a Web run.
- On `0.3.0` the plugin reads each changed session's log once per refresh.
  Unchanged sessions reuse their previous result. The zero-I/O
  `getProjectionsFromCache` read may lag the log, so the plugin does not use it
  for statistics.
- These stay outside the catalog:
  - seven OpenRouter candidates (`~` aliases and two `:batch` variants);
  - Gemini Omni video output, which keeps a provisional rule.
