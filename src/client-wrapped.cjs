// Seasonal annual report ("Wrapped") windowing, the DSH-only figures the report
// tool cannot work out itself, prompt assembly, and DSH chat composer hand-off
// with clipboard + toast fallback.
const { cnyAmount } = require("./client-overview-model.cjs");
const { projectDurations } = require("./client-timeline-model.cjs");

const BJ_OFFSET_MS = 8 * 3600 * 1000;
const SLOT_MS = 1800000;

function bjParts(ms) {
	var d = new Date(ms + BJ_OFFSET_MS);
	return {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate()
	};
}

function bjDayKey(ms) {
	if (!Number.isFinite(ms)) return null;
	return new Date(ms + BJ_OFFSET_MS).toISOString().slice(0, 10);
}

// Visible in the header during the seasonal window: Dec 15 – Jan 25 (Beijing time).
// Outside the window, the top-bar bubble retires automatically while the stowed
// Export menu entry stays available for revisiting the report year.
function wrappedWindowState(nowMs) {
	var ts = Number.isFinite(nowMs) ? nowMs : Date.now();
	var p = bjParts(ts);
	if (p.month === 12 && p.day >= 15) return { inWindow: true, year: p.year };
	if (p.month === 1 && p.day <= 25) return { inWindow: true, year: p.year - 1 };
	return { inWindow: false, year: p.month <= 6 ? p.year - 1 : p.year };
}

// The numbers follow the panel's own definitions: development time comes from
// the timeline `days`, where parallel sessions of a project are merged, and
// projects hidden in the panel are left out. The report tool counts sessions,
// tokens and days by itself, so they are not repeated here.
function summarizeWrappedYear(projects, year, options) {
	var prefix = String(year) + "-";
	var hidden = options?.hidden && typeof options.hidden === "object" ? options.hidden : {};
	var hiddenCount = 0;
	var hasData = false;
	var costCny = 0;
	var cacheSavedCny = 0;
	var inYear = function(ms) {
		var day = bjDayKey(ms);
		return Boolean(day) && day.startsWith(prefix);
	};
	var slotInYear = function(row) {
		return Boolean(row) && Number.isFinite(row.slot) && inYear(row.slot * SLOT_MS);
	};

	var list = Array.isArray(projects) ? projects : [];
	for (var i = 0; i < list.length; i++) {
		var project = list[i];
		if (project && hidden[project.id]) { hiddenCount++; continue; }
		var sessions = Array.isArray(project?.sessions) ? project.sessions : [];
		for (var j = 0; j < sessions.length; j++) {
			var s = sessions[j];
			if (!s) continue;
			var slotUsage = Array.isArray(s.slotUsage) ? s.slotUsage : [];
			var slots = Array.isArray(s.slots) ? s.slots : [];
			if (!slotUsage.length && !slots.length) {
				if (!inYear(s.updatedAt || s.createdAt)) continue;
				hasData = true;
				var cny = cnyAmount(s.cost);
				if (Number.isFinite(cny)) costCny += cny;
				continue;
			}
			if (slots.some(function(row) { return slotInYear(row) && row.ms > 0; })) hasData = true;
			for (var k = 0; k < slotUsage.length; k++) {
				var cost = slotUsage[k]?.cost;
				if (!slotInYear(slotUsage[k])) continue;
				hasData = true;
				if (cost && cost.currency === "CNY" && Number.isFinite(cost.amount)) costCny += cost.amount;
				else if (cost && Number.isFinite(cost.cnyAmount)) costCny += cost.cnyAmount;
				var saving = cost?.pricing?.cacheSavingAmount;
				if (Number.isFinite(saving) && saving > 0 && cost.currency === "CNY") cacheSavedCny += saving;
			}
		}
	}

	var devMs = 0;
	projectDurations((Array.isArray(options?.days) ? options.days : []).filter(function(day) {
		return String(day?.date).startsWith(prefix);
	}), hidden).forEach(function(ms) { devMs += ms; });

	return {
		year,
		hasData,
		costCny: Math.round(costCny * 100) / 100,
		cacheSavedCny: Math.round(cacheSavedCny * 100) / 100,
		devHours: Math.round((devMs / 3600000) * 10) / 10,
		hiddenCount
	};
}

function wholeYuan(amount) {
	var yuan = Math.round(Number(amount) || 0);
	return yuan > 0 ? "¥" + yuan.toLocaleString("en-US") : null;
}

// The three steps are the standard prompt of agent-report-2026 (prompt/PROMPT.zh-CN.md
// and PROMPT.en.md in that repository): the tool counts, redacts and renders, the
// model only writes a few short texts. Keep both copies in step. What follows the
// steps is what only this plugin knows.
function buildWrappedPrompt(summary, isEn) {
	var y = summary?.year || wrappedWindowState().year;
	var cost = wholeYuan(summary?.costCny);
	var saved = wholeYuan(summary?.cacheSavedCny);
	var hours = summary?.devHours > 0 ? summary.devHours : null;
	var hiddenCount = summary?.hiddenCount || 0;
	var period = "--year " + y + " --tz Asia/Shanghai";

	if (isEn) {
		var figuresEn = [
			cost ? "estimated spend about " + cost : null,
			saved ? "cache savings about " + saved : null,
			hours ? "development time " + hours + " hours" : null
		].filter(Boolean).join(", ");
		return [
			"Generate my " + y + " local Coding Agent Year in Review in 3 fast steps (read-only local scan only; never read .env, auth.json, credentials, tokens, or cookies; never upload data; never write ad-hoc parsers or read the tool's source):",
			"1. Metadata scan & privacy check: run `npx -y @rongyi7/agent-report-2026@latest scan " + period + "` (add `--registry=https://registry.npmmirror.com` if npm times out; if npx fails with EPERM the sandbox blocks the npm cache, so retry with `npm_config_cache=\"$PWD/agent-report-2026-output/.npm-cache\"` in front of all three commands). Do not read inventory.json—present a concise table of detected clients, dateRange, and topProjects (p1..p12) from stdout, then pause for one reply: `public` / `auto-safe`, or specific exclude/alias/mask IDs, redact keywords, poster style (`panorama`/`card`), and whether to hide cost. If the retry is still blocked by the sandbox, or totalSessions is 0, stop and report why without fabricating data; surface any warnings verbatim.",
			"2. Hard-redacted collect (set a 300s timeout): map my reply to flags and run `npx --offline @rongyi7/agent-report-2026 collect " + period + " [--auto-safe] [--exclude ...] [--alias ...] [--mask ...] [--redact ...] [--hide-cost] [--poster panorama|card]` (use defaults for omitted items, no second round). Do not read full facts.json—use only `brief` from stdout.",
			"3. Render offline HTML: compose insights JSON from `brief` (`personaTitle`, `verdict`, `promptStyleHeadline`, `promptStyleNote`, `moments` [2-3 items with `date` (the day it happened; use `" + y + "` for whole-year totals), `title`, `desc`; highlight `heaviestTokenDay` separately from `busiestDay`, never reintroduce excluded/masked names], `nextYearTip`; stay within `brief.insightLimits`, counted in Chinese characters, so English may use twice as many letters; `verdict` and `promptStyleNote` are for observations and habits, not for the sessions, tokens and days the cards already show) and pipe into `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` (on Windows PowerShell/CMD, write `~/agent-report-2026-output/insights.json` and pass `--insights`). Open the file using the returned `openCommand` if supported, report the HTML path, and remind me that in-page seal tapes only mask the screen and exported PNGs.",
			figuresEn ? "Extra figures from DSH Usage (" + y + ", Beijing time, DSH only, hidden projects not counted): " + figuresEn + ". You may use one or two of them in `verdict`, marked as DSH figures. They are not totals for all clients and must not change any number from `brief`. Leave amounts out if I choose to hide cost." : null,
			hiddenCount ? "DSH Usage also hides " + hiddenCount + " project(s). In step 1, remind me to check whether they should be excluded. Excluded projects still count in the totals; add `--drop-excluded-totals` in step 2 if I do not want that." : null
		].filter(Boolean).join("\n");
	}

	var figuresZh = [
		cost ? "估算费用约" + cost : null,
		saved ? "缓存省下约" + saved : null,
		hours ? "开发时长" + hours + "小时" : null
	].filter(Boolean).join("，");
	return [
		"请帮我生成 " + y + " 年本地 Coding Agent 年度报告，严格按以下 3 步执行（全程本地只读、严禁读取 .env / auth.json / 密钥 / Cookie、严禁上传数据、不要自己手写解析脚本或翻看工具源码）：",
		"1. 盘点并问清隐私：执行 `npx -y @rongyi7/agent-report-2026@latest scan " + period + "`（国内超时加 `--registry=https://registry.npmmirror.com`；npx 报 EPERM 说明沙箱不许写 npm 缓存，给三步命令都在最前面加 `npm_config_cache=\"$PWD/agent-report-2026-output/.npm-cache\"` 重试）。不要读盘打开 inventory.json，直接把 stdout 返回的客户端、时间范围和 topProjects（p1~p12）整理成简表给我，然后暂停等我一次回复：回「全公开」或「自动脱敏」，或指定排除/代号/打码编号、敏感词、海报样式（panorama/card）及是否隐藏费用。若重试后仍被沙箱拦截，或 totalSessions 为 0，立即停止并说明原因，严禁编造数据；若返回 warnings 请原样告知。",
		"2. 一行脱敏采集（超时设为 300 秒）：把我的回复直接转成参数运行 `npx --offline @rongyi7/agent-report-2026 collect " + period + " [--auto-safe] [--exclude ...] [--alias ...] [--mask ...] [--redact ...] [--hide-cost] [--poster panorama|card]`（未提及项按默认，不要追问第二轮）。不要读完整 facts.json，只用 stdout 返回的精简 brief。",
		"3. 渲染离线报告：仅根据 brief 撰写平实中文洞察 JSON（personaTitle ≤14字、verdict ≤80字、promptStyleHeadline ≤14字、promptStyleNote ≤40字、moments[2~3条，每条 date（事件当天；全年累计写「" + y + " 年度」，不要挂在某一天）、title ≤18字、desc ≤55字，区分单日算力巅峰 heaviestTokenDay 与单日高频 busiestDay，严禁还原已排除/打码名]、nextYearTip ≤50字；写长了卡片会截断；verdict 和 promptStyleNote 写观察和习惯，不复述卡片上已有的会话数、token、天数），通过 `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` 管道生成单文件离线网页（Windows PowerShell/CMD 请先写入 ~/agent-report-2026-output/insights.json 再传 `--insights`）。完成后若环境允许直接执行返回的 openCommand 帮我打开，并附上 HTML 路径（提醒我网页封条仅遮画面和导出图，外发 HTML 原文件需在采集时硬脱敏）。",
		figuresZh ? "补充数据（来自 DSH 用量，" + y + " 年，北京时间，只含 DSH，不含面板里隐藏的项目）：" + figuresZh + "。可以挑一两个写进 verdict，并注明是 DSH 的；它们不是全部客户端的合计，也不能改动 brief 里的数字。我选择隐藏费用时不写金额。" : null,
		hiddenCount ? "DSH 用量里还隐藏了 " + hiddenCount + " 个项目，第 1 步请提醒我看看要不要排除。排除的项目默认仍计入总量，我不想计入时，第 2 步加上 `--drop-excluded-totals`。" : null
	].filter(Boolean).join("\n");
}

function isVisibleElement(el, win) {
	if (!el || !el.isConnected) return false;
	if (typeof el.closest === "function" && el.closest(".dss-overlay")) return false;
	if (el.hidden || el.getAttribute?.("aria-hidden") === "true") return false;
	if (win && typeof win.getComputedStyle === "function") {
		var st = win.getComputedStyle(el);
		if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) return false;
	}
	if (typeof el.getBoundingClientRect === "function") {
		var rect = el.getBoundingClientRect();
		if (rect && rect.width === 0 && rect.height === 0) return false;
	}
	return true;
}

function findComposerElement(doc, win) {
	if (!doc || typeof doc.querySelectorAll !== "function") return null;
	var nodes = doc.querySelectorAll("textarea:not([disabled]):not([readonly]), [contenteditable='true']");
	var marked = [], legacy = [];
	for (var el of nodes) {
		if (!isVisibleElement(el, win) || el.getAttribute?.("aria-disabled") === "true") continue;
		// DSH's Lexical editor has a dedicated marker. Older clients used a
		// composer class or test id. Avoid guessing from size or page position.
		if (el.getAttribute?.("data-composer-input") != null) marked.push(el);
		else if (/composer/i.test([el.className, el.getAttribute?.("data-testid")].join(" ")) ||
			el.closest?.("[class*='composer'], [data-testid*='composer']")) legacy.push(el);
	}
	var candidates = marked.length ? marked : legacy;
	return candidates.length === 1 ? candidates[0] : null;
}

// Editors differ in how they report line breaks, and DSH's drops them from
// textContent, so composer texts are compared without any whitespace.
function squash(text) {
	return String(text || "").replace(/[\s\u200b\ufeff]/g, "");
}

function composerText(el) {
	return squash(typeof el.value === "string" ? el.value : el.textContent);
}

function holdsPrompt(el, prompt) {
	var start = squash(prompt);
	return start !== "" && composerText(el).startsWith(start);
}

// DSH's rich editor strips line breaks from inserted text but keeps them in a
// paste. An editor that took the paste cancels the event.
function pasteIntoEditor(el, text, win) {
	if (!win || typeof win.DataTransfer !== "function" || typeof win.ClipboardEvent !== "function") return false;
	try {
		var data = new win.DataTransfer();
		data.setData("text/plain", text);
		return el.dispatchEvent(new win.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })) === false;
	} catch {
		return false;
	}
}

function hasDraft(el) {
	return !!composerText(el) || !!el.querySelector?.("[data-lexical-decorator], [contenteditable='false'], img, video, audio");
}

function writeComposerElement(el, text, doc, win) {
	if (!el || hasDraft(el)) return false;
	var tag = (el.tagName || "").toUpperCase();
	try {
		if (tag === "TEXTAREA" || tag === "INPUT") {
			var proto = tag === "TEXTAREA"
				? (win && win.HTMLTextAreaElement ? win.HTMLTextAreaElement.prototype : (typeof HTMLTextAreaElement !== "undefined" ? HTMLTextAreaElement.prototype : null))
				: (win && win.HTMLInputElement ? win.HTMLInputElement.prototype : (typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : null));
			var setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
			var prev = el.value;
			if (setter) setter.call(el, text);
			else el.value = text;
			if (el._valueTracker && typeof el._valueTracker.setValue === "function") {
				el._valueTracker.setValue(prev === text ? "" : prev);
			}
			var Ev = (win && win.Event) || (typeof Event !== "undefined" ? Event : null);
			if (Ev) {
				el.dispatchEvent(new Ev("input", { bubbles: true }));
				el.dispatchEvent(new Ev("change", { bubbles: true }));
			}
			if (typeof el.focus === "function") el.focus();
			if (typeof el.setSelectionRange === "function") el.setSelectionRange(text.length, text.length);
			return el.value === text;
		}
		if (el.getAttribute?.("contenteditable") === "true" || el.isContentEditable) {
			if (typeof el.focus === "function") el.focus();
			if (hasDraft(el)) return false;
			var inserted = pasteIntoEditor(el, text, win);
			if (!inserted && hasDraft(el)) return holdsPrompt(el, text);
			if (!inserted && doc && typeof doc.getSelection === "function" && typeof doc.createRange === "function" && typeof doc.execCommand === "function") {
				try {
					var range = doc.createRange();
					range.selectNodeContents(el);
					var sel = doc.getSelection();
					if (sel) { sel.removeAllRanges(); sel.addRange(range); }
					inserted = doc.execCommand("insertText", false, text);
				} catch {}
			}
			if (!inserted) {
				el.textContent = text;
				var InputEv = (win && win.InputEvent) || (typeof InputEvent !== "undefined" ? InputEvent : (win && win.Event) || (typeof Event !== "undefined" ? Event : null));
				if (InputEv) el.dispatchEvent(new InputEv("input", { bubbles: true, inputType: "insertText", data: text }));
			}
			return holdsPrompt(el, text);
		}
	} catch {
		return false;
	}
	return false;
}

var toastTimer = null;
function showWrappedToast(message, doc) {
	var d = doc || (typeof document !== "undefined" ? document : null);
	if (!d || !d.body || !message) return;
	var el = d.getElementById("dss-wrapped-toast");
	if (!el) {
		el = d.createElement("div");
		el.id = "dss-wrapped-toast";
		el.className = "dss-wrapped-toast";
		el.setAttribute("role", "status");
		el.setAttribute("aria-live", "polite");
		d.body.appendChild(el);
	}
	el.textContent = message;
	el.classList.add("show");
	if (toastTimer) clearTimeout(toastTimer);
	toastTimer = setTimeout(function() {
		toastTimer = null;
		if (el && el.isConnected) {
			el.classList.remove("show");
			setTimeout(function() { if (el && el.isConnected && !el.classList.contains("show")) el.remove(); }, 280);
		}
	}, 3600);
}

function clearWrappedToast(doc) {
	if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
	var d = doc || (typeof document !== "undefined" ? document : null);
	var el = d ? d.getElementById("dss-wrapped-toast") : null;
	if (el && el.isConnected) el.remove();
}

function launchWrappedInChat(options) {
	var opts = options || {};
	var prompt = String(opts.prompt || "");
	var year = opts.year || wrappedWindowState().year;
	var workspaces = opts.workspaces || null;
	var onClose = opts.onClose;
	var copyText = opts.copyText;
	var t = opts.t || function(k) { return k; };
	var doc = opts.doc || (typeof document !== "undefined" ? document : null);
	var win = opts.win || (typeof window !== "undefined" ? window : null);
	var maxAttempts = Number.isInteger(opts.maxAttempts) ? opts.maxAttempts : 18;
	var retryDelayMs = Number.isFinite(opts.retryDelayMs) ? opts.retryDelayMs : 60;

	var copyPromise = typeof copyText === "function"
		? Promise.resolve().then(function() { return copyText(prompt); }).catch(function() { return false; })
		: Promise.resolve(false);

	try { if (typeof onClose === "function") onClose(); } catch {}
	var switching = false;
	var failed = false;
	try {
		var started = workspaces?.startSession?.();
		if (started && typeof started.then === "function") {
			switching = true;
			Promise.resolve(started).then(function() { switching = false; }, function() { failed = true; });
		}
	} catch { failed = true; }

	return new Promise(function(resolve) {
		var attempts = 0;
		var wrote = false;
		var attemptFill = function() {
			attempts++;
			var el = failed || switching ? null : findComposerElement(doc, win);
			var filled = false;
			if (el && holdsPrompt(el, prompt)) {
				// A rich editor shows the text a moment after the write. A prompt left
				// from an earlier click counts once the new session had time to open.
				filled = wrote || attempts >= maxAttempts;
			} else if (el && !wrote && !hasDraft(el)) {
				// An accepted paste can remain invisible for several frames.
				// Poll for the complete prompt without dispatching a second paste.
				wrote = true;
				filled = writeComposerElement(el, prompt, doc, win);
			}
			// Anything else in the composer is an unsent draft. It is checked again,
			// because the new session may still be opening; if the draft stays, the
			// clipboard copy takes over.
			if (filled) {
				copyPromise.then(function(copied) {
					showWrappedToast(String(t("wrapped.toastFilled")).replace("%d", String(year)), doc);
					resolve({ filled: true, copied: Boolean(copied) });
				});
				return;
			}
			if (!failed && attempts < maxAttempts) {
				setTimeout(attemptFill, retryDelayMs);
				return;
			}
			copyPromise.then(function(copied) {
				showWrappedToast(String(t(copied ? "wrapped.toastCopied" : "wrapped.toastFailed")).replace("%d", String(year)), doc);
				resolve({ filled: false, copied: Boolean(copied) });
			});
		};
		setTimeout(attemptFill, retryDelayMs);
	});
}

module.exports = {
	wrappedWindowState,
	summarizeWrappedYear,
	buildWrappedPrompt,
	findComposerElement,
	writeComposerElement,
	showWrappedToast,
	clearWrappedToast,
	launchWrappedInChat
};
