import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import WebSocket from "ws";

// A private URL file permits the current Harness launch-token exchange without
// placing the credential in process arguments or test reports.
const targetUrl = process.env.DSH_WEB_URL_FILE ? readFileSync(process.env.DSH_WEB_URL_FILE, "utf8").trim()
	: process.env.DSH_WEB_URL || process.env.DSH_RC2_URL || "http://127.0.0.1:58538/";
const chromePath = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const configuredTimeoutMs = Number(process.env.DSH_SMOKE_TIMEOUT_MS);
const timeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0 ? configuredTimeoutMs : 45_000;

function redact(value) {
	return String(value ?? "")
		.replace(/(Bearer\s+)[^\s"']+/gi, "$1[redacted]")
		.replace(/([?&](?:key|token|api_key|apikey|authorization)=)[^&\s]+/gi, "$1[redacted]")
		.slice(0, 500);
}

function pageUrl(value) {
	try {
		const url = new URL(value);
		return `${url.origin}${url.pathname}`;
	} catch {
		return redact(value);
	}
}

async function freePort() {
	const server = createServer();
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const port = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

async function waitForJson(url, deadline) {
	let lastError;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url);
			if (response.ok) return await response.json();
			lastError = new Error(`HTTP ${response.status}`);
		} catch (error) {
			lastError = error;
		}
		await delay(100);
	}
	throw lastError || new Error(`timed out waiting for ${url}`);
}

async function waitForPage(page, expression, deadline, description) {
	let lastValue;
	while (Date.now() < deadline) {
		try {
			lastValue = await page.evaluate(expression);
			if (lastValue) return lastValue;
		} catch (error) {
			lastValue = error?.message || String(error);
		}
		await delay(150);
	}
	throw new Error(`${description || "page condition"} timed out${lastValue ? ` (${redact(lastValue)})` : ""}`);
}

class CdpPage {
	constructor(url, result) {
		this.url = url;
		this.result = result;
		this.socket = null;
		this.nextId = 0;
		this.pending = new Map();
		this.requestUrls = new Map();
	}

	async connect() {
		this.socket = new WebSocket(this.url);
		this.socket.on("message", (raw) => {
			const message = JSON.parse(raw.toString());
			if (message.id && this.pending.has(message.id)) {
				const pending = this.pending.get(message.id);
				this.pending.delete(message.id);
				pending(message);
			}
			if (message.method === "Runtime.consoleAPICalled") {
				const text = (message.params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" ");
				if (message.params.type === "error") this.result.consoleErrors.push(redact(text));
			}
			if (message.method === "Runtime.exceptionThrown") {
				this.result.runtimeExceptions.push(redact(message.params.exceptionDetails?.text || message.params.exceptionDetails?.exception?.description));
			}
			if (message.method === "Log.entryAdded" && message.params.entry?.level === "error") {
				this.result.consoleErrors.push(redact(message.params.entry.text));
			}
			if (message.method === "Network.loadingFailed") {
				this.result.failedRequests.push({ url: pageUrl(this.requestUrls.get(message.params.requestId) || message.params.requestId), error: redact(message.params.errorText) });
				this.requestUrls.delete(message.params.requestId);
			}
			if (message.method === "Network.requestWillBeSent") {
				this.requestUrls.set(message.params.requestId, message.params.request?.url || "");
			}
		});
		await new Promise((resolve, reject) => {
			this.socket.once("open", resolve);
			this.socket.once("error", reject);
		});
		await this.command("Page.enable");
		await this.command("Runtime.enable");
		await this.command("Log.enable");
		await this.command("Network.enable");
	}

	command(method, params = {}) {
		return new Promise((resolve, reject) => {
			const id = ++this.nextId;
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`${method} timed out`));
			}, 8_000);
			this.pending.set(id, (message) => {
				clearTimeout(timer);
				if (message.error) reject(new Error(message.error.message || method));
				else resolve(message.result || {});
			});
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	async evaluate(expression) {
		const result = await this.command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "runtime evaluation failed");
		return result.result?.value;
	}

	async clickButton({ text, aria }) {
		const encodedText = JSON.stringify(text || "");
		const encodedAria = JSON.stringify(aria || "");
		return this.evaluate(`(() => {
			const wantedText = ${encodedText};
			const wantedAria = ${encodedAria};
			const button = [...document.querySelectorAll("button")].find((node) =>
				(wantedAria && node.getAttribute("aria-label") === wantedAria) ||
				(wantedText && node.innerText.trim() === wantedText));
			if (!button) return false;
			button.click();
			return true;
		})()`);
	}

	async clickText(texts, selector = "button") {
		const wanted = JSON.stringify(Array.isArray(texts) ? texts : [texts]);
		return this.evaluate(`(() => {
			const wanted = ${wanted};
			const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((candidate) => wanted.includes(candidate.innerText.trim()));
			if (!node) return false;
			node.click();
			return true;
		})()`);
	}

	// Harness shows its preview notice and then a sign-in or API-key dialog, each
	// mounted asynchronously and in the browser's language. Clicks from scripts pass
	// through them, so a covered panel would otherwise only show in screenshots.
	async uncoverPanel(deadline, description) {
		await waitForPage(this, `(() => {
			const panel = document.querySelector(".dss-panel");
			if (!panel) return false;
			const labels = ["继续", "Continue", "稍后配置", "Configure later", "Set up later"];
			const button = [...document.querySelectorAll("button")].find((node) => {
				if (panel.contains(node)) return false;
				if (labels.includes(node.innerText.trim())) return true;
				const dialog = node.closest("[role=dialog], dialog");
				return dialog && !dialog.contains(panel) && ["Close", "关闭"].includes(node.getAttribute("aria-label"));
			});
			if (button) {
				button.click();
				window.__dssUncovered = 0;
				window.__dssDismissed = true;
				window.__dssCover = "dialog button " + (node => node.innerText.trim() || node.getAttribute("aria-label"))(button);
				return false;
			}
			const box = panel.getBoundingClientRect();
			const left = Math.max(0, box.left), right = Math.min(innerWidth, box.right);
			const top = Math.max(0, box.top), bottom = Math.min(innerHeight, box.bottom);
			const cover = [0.05, 0.5, 0.95].flatMap((x) => [0.05, 0.5, 0.95].map((y) =>
				document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y))).find((node) => !panel.contains(node));
			const clear = cover === undefined;
			if (!clear) window.__dssCover = cover ? cover.outerHTML.slice(0, 200) : "outside the viewport";
			// Eight clear polls in a row (over a second) outlast the mount and resize transitions.
			window.__dssUncovered = clear ? (window.__dssUncovered || 0) + 1 : 0;
			return window.__dssUncovered >= 8;
		})()`, Math.min(deadline, Date.now() + 15_000), description).catch(async (error) => {
			const cover = await this.evaluate("window.__dssCover || ''").catch(() => "");
			throw new Error(error.message + (cover ? "; last covered by " + cover : ""));
		});
		if (await this.evaluate("Boolean(window.__dssDismissed)")) this.result.onboardingDismissed = true;
		await this.evaluate("window.__dssUncovered = 0");
	}

	close() {
		if (this.socket && this.socket.readyState === WebSocket.OPEN) this.socket.close();
	}
}

const startedAt = new Date().toISOString();
const result = {
	targetUrl: pageUrl(targetUrl),
	startedAt,
	status: "blocked",
	panel: false,
	dataVisible: false,
	onboardingDismissed: false,
	workspaceSelection: "not-attempted",
	consoleErrors: [],
	runtimeExceptions: [],
	failedRequests: [],
	artifacts: {}
};

let chrome;
let userDataDir;
let page;
async function capture(name) {
	const directory = process.env.DSH_SMOKE_ARTIFACT_DIR;
	if (!directory) return;
	mkdirSync(directory, { recursive: true });
	const screenshot = await page.command("Page.captureScreenshot", { format: "png" });
	const path = join(directory, "web-" + name + ".png");
	writeFileSync(path, Buffer.from(screenshot.data, "base64"));
	result.artifacts[name] = path;
}
try {
	const deadline = Date.now() + timeoutMs;
	const port = await freePort();
	userDataDir = mkdtempSync(join(tmpdir(), "dsh-stats-rc2-smoke-"));
	chrome = spawn(chromePath, [
		"--headless=new", "--disable-gpu", "--disable-dev-shm-usage",
		`--user-data-dir=${userDataDir}`, `--remote-debugging-port=${port}`,
		"--window-size=1440,1000", "about:blank"
	], { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
	chrome.stderr.on("data", () => {});
	const version = await waitForJson(`http://127.0.0.1:${port}/json/version`, deadline);
	const tabs = await waitForJson(`http://127.0.0.1:${port}/json`, deadline);
	const tab = tabs.find((item) => item.type === "page");
	if (!tab?.webSocketDebuggerUrl) throw new Error("Chrome did not expose a page target");
	page = new CdpPage(tab.webSocketDebuggerUrl, result);
	await page.connect();
	await page.command("Page.navigate", { url: targetUrl });
	await waitForPage(page, "(document.body?.innerText || '').trim() && !(document.body?.innerText || '').includes('Loading plugins') && !(document.body?.innerText || '').includes('加载插件')", deadline, "DSH shell");
	result.initialText = (await page.evaluate("document.body?.innerText || \"\""))?.slice(0, 1_000) || "";
	result.pluginLoaded = Boolean(await page.evaluate("document.documentElement.outerHTML.includes('@rongyi7/dsh-stats')"));

	if (await page.clickButton({ text: "继续" })) {
		result.onboardingDismissed = true;
		await delay(500);
	}
	// API-key onboarding can cover the app but still permits the stats action.
	const skippedApiKey = await page.clickButton({ text: "稍后配置" });
	if (skippedApiKey) result.onboardingDismissed = true;
	if (await page.clickButton({ aria: "选择工作区" })) {
		result.workspaceSelection = "clicked";
		await delay(300);
		const options = await page.evaluate("[...document.querySelectorAll('[role=option], [role=dialog] button')].map((node) => node.innerText.trim()).filter(Boolean)");
		result.workspaceOptions = options?.slice(0, 20) || [];
		if (result.workspaceOptions.length === 0) result.workspaceSelection = "no-options";
		await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
		await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
	}
	const statsClicked = (await page.clickButton({ aria: "用量" }))
		|| (await page.clickButton({ text: "用量" }))
		|| (await page.clickButton({ aria: "Usage" }))
		|| (await page.clickButton({ text: "Usage" }))
		// Keep older installed bundles runnable during the branding transition.
		|| (await page.clickButton({ aria: "统计" }))
		|| (await page.clickButton({ text: "统计" }))
		|| (await page.clickButton({ aria: "Stats" }))
		|| (await page.clickButton({ text: "Stats" }));
	if (!statsClicked) throw new Error("用量/Usage entry button not found");
	await waitForPage(page, "Boolean(document.querySelector('.dss-panel'))", deadline, "stats panel");
	result.panel = true;
	result.dataVisible = Boolean(await page.evaluate("(() => { const text = document.querySelector('.dss-panel')?.innerText || ''; return text.includes('DSH 用量') || text.includes('DSH Usage') || text.includes('项目统计') || text.includes('Project Stats'); })()"));
	const expectHost = process.env.DSH_SMOKE_EXPECT_HOST;
	if (expectHost === "1" || expectHost === "settled") {
		// "1" requires exact host data; "settled" also accepts incomplete host data
		// (real profiles can hold archived forks or sessions without logs).
		const ready = expectHost === "1" ? ".dss-data-status.exact" : ".dss-data-status.exact, .dss-data-status.partial";
		try {
			await waitForPage(page, `Boolean(document.querySelector(${JSON.stringify(ready)}))`, deadline, expectHost === "1" ? "exact host statistics" : "settled host statistics");
			result.hostStats = true;
		} finally {
			// Record the observed state either way so a timeout is diagnosable.
			result.dataStatus = await page.evaluate("document.querySelector('.dss-data-status')?.className || null").catch(() => null);
			result.dataDiagnostics = String(await page.evaluate("document.querySelector('.dss-data-diagnostics div')?.textContent || ''").catch(() => ""))
				.replace(/(Bearer\s+)[^\s"']+/gi, "$1[redacted]").slice(0, 8_000);
		}
	}
	if (process.env.DSH_SMOKE_EXPECT_PROJECT) {
		await waitForPage(page, `document.querySelector('.dss-panel')?.innerText.includes(${JSON.stringify(process.env.DSH_SMOKE_EXPECT_PROJECT)})`, deadline, "populated project statistics");
		result.projectData = true;
	}
	await page.uncoverPanel(deadline, "stats panel above every dialog");
	result.panelText = (await page.evaluate("document.querySelector('.dss-panel')?.innerText || ''"))?.slice(0, 1_500) || "";
	result.summaryCards = await page.evaluate("[...document.querySelectorAll('.dss-kpi')].map(node => ({ label: node.querySelector('.dss-kpi-k')?.textContent, value: node.querySelector('.dss-kpi-v')?.textContent }))");
	await capture("overview");
	for (const texts of [["开发时间线", "Timeline"], ["用量趋势", "Trends"], ["项目总览", "Overview"]]) {
		if (!await page.clickText(texts, ".dss-panel button")) throw new Error("stats tab not found: " + texts[1]);
		await delay(150);
		await capture(texts[1].toLowerCase().replaceAll(" ", "-"));
	}
	result.statsTabs = true;
	if (process.env.DSH_SMOKE_EXPECT_PRICING === "1") {
		if (!await page.evaluate("(() => { const button = document.querySelector('[data-action=pricing]'); if (!button) return false; button.click(); return true; })()")) throw new Error("price settings button not found");
		// 0.5.0 replaced the long pricing page with a three-section drawer; the
		// models section opens first. Since 39bbf36 its sync line shows the publish
		// time and keeps the catalog number in the hover title; the updates section
		// shows the number as text.
		await waitForPage(page, "Boolean(document.querySelector('.dss-pricing .dss-price-nav') && document.querySelector('.dss-pricing .dss-price-sync'))", deadline, "price settings RPC");
		result.priceSettings = true;
		result.priceVersionTitle = await page.evaluate("(() => { const node = document.querySelector('.dss-pricing .dss-price-sync-line strong'); return ((node?.title || '') + ' ' + (node?.textContent || '')).match(/20[0-9]{8,}/)?.[0] || null; })()");
		await capture("pricing");
		if (!await page.evaluate("(() => { const button = document.querySelector('.dss-pricing [data-action=price-section-updates]'); if (!button) return false; button.click(); return true; })()")) throw new Error("price updates section not found");
		await waitForPage(page, "Boolean(document.querySelector('.dss-pricing .dss-price-updates-current strong'))", deadline, "price updates section");
		result.priceVersion = await page.evaluate("(document.querySelector('.dss-pricing .dss-price-updates-current strong')?.textContent || '').trim()");
		result.priceVersionVisible = /^20[0-9]{8,}$/.test(result.priceVersion) && (!result.priceVersionTitle || result.priceVersionTitle === result.priceVersion);
		if (!result.priceVersionVisible) throw new Error(`price catalog version is missing (updates ${JSON.stringify(result.priceVersion)}, sync line ${JSON.stringify(result.priceVersionTitle)})`);
		await capture("pricing-updates");
		await page.evaluate("(() => { const button = document.querySelector('[data-action=drawer-close]'); if (!button) return false; button.click(); return true; })()");
	}

	const accountClicked = (await page.clickText(["账户余额", "Balance"], ".dss-panel button"));
	if (!accountClicked) throw new Error("账户余额/Balance tab not found");
	await waitForPage(page, "Boolean(document.querySelector('.dss-bal-row, .dss-bal-failed, .dss-bal .dss-empty'))", deadline, "account balance view");
	result.accountTab = true;
	result.accountText = (await page.evaluate("document.querySelector('.dss-panel')?.innerText || ''"))?.slice(0, 2_000) || "";
	result.providers = await page.evaluate("[...document.querySelectorAll('.dss-bal-row .dss-bal-name, .dss-bal-idle-row b')].map((node) => node.textContent.trim()).filter(Boolean)");
	if (process.env.DSH_SMOKE_EXPECT_DEEPSEEK_ACCOUNT === "1") {
		// A profile signed in to DeepSeek without a DeepSeek API key: the sign-in
		// row must read the real wallet through the host account service.
		const signInRow = `document.querySelector('.dss-bal-row[data-account-id="deepseek-account"]')`;
		await waitForPage(page, `/[¥$][0-9]/.test(${signInRow}?.querySelector('.dss-bal-amt')?.textContent || '')`, deadline, "DeepSeek sign-in balance");
		const signIn = await page.evaluate(`(() => { const row = ${signInRow}; return { tone: row.dataset.tone || '', chip: (row.querySelector('.dss-bal-chip')?.textContent || '').trim() }; })()`);
		result.deepseekAccount = signIn;
		// Only balance chips may show; stale, credential and service chips mean the read failed.
		if (signIn.chip && !["余额偏低", "Balance low", "余额已用完", "Balance used up"].includes(signIn.chip)) {
			throw new Error("DeepSeek sign-in row did not read a fresh balance: " + signIn.chip);
		}
	}
	result.yiApiPresent = result.providers.some((name) => name.toLowerCase() === "yi-api");
	if (result.yiApiPresent) {
		const yiRow = await page.evaluate(`(() => {
			let row = document.querySelector('.dss-bal-row[data-account-id="yi-api"]');
			if (!row) row = [...document.querySelectorAll('.dss-bal-row')].find((node) => (node.querySelector('.dss-bal-name')?.textContent || '').trim().toLowerCase() === 'yi-api');
			if (!row) return null;
			return { name: (row.querySelector('.dss-bal-name')?.textContent || '').trim(), tone: row.dataset.tone || '', amount: (row.querySelector('.dss-bal-amt')?.textContent || '').trim(), text: row.innerText };
		})()`);
		if (!yiRow) throw new Error("yi-api account row not found");
		result.yiApiText = yiRow.text.slice(0, 2_000);
		result.yiApiVisible = yiRow.name.toLowerCase() === 'yi-api';
		result.yiApiNotUnknown = !yiRow.text.toLowerCase().includes("unknown");
		result.yiApiHealthy = yiRow.tone === 'ok';
		result.yiApiUsdBalance = yiRow.amount.startsWith('$') && /[0-9]/.test(yiRow.amount);
		if (!result.yiApiVisible || !result.yiApiNotUnknown || !result.yiApiHealthy || !result.yiApiUsdBalance) {
			throw new Error("yi-api account row did not show a healthy non-unknown USD balance");
		}
	} else {
		result.note = "runtime 中未配置 yi-api，已完成账户页渲染检查";
	}
	const screenshotDir = process.env.DSH_SMOKE_ARTIFACT_DIR;
	if (screenshotDir) {
		const desktop = await page.command("Page.captureScreenshot", { format: "png" });
		result.artifacts.desktop = join(screenshotDir, "rc2-desktop.png");
		mkdirSync(screenshotDir, { recursive: true });
		writeFileSync(result.artifacts.desktop, Buffer.from(desktop.data, "base64"));
		await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
		await page.uncoverPanel(deadline, "stats panel above every dialog at 390px");
		const mobile = await page.command("Page.captureScreenshot", { format: "png" });
		result.artifacts.mobile = join(screenshotDir, "rc2-mobile.png");
		writeFileSync(result.artifacts.mobile, Buffer.from(mobile.data, "base64"));
	}
	if (result.consoleErrors.length || result.runtimeExceptions.length || result.failedRequests.length) {
		throw new Error("browser reported console, runtime or network failures");
	}
	result.status = result.panel && result.dataVisible && result.accountTab ? "passed" : "blocked";
	if (!result.panel) result.blockedReason = "统计入口未能渲染 .dss-panel";
	else if (!result.dataVisible) result.blockedReason = "统计面板未显示预期标题";
	else if (!result.accountTab) result.blockedReason = "账户余额页未能渲染";
	else if (result.workspaceSelection === "no-options" && !result.projectData) result.note = "workspace picker options were not detected; inspect panelText for the statistics data state";
	result.chromeVersion = version.Browser || null;
} catch (error) {
	result.status = "blocked";
	result.blockedReason = redact(error?.message || error);
	if (page?.socket?.readyState === WebSocket.OPEN) await capture("blocked").catch(() => {});
} finally {
	if (page?.socket?.readyState === WebSocket.OPEN) await page.command("Browser.close").catch(() => {});
	page?.close();
	const stopChrome = signal => {
		if (!chrome?.pid) return;
		try { process.platform === "win32" ? chrome.kill(signal) : process.kill(-chrome.pid, signal); }
		// macOS returns EPERM for a group that only holds exited (zombie) members.
		catch (error) { if (error.code !== "ESRCH" && error.code !== "EPERM") throw error; }
	};
	if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
		const stopped = once(chrome, "exit");
		stopChrome("SIGTERM");
		await Promise.race([stopped, delay(1_000)]);
		if (chrome.exitCode === null && chrome.signalCode === null) { stopChrome("SIGKILL"); await stopped; }
	}
	stopChrome("SIGKILL");
	if (userDataDir) {
		try { rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
		catch (error) { result.cleanupWarning = redact(error?.message || error); }
	}
}

result.finishedAt = new Date().toISOString();
console.log(JSON.stringify(result, null, 2));
if (result.status !== "passed") process.exitCode = 1;
