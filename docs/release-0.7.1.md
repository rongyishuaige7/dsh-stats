# 0.7.1 release

Patch release, prepared 2026-12-20. It fixes four problems that a review of
`0.7.0` found: the DeepSeek sign-in read, the quick view's times, failed alert
saves, and where the host side looks for the DSH home. No RPC method or schema
changes, and `engines.dsh` and the peer ranges are unchanged.

**Status: published 2026-12-20 as `v0.7.1` (tag on `b48d420`) through npm
trusted publishing, with SLSA v1 provenance; npm `latest` points at it.**

The publish run succeeded on its first attempt. The tarball (shasum
`a53ef419`, 10 files) matches `b48d420` byte for byte. Its provenance is in the
Sigstore transparency log at index `4506523089`.

CI at `b48d420` passed all 14 jobs before the tag was pushed.

## What changed

**DeepSeek sign-in balance** (`95e313f`)

- The sign-in read sends the host's DSH version in `x-client-version`, not
  `0.0.0`. The host does not give plugins its version, but every DSH package
  ships in lockstep, so the plugin reads it from the manifest of
  `@deepseek-ai/dsh-typert-protocol`, which it already imports. It reads the
  manifest once per process.
- If the manifest cannot be read, the read still sends `0.0.0`.

**Sidebar quick view** (`94c68af`)

- The read time and the DeepSeek peak boundary are Beijing time, like the rest
  of the panel. When the system time zone is not UTC+8, the quick view now
  says "北京时间" / "Beijing time". In UTC+8 it stays short.

**Alert popover** (`870da0a`)

- Before, a failed save closed the popover and undid the line on the row. The
  error went only to the console.
- Now the popover stays open until the host keeps the line. If the host
  refuses the line or cannot be reached, the popover keeps the typed amount
  and says why:
  - "最多保存 64 条提醒线，请先清除一条不用的" when the store is full;
  - "没能保存到宿主，请稍后再试" otherwise.

  The row goes back to the host's line, and the message and the restored row
  appear together.
- While a save runs, Save and Clear use `aria-disabled`, so focus stays in the
  popover.

**DSH home** (`8552d83`)

- The host side first asks Harness for its home through the `dshHomePath`
  service. Hosts without the service get Harness's own rules: a `$DSH_HOME`
  of only spaces counts as unset, a leading `~` is expanded, and the path is
  made absolute.
- Before, the plugin used `$DSH_HOME || ~/.dsh` as written. A `$DSH_HOME` of
  only spaces or one starting with `~` pointed sessions, pricing and alert
  lines at a different directory than the host's.
- Only those setups see a change. Their pricing overrides and alert lines
  from the old directory are not moved.

## Compatibility

The `0.7.0` compatibility notes still apply. `engines.dsh` and the peer ranges
are unchanged.

- The host and client bundles add one exported constant (`alerts-full`). The
  `stats/alerts` request and result schemas are unchanged.
- `dshHomePath` and the `@deepseek-ai/dsh-typert-protocol` manifest are read
  only if they exist. Hosts without them behave as described above.

## Verification

- Full test suite: **823 tests / 164 files**. They pass in the default
  timezone and `TZ=UTC`. Locally, `tests/pricing-delivery.test.js` needs
  `--testTimeout=90000`, because each `git` call takes about 2 s on this
  machine.
- CI: `95e313f`, `94c68af`, `870da0a` and `8552d83` each passed all 14 jobs.
  - The browser fixture smoke (`npm run smoke:browser`, in the Build & verify
    job) now also checks a refused save and a full store. It checks the kept
    amount, the message, `role="alert"`, the undone row, focus and the retry.
  - The Harness contract smoke checks, for each release, that a sign-in read
    carries that release's version. It also checks that the plugin keeps its
    files under the home that `dshHomePath` names.
- Unit tests:
  - `tests/deepseek-account.test.js` covers the version;
  - `tests/glance.test.js` covers the Beijing labels;
  - `tests/alert-sync.test.js` covers the refusals;
  - `tests/host-home.test.js` covers the home rules.
- Not run yet:
  - a real sign-in read against the DeepSeek Platform. It needs
    `smoke:web` with `DSH_SMOKE_EXPECT_DEEPSEEK_ACCOUNT=1` on a Web profile
    signed in to DeepSeek without an API key; see
    [compatibility.md](compatibility.md);
  - a Web run of the DSH 0.3.0 read path, carried over from `0.7.0`.

## Upgrade

```bash
# Web
dsh plugin --profile web add -w @rongyi7/dsh-stats@0.7.1

# Desktop app: use the CLI bundled with the app
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats@0.7.1
```

Restart the host after replacing the plugin.

## Release steps

1. **Release commit.**
   - Set the version to `0.7.1` in `package.json`, `package-lock.json` and
     `lib/client.js`.
   - In both READMEs, update the version paragraph and the release links.
   - In both usage guides, update the version lines, §1.4 and the §1.8
     table. The popover and Beijing-time changes are already documented.
2. **Tag.** After CI passes on the release commit, put a lightweight `v0.7.1`
   tag on it and push the tag. `publish.yml` then publishes through npm
   trusted publishing with provenance and sets `latest`.
3. **Record.** Mark this file as published, with the shasum, the file count
   and the Sigstore index.

## Known limitations

- The `x-client-version` comes from the DSH package version, not the desktop
  app's own version. The Platform has not been checked against a real
  sign-in.
- Carried over from `0.7.0`:
  - the sidebar shows the last read, kept per browser;
  - the sidebar shows no daily cost;
  - the DSH 0.3.0 read path has no Web run;
  - `0.3.0-rc.4` has passed the contracts only;
  - Gemini 4 cache writes from 2027-01-12 are not modelled;
  - the market icon waits for awesome-dsh-plugin#24808.
