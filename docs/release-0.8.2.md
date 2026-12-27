# 0.8.2 release

Patch release, prepared 2026-12-27. It lets the plugin install on DSH `0.4.x`.
The code is that of `0.8.1`; only the declared version ranges change.

**Status: published 2026-12-27 as `v0.8.2` (tag on `0c1b4ec`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. All 10 files in the tarball
(shasum `aaf7284f`) match `0c1b4ec`, and it is the same tarball that passed the
real Web runs. Its provenance is in the Sigstore transparency log at index
`4596546972`.

CI at `0c1b4ec` passed all 17 jobs before the tag was pushed.

## What changed

**Compatibility** (`d9dd016`)

- `engines.dsh` is `>=0.1.0-rc.6 <0.5.0-0`. It ended at `<0.4.0-0`, so DSH
  `0.4.0-rc.1`, the npm `next` release, refused to install `0.8.1`.
- Every DSH peer adds `^0.4.0-rc.1`.
- `0.5.0` prereleases are refused until one is verified.

## Verification

- Full test suite: **925 tests / 175 files**, in the default timezone and
  `TZ=UTC`.
- Module contracts on `0.4.0-rc.1`: 9/9. CI now runs them on every push.
- Real Web runs on Harness `0.4.0-rc.1` and `0.3.0-rc.5`, each in an English and
  a Chinese browser; see [compatibility.md](compatibility.md).
- Not run yet: the desktop app on `0.4.0`, and the `0.4.0-alpha` releases, which
  the new range also admits. The open items of [0.8.1](release-0.8.1.md) still
  apply.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.8.2

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.8.2
```

Restart the host after replacing the plugin. An exemption granted for `0.8.1` on
`0.4.0-rc.1` is no longer needed.

## Known limitations

- The known limitations of `0.8.1` still apply, except the refusal on `0.4.x`.
