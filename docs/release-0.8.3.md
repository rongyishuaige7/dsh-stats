# 0.8.3 release

Patch release, prepared 2026-12-28, after a full review of the plugin. It fixes
stale figures, a cost share and several faults of the panel. No RPC method,
schema or stored file changes, and `engines.dsh` and the peer ranges are those
of `0.8.2`.

**Status: published 2026-12-28 as `v0.8.3` (tag on `dc8ad60`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. All 10 files in the tarball
(shasum `1b9d0755`) match `dc8ad60`, and it is the same tarball that passed the
real Web runs. Its provenance is in the Sigstore transparency log at index
`4611186808`.

CI at `dc8ad60` passed all 17 jobs before the tag was pushed.

## What changed

**Figures**

- On DSH `0.3.x` and `0.4.x`, a session that is not open is read again when DSH's
  projection cache moves on. It could keep its first figures until its log
  changed (`cd7df8c`).
- Under a day or month filter, the last-active time is a recorded one. It used to
  be the end of a half-hour slot. A session created outside the window no longer
  adds its creation day to the figures (`c1aaa99`).
- A regular balance read during a manual refresh waits for the new balance. It
  used to put the old one back on screen for up to a minute (`9f5bb03`).
- A project with some usage awaiting a price keeps its cost share, based on the
  priced part. Leaving it out inflated the shares of the other projects
  (`cde4545`).
- The check that keeps the saved snapshot of another DSH home off the screen now
  reads the workspace id the client sends; it never applied before (`2886f70`).

**Panel**

- Projects opened by a search can be closed (`cdfe3c4`).
- The copied summary uses the punctuation of the panel language, and the export
  button says when copying failed (`cde4545`).
- Monthly trends put each label under its bar, and an empty day of the heatmap no
  longer turns white under the pointer (`7f709cc`, `9db25da`).
- The keyboard focus ring shows in full on the tabs and the model table
  (`770f02a`).
- The project details lose a doubled line, and their figures share a baseline
  (`04557a7`).

**Year in Review** (`0a47cc4`)

- The prompt goes only into DSH's own chat composer. If the panel cannot tell
  which editor that is, or a new chat does not open, the prompt is copied
  instead.
- A composer that shows a paste late no longer receives the prompt twice, and a
  draft made of an attachment or a mention counts as a draft.

**Pricing**

The bundled signed catalog is `2026101923`, with 1406 rules for 511 models
(`0.8.2` shipped `2026101920`, 1400 rules). Installs already receive it through
the signed catalog.

## Verification

- Full test suite: **941 tests / 175 files**, in the default timezone and
  `TZ=UTC`.
- Real Web runs on Harness `0.4.0-rc.1` and `0.3.0-rc.5`, each in an English and
  a Chinese browser; see [compatibility.md](compatibility.md).
- CI's browser fixture now checks both focus rings in the light and dark themes.
- Not run: real provider accounts (the balance fix is covered by simulated ones),
  the desktop app on `0.4.0`, the `0.4.0-alpha` releases, and sending the Year in
  Review prompt to a model.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.8.3

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.8.3
```

Restart the host after replacing the plugin.

## Known limitations

- The known limitations of `0.8.2` still apply.
