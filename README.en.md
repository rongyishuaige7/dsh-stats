<h1 align="center">DSH Usage</h1>

<p align="center">A usage dashboard for DeepSeek Harness: tokens, development time and estimated cost by project, plus balances and quotas for configured accounts.</p>

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rongyi7/dsh-stats"><img src="https://img.shields.io/npm/v/@rongyi7/dsh-stats?color=1677ff&amp;label=npm" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@rongyi7/dsh-stats"><img src="https://img.shields.io/npm/dm/%40rongyi7%2Fdsh-stats?label=downloads" alt="npm monthly downloads"></a>
  <a href="https://github.com/rongyishuaige7/dsh-stats/actions/workflows/ci.yml"><img src="https://github.com/rongyishuaige7/dsh-stats/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/@rongyi7/dsh-stats?color=8b5cf6" alt="license"></a>
</p>

DSH Usage is a usage dashboard for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), available in the desktop app and on the web. It reads DSH session records and organizes tokens, development time and estimated cost by project, date and model. When a price cannot be confirmed it says so instead of guessing. `(｡•̀ᴗ-)✧`

The UI brand is **DSH Usage**; the install package is still **`@rongyi7/dsh-stats`**, the dependency name existing profiles already use. Both refer to this plugin.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/overview.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/hero-overview.png" alt="Light-mode overview with estimated cost, token composition and the project table" width="100%"></a>
  <br>
  <sub>Light mode · real desktop data with sensitive values masked · click for the full overview</sub>
</p>

> Except for the account balance page, screenshots come from the desktop app; project names, paths, session titles, account names and amounts are masked as xxxx. The balance page still uses isolated fixture demo data. They contain no API keys, cookies, management tokens or session content. Costs are derived from public prices; the provider's bill remains authoritative.

## 📦 Installation

The plugin installs into a DSH profile. The desktop app and Web are separate profiles (`desktop` and `web`); installing into one does not install into the other.

### Recommended: plugin market (DSH 0.2.1+)

Open **Settings → Plugin market**, search for **`dsh-stats`**, and install in one click.

The market lists come from [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin), where this plugin is now listed ([entry](https://awesome-dsh-plugin.com/p/rongyishuaige7/dsh-stats/)). If the market does not show it yet, your local index has not synced (it updates once a day) — use the command line below instead.

### Command line

The `-w` flag in both commands is pnpm's workspace install option, not a file path.

#### Desktop app

Install with the CLI bundled with the desktop app (macOS path below; on other systems use the matching `dsh` inside the app directory):

```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin \
  --profile desktop add -w @rongyi7/dsh-stats
```

Then quit DSH completely (Cmd+Q on macOS, not just closing the window) and open it again. The “Usage” entry sits at the bottom of the sidebar.

The desktop profile is managed by the app itself: a `dsh` installed separately from npm refuses to operate on the `desktop` profile. See the [installation section of the guide](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.en.md#11-desktop-app) for details.

#### Web

```bash
dsh plugin --profile web add -w @rongyi7/dsh-stats
```

Restart the Web host (`dsh web`), then reload the page. Reloading the browser alone does not reload host-side plugins.

For a custom profile, replace `desktop` / `web` with the real profile name.

### Versions and requirements

The plugin requires Node.js 22.15 or newer. The desktop app ships its own runtime, so no separate Node install is needed there.

The npm stable release is `0.8.3` (published 2026-12-28); both the desktop app and Web can install it, and the interface notes below follow this release. `0.8.0` adds a monthly budget, session search and in-place details, monthly trends, shares by project and channel, subscription quota alerts, keyboard shortcuts and a year-end Year in Review entry. The panel shows the last result first and then updates it, and the host no longer re-reads unchanged logs after a restart. `0.8.1` builds the Year in Review with agent-report-2026, so the counting, the redaction and the layout are no longer improvised by the model. `0.8.2` adds support for DSH `0.4.x`: `engines.dsh` now ends at `<0.5.0-0`. `0.8.3` fixes usage and balances that stayed at older figures, inflated cost shares and several faults of the panel. `0.8.3` passed a real Web run on DSH `0.4.0-rc.1`, the npm `latest`, and on the earlier `0.3.0-rc.5` (2026-12-28); older DSH releases passed the module contracts only this time, and `0.3.0-alpha.1` rests on its earlier contract run. The plugin requires Node.js 22.15 or newer. See the [0.8.3](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.3.md), [0.8.2](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.2.md), [0.8.1](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.1.md) and [0.8.0 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.0.md).

Pinned versions, local tarballs, registration checks, upgrades and pnpm troubleshooting are in the [installation section of the guide](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.en.md#1-installation).

## 🖼️ Interface

The panel has four tabs. The header always shows the data-source status, refresh, export, pricing settings and close. The plugin version and the project repository link sit at the foot of the Models list in pricing settings and open GitHub in a new window.

Keyboard: `1`–`4` switch tabs, `[` and `]` step through dates, `T` jumps to the latest day and `R` refreshes; `Tab` cycles inside the panel; `Esc` closes the filter, menu and pricing drawer one layer at a time and finally the panel; `Enter` sorts from a header button and expands or collapses a row.

### Overview

Usage and estimated cost by project, for one day, one month or all history; the month view compares cost with last month, and the current month with the same days of last month. The Token card estimates what the cache saved after the hit rate (what the cache-hit input would have cost more at the uncached price). Sort by any column, expand a project for its cache saving, turns/steps, tool time, first token, tok/s and session details, and open a session in place to see each model's usage. Search sessions, projects and models above the table, or hide projects in the top-right; hidden projects are excluded from metrics and trends. In the month view you can set a monthly budget; the cost card shows the progress and never blocks a call. Projects page 50 at a time and sessions 100 at a time; paging never changes the top summary.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/overview.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/overview.png" alt="Overview with summary metrics and the project table (real data, sensitive values masked)" width="100%"></a>
</p>

### Timeline

The day view arranges projects as lanes above half-hour cost or token bars; click a segment or bar for that half hour, or expand a lane to open its sessions. On weekdays with DeepSeek usage the peak-rate hours are shaded, and the summary gives what was billed at the peak rate, its share of the day and roughly what moving it to other hours would save. The month and all views are calendar matrices (one month per page, or 30 days per page for all history); click a cell to open that day.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/timeline.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/timeline.png?v=2" alt="Timeline day view (real data, sensitive values masked)" width="100%"></a>
</p>
<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/timeline-all.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/timeline-all.png?v=3" alt="Timeline all view as a calendar matrix (real data, sensitive values masked)" width="100%"></a>
</p>

### Usage trends

Ranges are the last 7, 30 or 90 days, or Monthly, and the metric switches between cost and tokens. The summary strip gives the range total, daily average and top model; daily bars follow, then a fixed 26-week activity heatmap, a share table by model, project or channel, and the five most expensive sessions of the range, whose titles open the conversation. Clicking a bar or heat cell opens that day in the overview.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/trends.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/trends.png" alt="Usage trends, activity heatmap and model shares (real data, sensitive values masked)" width="100%"></a>
</p>

### Account balance

Every connected account appears in one list, ordered by urgency: exhausted or nearly exhausted quotas, invalid credentials and stale snapshots come first. With multiple accounts, the strip totals available balance per currency and shows the tightest quota and how many accounts need attention. Balance accounts show roughly how many days they last at the last 7 days' average spend, or the last 30 when 7 are not enough. Each balance account can have an alert line, saved on the host and shared by desktop and Web. After the panel closes, the sidebar “Usage” entry keeps the last balance read: a dot appears when an account is used up, below its alert line, under about 3 days left, or a subscription quota has less than 20% left; hovering shows each balance, when it was read, today's estimated cost and whether DeepSeek is in its peak or off-peak period. The entry itself never queries, polls or pops anything up.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/balance.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/balance.png" alt="Multi-account balance list, summary strip and not-connected group (demo data)" width="100%"></a>
</p>

### Year in Review

From December 15 to January 25 the header shows a Year in Review entry. It opens a new conversation with the prompt filled in for you to check and send. The prompt runs [agent-report-2026](https://github.com/rongyishuaige7/agent-report-2026): it lists your projects, asks what to redact, then builds an offline HTML report on your computer. The plugin adds the estimated DSH spend, cache savings and development time. A draft in the composer is kept; the prompt then goes to the clipboard only.

### Pricing settings

The gear icon opens the pricing settings drawer with three fixed sections: models, custom rules, and updates & versions. Search models and inspect current and historical rules; fill in a custom rule, preview its impact, then save; manage automatic updates, pinned versions and catalog snapshots.

<p align="center">
  <a href="https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/images/prices-drawer.png"><img src="https://raw.githubusercontent.com/rongyishuaige7/dsh-stats/main/docs/images/prices-drawer.png" alt="Pricing settings drawer with models, custom rules and updates (real data, sensitive values masked)" width="100%"></a>
</p>

## 💰 Data and cost

- **Costs are estimates.** Rates are per million tokens and the UI and summaries use RMB only. USD list prices are converted with the fixed FX snapshot `1 USD = 6.7205 CNY` (`2026-08-26`, [Frankfurter](https://api.frankfurter.app/2026-08-26?from=USD&to=CNY)), and the converted amount counts as an estimate; live rates are never applied. JSON exports keep each usage row's original-currency amount and the rate used, so amounts stay auditable.
- **Three amounts.** `¥12.34` is priced, `¥12.34*` means some usage is unpriced, and “Awaiting price” means no safe rule applies. The ⓘ next to the cost explains it.
- **Subscriptions are not converted.** Subscription and token-plan usage never becomes API spend; unknown models, explicit relay/local routes without a custom rate, and conflicting rules are not guessed either. They stay out of the primary total; the reason is in session details, and exports keep `costStatus`, `ruleId` and `pricingSource` for tracing.
- **The title status** follows the current tab: on the statistics tabs it describes where the data came from (“Synced”, “Incomplete data”, “Snapshot expired”, “Local summaries · bundled prices”), and on the balance tab it describes the latest account query.
- **The banner above the content** uses different wording: “Snapshot expired” pairs with “Refresh failed; last snapshot”, and “Local summaries · bundled prices” pairs with “Fallback data; may be incomplete”. Data diagnostics appear only when an error is available, and retry appears only for expired or fallback states while the matching RPC still exists.
- **Data source and price certainty are different things.** The status describes where the data came from; amounts carry their own `exact` / `estimated` / `free` / `partial` / `unsupported` status.
- **Credentials stay on the host.** Account queries resolve credentials in the DSH host and call each provider's official endpoint; credentials never enter the client bundle, RPC logs or CSV/JSON exports.
- **Export scope.** Overview, Timeline and Trends support CSV/JSON and export the projects selected by the current date or range; Balance is a live snapshot and has no export.
- **Time zone.** Timeline slots, peak/off-peak windows and pricing rule times use Beijing time (UTC+8), independent of the host machine.

Full pricing statuses, provider matching, custom rules and catalog updates are in the [pricing section of the guide](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.en.md#3-pricing); catalog collection and signing are described in the [pricing design](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/pricing-updates.md).

## ❓ FAQ

<details>
<summary><strong>Why is the “Usage” entry missing after installing?</strong></summary>

Confirm the install command succeeded, then fully restart the host (quit the desktop app, or restart `dsh web`) and hard-refresh the browser if needed. DSH caches client modules and Typert descriptors. Also confirm you installed into the profile you are running: installing into `web` does not add the entry to `desktop`.
</details>

<details>
<summary><strong>Why does the cost look incomplete?</strong></summary>

The primary total only includes amounts that can be confirmed and converted to RMB. Subscription usage, unknown models, explicit relay/local routes and archived logless forks are not guessed and are therefore excluded; the reason is in session details, and exports keep `costStatus`, `ruleId` and `pricingSource` so each case can be traced.
</details>

<details>
<summary><strong>Why is an account missing from the balance tab?</strong></summary>

Account queries use each provider's official balance endpoint. Providers without a public endpoint appear in the “not connected” group with a reason, and token statistics are unaffected; an account with an endpoint but no credential shows the missing variable name. DeepSeek's account sign-in (`deepseek-account`) has no API key; its balance is read through the host's DeepSeek account service, and when an API key is also configured only the API-key row is listed. Credential variables and overrides are in the [accounts section of the guide](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.en.md#4-accounts-and-credentials).
</details>

<details>
<summary><strong>How do I update?</strong></summary>

Run the install command for that profile again with the target version, then restart the same way you installed. The price catalog updates independently: the host checks the signed catalog at startup and hourly, so a price change needs no reinstall.
</details>

## ⚠️ Known limitations

- The session projection cache can lag by a few seconds; the panel refreshes every 60 seconds, pauses while the window is hidden, and refreshes once on return if a full period has passed.
- Ordinary archived sessions are marked “archived”; archived, logless forks backed only by inherited cache are excluded from statistics.
- OpenRouter uses a dated model-catalog snapshot, so those amounts are `estimated`.
- Overlapping sessions in one project merge into wall-clock timeline intervals; project LLM/tool durations remain cumulative work metrics.

## 🛠️ Development and docs

```bash
npm ci
npm run build
npm test
```

`lib/` is generated output: edit `src/`, then rebuild. `npm run verify:lib` rebuilds and checks the bundle is committed; after `git config core.hooksPath .githooks`, the `pre-push` hook runs the same check before every push. Architecture, data contracts and performance trade-offs are in [DESIGN.md](https://github.com/rongyishuaige7/dsh-stats/blob/main/DESIGN.md); per-release module contracts, complete Web runs and browser-fixture results are in the [compatibility matrix](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/compatibility.md). `npm run smoke:browser` checks the desktop and mobile UI with isolated fixtures.

Documentation index:

- [Usage guide](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.en.md) (English) · [使用指南](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/usage-guide.md) (中文)
- [Pricing updates and maintenance](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/pricing-updates.md)
- [Compatibility matrix](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/compatibility.md)
- [0.8.3 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.3.md) · [0.8.2 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.2.md) · [0.8.1 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.1.md) · [0.8.0 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.8.0.md) · [0.7.1 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.7.1.md) · [0.7.0 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.7.0.md) · [0.6.0 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.6.0.md) · [0.5.4 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.5.4.md) · [0.5.3 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.5.3.md) · [0.5.2 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.5.2.md) · [0.5.1 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.5.1.md) · [0.5.0 release notes](https://github.com/rongyishuaige7/dsh-stats/blob/main/docs/release-0.5.0.md)

## 🙌 Contributing and license

Open an [issue](https://github.com/rongyishuaige7/dsh-stats/issues) or send a pull request. Licensed under the [MIT License](https://github.com/rongyishuaige7/dsh-stats/blob/main/LICENSE).

`╰(*°▽°*)╯`
