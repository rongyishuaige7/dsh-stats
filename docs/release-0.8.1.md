# 0.8.1 release

Patch release, prepared 2026-12-27. The Year in Review entry now runs the
published tool
[agent-report-2026](https://github.com/rongyishuaige7/agent-report-2026)
instead of asking the model to write a report from scratch. No RPC method,
schema or stored file changes, and `engines.dsh` and the peer ranges are
unchanged.

**Status: published 2026-12-27 as `v0.8.1` (tag on `f051b2b`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. All 10 files in the tarball
(shasum `a011d29e`) match `f051b2b`, and it is the same tarball that passed the
real Web runs. Its provenance is in the Sigstore transparency log at index
`4596090936`.

CI at `f051b2b` passed all 16 jobs before the tag was pushed.

## What changed

**Year in Review** (`06c2565`, `3a46fc5`)

- The prompt is the tool's standard one, in three steps: list the projects and
  stop once to ask what to redact, collect, then render an offline page. The
  tool counts, redacts and lays out; the model only writes a few short texts.
- Before, the model wrote a log parser and a whole page every time. Numbers and
  looks varied, and raw logs, including those of hidden projects, entered its
  context.
- The plugin adds only what the tool cannot work out for DSH: estimated spend,
  cache savings, development time, and how many projects are hidden in the
  panel. They are marked as DSH only, because the report covers every local
  client. Sessions, tokens, models and project names are no longer in the
  prompt.
- The menu hint and the toasts say that one privacy question comes first.

**Pricing**

The bundled signed catalog is `2026101920`, with 1400 rules for 511 models
(`0.8.0` shipped `2026101919`, 1391 rules). Installs already receive it through
the signed catalog.

## Verification

- Full test suite: **925 tests / 175 files**, in the default timezone and
  `TZ=UTC`.
- The commands in the prompt were run as written against
  `@rongyi7/agent-report-2026@0.1.6` with synthetic sessions, in both
  languages. An excluded project left neither its name nor its prompts in the
  summary or the page.
- Real Web runs on Harness `0.3.0-rc.4` and `0.3.0-rc.5`, each in an English and
  a Chinese browser; see [compatibility.md](compatibility.md).
- Not run yet: sending the prompt to a model, and the desktop app with this
  package. The other open items of [0.8.0](release-0.8.0.md) still apply.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.8.1

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.8.1
```

Restart the host after replacing the plugin.

## Known limitations

- The first step downloads the tool from npm, so it needs a network connection.
  It always takes the latest version of the tool.
- The tool does not know which projects are hidden in the panel. Its first step
  lists their names to the model; exclude them in your reply.
- The known limitations of `0.8.0` still apply, except the one about the report.
