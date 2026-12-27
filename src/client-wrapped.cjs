// Seasonal annual report ("Wrapped") windowing, real-data summary, prompt
// assembly, and DSH chat composer hand-off with clipboard + toast fallback.
const { cnyAmount } = require("./client-overview-model.cjs");
const { fmtTokens } = require("./client-format.cjs");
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

function longestDayStreak(daySet) {
	if (!daySet || !daySet.size) return 0;
	var sorted = Array.from(daySet).sort();
	var best = 1;
	var run = 1;
	for (var i = 1; i < sorted.length; i++) {
		var prev = Date.parse(sorted[i - 1] + "T00:00:00Z");
		var curr = Date.parse(sorted[i] + "T00:00:00Z");
		if (curr - prev === 86400000) {
			run++;
			if (run > best) best = run;
		} else {
			run = 1;
		}
	}
	return best;
}

// The numbers follow the panel's own definitions: development time comes from
// the timeline `days`, where parallel sessions of a project are merged, and
// projects hidden in the panel are left out.
function summarizeWrappedYear(projects, year, options) {
	var prefix = String(year) + "-";
	var hidden = options?.hidden && typeof options.hidden === "object" ? options.hidden : {};
	var hiddenCount = 0;
	var sessionCount = 0;
	var subagentCount = 0;
	var totalTokens = 0;
	var uncached = 0;
	var cacheRead = 0;
	var output = 0;
	var cacheWrite = 0;
	var costCny = 0;
	var cacheSavedCny = 0;
	var llmMs = 0;
	var toolMs = 0;
	var activeDaySet = new Set();
	var modelTokens = new Map();
	var projectSessions = new Map();

	var list = Array.isArray(projects) ? projects : [];
	for (var i = 0; i < list.length; i++) {
		var project = list[i];
		if (project && hidden[project.id]) { hiddenCount++; continue; }
		var sessions = Array.isArray(project?.sessions) ? project.sessions : [];
		var pName = project?.name || project?.id || "";
		for (var j = 0; j < sessions.length; j++) {
			var s = sessions[j];
			if (!s) continue;
			var slotUsage = Array.isArray(s.slotUsage) ? s.slotUsage : [];
			var slots = Array.isArray(s.slots) ? s.slots : [];
			var slotStats = Array.isArray(s.slotStats) ? s.slotStats : [];

			var inYearUsage = [];
			for (var k = 0; k < slotUsage.length; k++) {
				var r = slotUsage[k];
				var dk = r && Number.isFinite(r.slot) ? bjDayKey(r.slot * SLOT_MS) : null;
				if (dk && dk.startsWith(prefix)) inYearUsage.push({ row: r, day: dk });
			}
			var hasActivity = false;
			for (var k2 = 0; k2 < slots.length; k2++) {
				var sl = slots[k2];
				var dk2 = sl && Number.isFinite(sl.slot) ? bjDayKey(sl.slot * SLOT_MS) : null;
				if (dk2 && dk2.startsWith(prefix) && sl.ms > 0) hasActivity = true;
			}
			var inYearLlm = 0;
			var inYearTool = 0;
			var hasSlotTiming = false;
			for (var k3 = 0; k3 < slotStats.length; k3++) {
				var st = slotStats[k3];
				var dk3 = st && Number.isFinite(st.slot) ? bjDayKey(st.slot * SLOT_MS) : null;
				if (dk3 && dk3.startsWith(prefix)) {
					hasSlotTiming = true;
					inYearLlm += Number(st.llmMs) || 0;
					inYearTool += Number(st.toolMs) || 0;
				}
			}

			var fallbackDay = bjDayKey(s.updatedAt || s.createdAt);
			var fallbackInYear = !slotUsage.length && !slots.length && fallbackDay && fallbackDay.startsWith(prefix);
			if (!inYearUsage.length && !hasActivity && !fallbackInYear) continue;

			sessionCount++;
			if (s.subagent === true) subagentCount++;
			if (pName) projectSessions.set(pName, (projectSessions.get(pName) || 0) + 1);

			if (hasSlotTiming) {
				llmMs += inYearLlm;
				toolMs += inYearTool;
			} else if (fallbackDay && fallbackDay.startsWith(prefix)) {
				llmMs += Number(s.stats?.llmMs) || 0;
				toolMs += Number(s.stats?.toolMs) || 0;
			}

			if (inYearUsage.length) {
				for (var u = 0; u < inYearUsage.length; u++) {
					var row = inYearUsage[u].row;
					var dayKey = inYearUsage[u].day;
					var rUncached = Number(row.uncached) || 0;
					var rOutput = Number(row.output) || 0;
					var rCacheRead = Number(row.cacheRead) || 0;
					var rCacheWrite = Number(row.cacheWrite) || 0;
					var rTot = rUncached + rOutput + rCacheRead + rCacheWrite;
					if (rTot > 0) activeDaySet.add(dayKey);
					totalTokens += rTot;
					uncached += rUncached;
					cacheRead += rCacheRead;
					output += rOutput;
					cacheWrite += rCacheWrite;
					if (row.cost && row.cost.currency === "CNY" && Number.isFinite(row.cost.amount)) {
						costCny += row.cost.amount;
					} else if (row.cost && Number.isFinite(row.cost.cnyAmount)) {
						costCny += row.cost.cnyAmount;
					}
					var sav = row.cost?.pricing?.cacheSavingAmount;
					if (Number.isFinite(sav) && sav > 0 && row.cost?.currency === "CNY") {
						cacheSavedCny += sav;
					}
					var mName = row.modelCanonical || row.model || row.modelRaw || s.modelCanonical || s.model;
					if (mName && rTot > 0) modelTokens.set(mName, (modelTokens.get(mName) || 0) + rTot);
				}
			} else if (fallbackInYear) {
				var fUncached = Number(s.stats?.uncached) || 0;
				var fOutput = Number(s.stats?.output) || 0;
				var fCacheRead = Number(s.stats?.cacheRead) || 0;
				var fCacheWrite = Number(s.stats?.cacheWrite) || 0;
				var fTot = fUncached + fOutput + fCacheRead + fCacheWrite;
				if (fTot > 0) activeDaySet.add(fallbackDay);
				totalTokens += fTot;
				uncached += fUncached;
				cacheRead += fCacheRead;
				output += fOutput;
				cacheWrite += fCacheWrite;
				var cny = cnyAmount(s.cost);
				if (cny != null && Number.isFinite(cny)) costCny += cny;
				var fm = s.modelCanonical || s.model;
				if (fm && fTot > 0) modelTokens.set(fm, (modelTokens.get(fm) || 0) + fTot);
			}
		}
	}

	var input = uncached + cacheRead + cacheWrite;
	var cacheHitPct = input > 0 ? Math.round(cacheRead / input * 100) : null;
	var devMs = 0;
	projectDurations((Array.isArray(options?.days) ? options.days : []).filter(function(day) {
		return String(day?.date).startsWith(prefix);
	}), hidden).forEach(function(ms) { devMs += ms; });
	var topModels = Array.from(modelTokens.entries())
		.sort(function(a, b) { return b[1] - a[1]; })
		.slice(0, 3)
		.map(function(entry) { return entry[0]; });
	var topProjects = Array.from(projectSessions.entries())
		.sort(function(a, b) { return b[1] - a[1]; })
		.slice(0, 3)
		.map(function(entry) { return entry[0]; });

	return {
		year,
		hasData: sessionCount > 0,
		sessionCount,
		subagentCount,
		activeDays: activeDaySet.size,
		longestStreak: longestDayStreak(activeDaySet),
		totalTokens,
		cacheHitPct,
		costCny: Math.round(costCny * 100) / 100,
		cacheSavedCny: Math.round(cacheSavedCny * 100) / 100,
		devHours: Math.round((devMs / 3600000) * 10) / 10,
		llmHours: Math.round((llmMs / 3600000) * 10) / 10,
		toolHours: Math.round((toolMs / 3600000) * 10) / 10,
		topModels,
		topProjects,
		hiddenCount
	};
}

function buildWrappedPrompt(summary, isEn) {
	var y = summary?.year || wrappedWindowState().year;
	var tok = fmtTokens(summary?.totalTokens || 0);
	var modelsText = summary?.topModels?.length ? summary.topModels.join(", ") : "";
	var projectsText = summary?.topProjects?.length ? summary.topProjects.join(", ") : "";

	if (isEn) {
		var linesEn = [
			"Generate my " + y + " DSH Year in Review as a polished, standalone interactive HTML file from my local ~/.dsh logs and open it in my browser.",
			"",
			"Reference stats already observed by DSH Usage (" + y + ", Beijing time UTC+8):",
			"- Active days: " + (summary?.activeDays || 0) + (summary?.longestStreak > 1 ? " (longest streak: " + summary.longestStreak + " days)" : ""),
			"- Sessions: " + (summary?.sessionCount || 0) + (summary?.subagentCount ? " (including " + summary.subagentCount + " subagents)" : ""),
			"- Total tokens: " + tok + (summary?.cacheHitPct != null ? " (cache hit: " + summary.cacheHitPct + "%)" : ""),
			summary?.costCny > 0 ? "- Estimated spend: ¥" + Math.round(summary.costCny).toLocaleString("en-US") + (summary.cacheSavedCny > 0 ? " (cache saved ~¥" + Math.round(summary.cacheSavedCny).toLocaleString("en-US") + ")" : "") : null,
			summary?.devHours > 0 ? "- Active dev time: " + summary.devHours + "h (LLM thinking: " + summary.llmHours + "h)" : null,
			modelsText ? "- Top models: " + modelsText : null,
			projectsText ? "- Top workspaces: " + projectsText : null,
			summary?.hiddenCount > 0 ? "- " + summary.hiddenCount + " workspace(s) hidden in DSH Usage are not counted above. Use the totals above and do not name any workspace that is not listed here." : null,
			"",
			"Requirements:",
			"1. Parse ~/.dsh/sessions (multi-frame zstd) and ~/.dsh/storages/workspace.json (project titles); use UTC+8 day boundaries; totalTokens = uncached + output + cacheRead + cacheWrite (reasoning is already inside output).",
			"2. Design as an interactive punched-card report with: card deck + overview spread switch, light/dark pull-cord toggle, one-click privacy tape redaction (project names & spend), and 9:16 + 3:4 PNG poster export.",
			"3. Keep all data strictly local in the generated HTML and open it when ready."
		].filter(Boolean);
		return linesEn.join("\n");
	}

	var linesZh = [
		"请基于我本机 ~/.dsh 的真实数据，为我生成一份高颜值、可交互的「" + y + " DSH 年度编程报告」独立单文件 HTML，并在生成后帮我用浏览器打开。",
		"",
		"DSH 用量插件已核对的 " + y + " 年基准摘要（北京时间 UTC+8）：",
		"- 活跃天数：" + (summary?.activeDays || 0) + " 天" + (summary?.longestStreak > 1 ? "（最长连续 " + summary.longestStreak + " 天）" : ""),
		"- 会话总数：" + (summary?.sessionCount || 0) + " 次" + (summary?.subagentCount ? "（含 " + summary.subagentCount + " 个子 Agent）" : ""),
		"- Token 总量：" + tok + (summary?.cacheHitPct != null ? "（缓存命中率 " + summary.cacheHitPct + "%）" : ""),
		summary?.costCny > 0 ? "- 估算费用：约 ¥" + Math.round(summary.costCny).toLocaleString("en-US") + (summary.cacheSavedCny > 0 ? "（缓存省下约 ¥" + Math.round(summary.cacheSavedCny).toLocaleString("en-US") + "）" : "") : null,
		summary?.devHours > 0 ? "- 活跃开发时长：" + summary.devHours + " 小时（模型思考 " + summary.llmHours + " 小时）" : null,
		modelsText ? "- 主力模型：" + modelsText : null,
		projectsText ? "- 主力工作区：" + projectsText : null,
		summary?.hiddenCount > 0 ? "- 另有 " + summary.hiddenCount + " 个工作区已在面板中隐藏，以上数字未计入。报告总量以本摘要为准，不要写出这里没有列出的工作区名" : null,
		"",
		"制作要求：",
		"1. 口径严格对齐：读取 ~/.dsh/sessions（注意 .v4.jsonl.zstd 为多帧拼接 zstd，按帧解压并剔除 fork 继承前缀）及 ~/.dsh/storages/workspace.json 映射工作区名；按北京时间切日；totalTokens = uncached + output + cacheRead + cacheWrite（reasoningTokens 已含在 output 内不重复相加）。",
		"2. 交互与视觉：采用实体穿孔卡片风格，包含「逐张读 / 摊开看」双视图切换、拉绳开关灯日夜双态（暗室下不同模型家族发不同背光）、工作区与金额一键纸胶带封条脱敏，以及 9:16 全景长图 / 3:4 战绩卡片 PNG 导出。",
		"3. 纯本地生成，不上传任何隐私数据，完成后直接打开预览。"
	].filter(Boolean);
	return linesZh.join("\n");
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

function scoreComposerCandidate(el) {
	var score = 0;
	var tag = (el.tagName || "").toUpperCase();
	if (tag === "TEXTAREA") score += 40;
	if (el.getAttribute?.("contenteditable") === "true") score += 30;
	var attrText = [
		el.getAttribute?.("data-testid"),
		el.getAttribute?.("aria-label"),
		el.getAttribute?.("placeholder"),
		el.className
	].filter(Boolean).join(" ").toLowerCase();
	if (/composer|prompt|message|chat|input|对话|输入|提问|发送/.test(attrText)) score += 35;
	if (typeof el.closest === "function" && el.closest("[class*='composer'], [data-testid*='composer'], form, main")) score += 20;
	if (typeof el.getBoundingClientRect === "function") {
		var r = el.getBoundingClientRect();
		if (r && r.width >= 200) score += 15;
		if (r && r.top > 120) score += 10;
	}
	return score;
}

function findComposerElement(doc, win) {
	if (!doc || typeof doc.querySelectorAll !== "function") return null;
	var nodes = Array.from(doc.querySelectorAll("textarea:not([disabled]):not([readonly]), [contenteditable='true']"));
	var best = null;
	var bestScore = -1;
	for (var i = 0; i < nodes.length; i++) {
		var el = nodes[i];
		if (!isVisibleElement(el, win)) continue;
		var s = scoreComposerCandidate(el);
		if (s > bestScore) {
			bestScore = s;
			best = el;
		}
	}
	return best;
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
	var start = squash(prompt).slice(0, 40);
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

function writeComposerElement(el, text, doc, win) {
	if (!el) return false;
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
			var inserted = pasteIntoEditor(el, text, win);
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
	try {
		if (workspaces && typeof workspaces.startSession === "function") workspaces.startSession();
	} catch {}

	return new Promise(function(resolve) {
		var attempts = 0;
		var wrote = false;
		var attemptFill = function() {
			attempts++;
			var el = findComposerElement(doc, win);
			var filled = false;
			if (el && holdsPrompt(el, prompt)) {
				// A rich editor shows the text a moment after the write. A prompt left
				// from an earlier click counts once the new session had time to open.
				filled = wrote || attempts >= maxAttempts;
			} else if (el && !composerText(el)) {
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
			if (attempts < maxAttempts) {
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
