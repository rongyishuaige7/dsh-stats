// Pure overview calculations shared by the React view and unit tests.
// No React, DOM or browser storage belongs in this module.
const { cacheSavings, fmtCost, fmtCostSummary, fmtDuration, fmtSessionCounts, fmtSharePct, fmtTokens, identityForUsage, mergeCostSummaries, projectCostSummary, sessionCostSummary, sessionCounts, sessionExportUsages, summarizeCosts, usageCostDetail } = require("./client-format.cjs");
const { modelAgg, modelNameOnly, sessionDayTokens } = require("./client-data.cjs");

function overviewTotals(projects) {
	var list = Array.isArray(projects) ? projects : [];
	var totals = { projects: list.length, main: 0, subagent: 0, turns: 0, steps: 0, llmMs: 0, toolMs: 0, input: 0, output: 0, cacheRead: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, cost: mergeCostSummaries(list.map(function(project) { return projectCostSummary(project || {}); })) };
	list.forEach(function(project) {
		var stats = project && project.stats ? project.stats : {};
		var counts = sessionCounts(project && project.sessions);
		totals.main += counts.main; totals.subagent += counts.subagent;
		totals.turns += stats.turns || 0; totals.steps += stats.steps || 0;
		totals.llmMs += stats.llmMs || 0; totals.toolMs += stats.toolMs || 0;
		totals.input += stats.inputTokens || 0; totals.output += stats.outputTokens || 0;
		totals.cacheRead += stats.cacheRead || 0;
		totals.ttftMs += stats.ttftMs || 0; totals.ttftSteps += stats.ttftSteps || 0;
		totals.decodeMs += stats.decodeMs || 0; totals.decodeTokens += stats.decodeTokens || 0;
	});
	totals.cacheHitPct = totals.input > 0 ? Math.round(totals.cacheRead / totals.input * 100) : null;
	totals.ttftAvgMs = totals.ttftSteps > 0 ? totals.ttftMs / totals.ttftSteps : null;
	totals.tps = totals.decodeMs > 0 ? totals.decodeTokens / (totals.decodeMs / 1000) : null;
	return totals;
}

// Coalesce overlapping refresh requests into one in-flight promise. A slow
// aggregate must not be cancelled and restarted by the next timer tick, while
// an explicit rerun (such as right after saving custom pricing) schedules one
// fresh follow-up run once the in-flight request settles.
function createSingleFlight() {
	var active = null;
	var queued = null;
	var queuedRun = null;
	function start(run) {
		var current;
		current = Promise.resolve().then(run).finally(function() {
			if (active === current) active = null;
		});
		active = current;
		return current;
	}
	return function(run, options) {
		if (!active) return start(run);
		if (options && options.rerun) {
			queuedRun = run;
			if (!queued) {
				queued = active.then(function() {}, function() {}).then(function() {
					var next = queuedRun;
					queued = null;
					queuedRun = null;
					return start(next);
				});
			}
			return queued;
		}
		return active;
	};
}

function previousActiveDate(dates, date) {
	if (!Array.isArray(dates) || !date) return null;
	var index = dates.indexOf(date);
	return index > 0 ? dates[index - 1] : null;
}

// Month view. Month keys are Beijing-time "YYYY-MM", taken from activity dates.
function activityMonths(dates) {
	var seen = new Set();
	(Array.isArray(dates) ? dates : []).forEach(function(date) {
		if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) seen.add(date.slice(0, 7));
	});
	return Array.from(seen).sort();
}

function monthLength(month) {
	return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
}

function previousMonth(month) {
	var y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1;
	if (m < 1) { m = 12; y -= 1; }
	return y + "-" + (m < 10 ? "0" + m : String(m));
}

// What the month's cost is compared with. The current month only runs to
// today, so it is compared with the same number of days of the month before;
// a finished month is compared with the whole previous month.
function monthComparison(month, today) {
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""))) return null;
	var previous = previousMonth(month);
	var current = typeof today === "string" && today.slice(0, 7) === month;
	if (!current) return { month: month, previous: previous, toDate: false, days: null };
	var days = Math.min(Number(today.slice(8, 10)), monthLength(previous));
	return {
		month: month, previous: previous, toDate: true, days: days,
		from: month + "-01", to: today,
		prevFrom: previous + "-01", prevTo: previous + "-" + (days < 10 ? "0" + days : String(days))
	};
}

function cnyAmount(summary) {
	if (!summary) return null;
	if (summary.status === "free") return 0;
	if (summary.status !== "exact" && summary.status !== "estimated") return null;
	var totals = Array.isArray(summary.totals) ? summary.totals : [];
	if (totals.length !== 1) return null;
	var total = totals[0];
	return total && total.currency === "CNY" && Number.isFinite(total.amount) ? total.amount : null;
}

// The priced part of a summary: like cnyAmount, but usage that still awaits a
// price does not hide the amount already known.
function knownCnyAmount(summary) {
	if (!summary || summary.status !== "partial") return cnyAmount(summary);
	return cnyAmount({ status: "estimated", totals: summary.totals });
}

function costDelta(current, previous) {
	var currentAmount = cnyAmount(current);
	var previousAmount = cnyAmount(previous);
	if (currentAmount == null || previousAmount == null || previousAmount <= 0) return null;
	var ratio = (currentAmount - previousAmount) / previousAmount;
	if (Math.abs(ratio) < 1e-9) ratio = 0;
	return { ratio, direction: ratio > 0 ? "up" : ratio < 0 ? "down" : "flat" };
}

function costShares(projects) {
	var list = Array.isArray(projects) ? projects : [];
	var amounts = list.map(function(project) { return project ? knownCnyAmount(projectCostSummary(project)) : null; });
	var total = amounts.reduce(function(sum, amount) { return amount == null ? sum : sum + amount; }, 0);
	var shares = new Map();
	list.forEach(function(project, index) {
		if (!project || project.id == null) return;
		shares.set(project.id, total > 0 && amounts[index] != null ? amounts[index] / total : null);
	});
	return shares;
}

// Days with any visible activity, tool-only days included. The panel counts
// active days with tokenDates instead; this stays for callers of the old rule.
function activeDayCount(timeline, hidden) {
	var days = (timeline && Array.isArray(timeline.days)) ? timeline.days : [];
	var flags = hidden && typeof hidden === "object" ? hidden : {};
	return days.filter(function(day) {
		return ((day && day.slotBlocks) || []).some(function(block) { return block && !(Object.prototype.hasOwnProperty.call(flags, block.projectId) && flags[block.projectId]); });
	}).length;
}

// Dates on which the visible projects used tokens: the "active day" rule the
// trends page, the timeline summary and the overview share.
function tokenDates(projects, hidden) {
	var flags = hidden && typeof hidden === "object" ? hidden : {};
	var sessions = [];
	(Array.isArray(projects) ? projects : []).forEach(function(project) {
		if (!project || (Object.prototype.hasOwnProperty.call(flags, project.id) && flags[project.id])) return;
		(project.sessions || []).forEach(function(session) { sessions.push(session); });
	});
	var dates = new Set();
	sessionDayTokens(sessions).forEach(function(bucket, date) {
		if ((bucket.input || 0) + (bucket.output || 0) > 0) dates.add(date);
	});
	return dates;
}

function projectCostSortData(project) {
	var totals = projectCostSummary(project).totals || [];
	var ordered = totals.slice().sort(function(a, b) { return String(a.currency).localeCompare(String(b.currency)); });
	return { signature: ordered.map(function(total) { return total.currency; }).join("|"), amounts: ordered.map(function(total) { return total.amount; }) };
}

// Costs are already normalized to CNY; compare the same-currency amount vector.
function compareProjectCost(a, b) {
	var ca = projectCostSortData(a), cb = projectCostSortData(b);
	if (ca.signature !== cb.signature) return ca.signature.localeCompare(cb.signature);
	for (var i = 0; i < Math.max(ca.amounts.length, cb.amounts.length); i++) {
		var va = ca.amounts[i] == null ? -1 : ca.amounts[i];
		var vb = cb.amounts[i] == null ? -1 : cb.amounts[i];
		if (va !== vb) return va > vb ? 1 : -1;
	}
	return 0;
}

function defaultSortDir(key) {
	return key === "name" ? 1 : -1;
}

// The project table's sort is stored; anything unreadable falls back to cost, highest first.
var PROJECT_SORT_KEYS = ["name", "sessions", "tokens", "llm", "cost", "last"];
function normalizeProjectSort(input) {
	var key = input && PROJECT_SORT_KEYS.indexOf(input.key) >= 0 ? input.key : "cost";
	var dir = input && input.key === key && (input.dir === 1 || input.dir === -1) ? input.dir : defaultSortDir(key);
	return { key: key, dir: dir };
}

function nameOf(project) {
	return String((project && project.name) || "");
}

function sortProjects(projects, key, dir, ctx) {
	var list = (Array.isArray(projects) ? projects : []).slice();
	var context = ctx && typeof ctx === "object" ? ctx : {};
	var direction = dir == null ? defaultSortDir(key) : (dir > 0 ? 1 : -1);
	function primary(a, b) {
		a = a || {};
		b = b || {};
		if (key === "cost") return compareProjectCost(a, b);
		if (key === "name") return nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
		var va, vb;
		// 宿主下发的 project.sessionCount 与 sessions 等长；本地拼装的项目对象
		// 可能没有这个字段，回退到会话数组长度，避免整列排序恒为 0。
		if (key === "sessions") {
			va = a.sessionCount != null ? a.sessionCount : (Array.isArray(a.sessions) ? a.sessions.length : 0);
			vb = b.sessionCount != null ? b.sessionCount : (Array.isArray(b.sessions) ? b.sessions.length : 0);
		}
		else if (key === "tokens") { va = (a.stats && a.stats.inputTokens || 0) + (a.stats && a.stats.outputTokens || 0); vb = (b.stats && b.stats.inputTokens || 0) + (b.stats && b.stats.outputTokens || 0); }
		else if (key === "hit") { va = a.stats && a.stats.cacheHitPct != null ? a.stats.cacheHitPct : -1; vb = b.stats && b.stats.cacheHitPct != null ? b.stats.cacheHitPct : -1; }
		else if (key === "llm") { va = a.stats && a.stats.llmMs || 0; vb = b.stats && b.stats.llmMs || 0; }
		else if (key === "last") {
			// Day mode sorts by development time, the column shown for that day.
			var durations = context.durations;
			va = context.dayMode ? (durations && durations.get(a.id)) || 0 : (a.lastActiveAt || 0);
			vb = context.dayMode ? (durations && durations.get(b.id)) || 0 : (b.lastActiveAt || 0);
		} else { va = 0; vb = 0; }
		return va > vb ? 1 : va < vb ? -1 : 0;
	}
	list.sort(function(a, b) {
		var compared = primary(a, b) * direction;
		return compared || nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
	});
	return list;
}

function missingModels(projects) {
	var rows = new Map();
	(Array.isArray(projects) ? projects : []).forEach(function(project) {
		((project && project.sessions) || []).forEach(function(session) {
			((session && session.slotUsage) || []).forEach(function(usage) {
				if (!usage) return;
				var model = usage.modelRaw || usage.model || (session && (session.modelRaw || session.model));
				var cost = usageCostDetail(usage, {
					providerId: usage.providerId || (session && session.providerId),
					model: model,
					serviceTier: usage.serviceTier || (session && session.serviceTier),
					contextTokens: usage.contextTokens != null ? usage.contextTokens : (session && session.contextTokens)
				});
				if (!cost || !(cost.unpricedTokens > 0) || cost.status === "subscription") return;
				var key = JSON.stringify([usage.providerId, model]);
				var row = rows.get(key) || { provider: usage.providerId, model: model, tokens: 0 };
				row.tokens += cost.unpricedTokens;
				rows.set(key, row);
			});
		});
	});
	return Array.from(rows.values()).sort(function(a, b) { return b.tokens - a.tokens; });
}

function pendingFocus(projects) {
	var rows = missingModels(projects);
	return rows.length ? rows[0] : null;
}

// Match sessions and projects against a free-text query (title, project name/path, model/provider).
function sessionMatchesQuery(session, needle) {
	if (!session) return false;
	if (String(session.title || "").toLowerCase().indexOf(needle) >= 0) return true;
	if (String(modelNameOnly(session) || "").toLowerCase().indexOf(needle) >= 0) return true;
	if (String(session.modelRaw || session.model || "").toLowerCase().indexOf(needle) >= 0) return true;
	if (String(session.providerId || "").toLowerCase().indexOf(needle) >= 0) return true;
	var usages = Array.isArray(session.slotUsage) ? session.slotUsage : [];
	for (var i = 0; i < usages.length; i++) {
		var u = usages[i];
		if (!u) continue;
		if (String(u.modelRaw || u.model || "").toLowerCase().indexOf(needle) >= 0) return true;
		if (String(u.providerId || "").toLowerCase().indexOf(needle) >= 0) return true;
	}
	return false;
}

function filterProjectsByQuery(projects, query) {
	var list = Array.isArray(projects) ? projects : [];
	var needle = String(query || "").trim().toLowerCase();
	if (!needle) {
		return list.map(function(project) { return { project: project, matchedSessions: null, forceOpen: false }; });
	}
	var out = [];
	list.forEach(function(project) {
		if (!project) return;
		var projHit = String(project.name || "").toLowerCase().indexOf(needle) >= 0
			|| String(project.path || "").toLowerCase().indexOf(needle) >= 0;
		var matched = (project.sessions || []).filter(function(session) { return sessionMatchesQuery(session, needle); });
		if (!projHit && !matched.length) return;
		out.push({
			project: project,
			matchedSessions: matched.length ? matched : null,
			forceOpen: matched.length > 0
		});
	});
	return out;
}

// Cost share spent by subagent sessions inside one project.
function subagentCostShare(project) {
	var sessions = (project && Array.isArray(project.sessions)) ? project.sessions : [];
	var subs = sessions.filter(function(session) { return session && session.subagent; });
	if (!subs.length) return { count: 0, summary: null, amount: null, share: null };
	var summary = mergeCostSummaries(subs.map(sessionCostSummary));
	var subAmount = cnyAmount(summary);
	var totalAmount = cnyAmount(projectCostSummary(project));
	return {
		count: subs.length,
		summary: summary,
		amount: subAmount,
		share: totalAmount > 0 && subAmount != null && subAmount > 0 ? subAmount / totalAmount : null
	};
}

// Per-model breakdown inside one session for inline inspection without leaving the panel.
function sessionModelBreakdown(session) {
	if (!session) return [];
	var usages = sessionExportUsages(session);
	var groups = new Map();
	usages.forEach(function(usage) {
		if (!usage) return;
		var identity = identityForUsage(usage, session.modelRaw || session.model, session.providerId, session.accountType);
		var cost = usageCostDetail(usage, session.modelRaw || session.model, session.providerId, session.accountType);
		var model = usage.modelCanonical || cost.modelCanonical || identity.modelCanonical || identity.modelRaw || "(unknown)";
		var providerId = identity.providerId || "unknown";
		var key = providerId + "\u0000" + model;
		var row = groups.get(key);
		if (!row) {
			row = { key: key, providerId: providerId, model: model, input: 0, cacheRead: 0, output: 0, tokens: 0, details: [] };
			groups.set(key, row);
		}
		var inp = (usage.uncached || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
		var out = usage.output || 0;
		row.input += inp;
		row.cacheRead += usage.cacheRead || 0;
		row.output += out;
		row.tokens += inp + out;
		row.details.push(cost);
	});
	var list = Array.from(groups.values()).map(function(row) {
		var summary = summarizeCosts(row.details);
		return {
			key: row.key,
			providerId: row.providerId,
			model: row.model,
			input: row.input,
			cacheRead: row.cacheRead,
			output: row.output,
			tokens: row.tokens,
			hitPct: row.input > 0 ? Math.round(row.cacheRead / row.input * 1000) / 10 : null,
			cost: summary,
			cny: cnyAmount(summary)
		};
	});
	list.sort(function(a, b) {
		var ca = a.cny == null ? -1 : a.cny;
		var cb = b.cny == null ? -1 : b.cny;
		if (cb !== ca) return cb - ca;
		return b.tokens - a.tokens || a.model.localeCompare(b.model);
	});
	return list;
}

// Concise Markdown summary for clipboard paste (chat / weekly review).
function formatMarkdownSummary(options) {
	var opts = options || {};
	var t = opts.t || function(k) { return k; };
	var projects = Array.isArray(opts.projects) ? opts.projects : [];
	var scope = opts.scope || {};
	var scopeLabel = scope.date || scope.month
		|| (scope.range === "month" ? t("tr.allMonths")
			: scope.range ? String(t("tr.recent")).replace("%d", String(scope.range))
			: t("summary.allHistory"));
	var totals = opts.totals || overviewTotals(projects);
	var tokenTotal = (totals.input || 0) + (totals.output || 0);
	var hitPart = totals.cacheHitPct == null ? "" : t("kpi.hit") + " " + totals.cacheHitPct + "%";
	var allSessions = projects.reduce(function(acc, p) {
		((p && p.sessions) || []).forEach(function(s) { acc.push(s); });
		return acc;
	}, []);
	var saving = opts.saving || cacheSavings(allSessions);
	var savedPart = saving && saving.amount > 0 ? t("tr.listSep") + String(t("kpi.saved")).replace("%s", fmtCost(saving.amount)) : "";
	var tokenDetail = hitPart ? String(t("summary.detail")).replace("%s", hitPart + savedPart) : "";
	var colon = t("summary.colon"), listSep = t("summary.listSep");
	var lines = [
		"**" + String(t("summary.title")).replace("%s", scopeLabel) + "**",
		"- " + t("card.cost") + colon + fmtCostSummary(totals.cost, t)
			+ " · " + t("kpi.tokens") + colon + fmtTokens(tokenTotal) + tokenDetail
			+ " · " + t("card.sessions") + colon + fmtSessionCounts({ main: totals.main || 0, subagent: totals.subagent || 0 })
			+ (opts.devMs != null && opts.devMs > 0 ? " · " + t("w.duration") + colon + fmtDuration(opts.devMs) : "")
	];
	var rankedProjects = sortProjects(projects, "cost", -1).slice(0, 3);
	if (rankedProjects.length) {
		var shares = costShares(projects);
		lines.push("- " + t("summary.topProjects") + colon + rankedProjects.map(function(p) {
			var share = shares.get(p.id);
			var shareText = share != null ? " (" + fmtSharePct(share * 100) + ")" : "";
			return p.name + " " + fmtCostSummary(projectCostSummary(p), t) + shareText;
		}).join(listSep));
	}
	var models = modelAgg(allSessions).slice().sort(function(a, b) {
		var ca = knownCnyAmount(a.costSummary), cb = knownCnyAmount(b.costSummary);
		var va = ca == null ? -1 : ca, vb = cb == null ? -1 : cb;
		if (vb !== va) return vb - va;
		return ((b.input || 0) + (b.output || 0)) - ((a.input || 0) + (a.output || 0));
	}).slice(0, 3);
	if (models.length) {
		lines.push("- " + t("summary.topModels") + colon + models.map(function(m) {
			var name = modelNameOnly(m);
			var tokens = (m.input || 0) + (m.output || 0);
			return name + " " + fmtCostSummary(m.costSummary, t) + " (" + fmtTokens(tokens) + ")";
		}).join(listSep));
	}
	return lines.join("\n");
}

module.exports = {
	overviewTotals, previousActiveDate, activityMonths, monthComparison, cnyAmount, costDelta, costShares,
	activeDayCount, tokenDates, sortProjects, defaultSortDir, normalizeProjectSort, pendingFocus,
	compareProjectCost, missingModels, createSingleFlight,
	filterProjectsByQuery, subagentCostShare, sessionModelBreakdown, formatMarkdownSummary
};
