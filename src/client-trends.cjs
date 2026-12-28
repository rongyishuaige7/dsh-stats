// 趋势页组件：工具栏、摘要条、每日柱图、26 周热力图和模型区（5g–5i）。
const react = require("react");
const { PendingChip, InfoTip, ProjectFilterMenu, CostText, CacheSaved } = require("./client-overview.cjs");
const { cacheSavings, fmtCostSummary, fmtDuration, fmtN, fmtSharePct, fmtTokens } = require("./client-format.cjs");
const { applyMonthRange, hasTokenUsage, modelAgg, modelDisplayName, modelNameOnly, sessionDayTokens } = require("./client-data.cjs");
const { costDelta, defaultSortDir, pendingFocus } = require("./client-overview-model.cjs");
const { addDays, dayCostSummaries, sessionActiveMs } = require("./client-timeline-model.cjs");
const {
	HEAT_WEEKS, RANGES, RANGE_MONTH, amountOf, channelBreakdown, dayPoints, defaultModelSort, donutArcs, fmtAxisCost,
	heatCells, heatMonths, heatWindow, metricValue, modelColorIndexes, modelShares, monthPoints, monthRangeTotals,
	niceMax, previousDates, projectBreakdown, rangeDates, rangeTotals, rangeEdges, ringStops, sortModels, streaks,
	topModel, topSessions, weekdayTotals, xLabels
} = require("./client-trends-model.cjs");
const { tipProps, tipRows } = require("./client-tip.cjs");

const e = react.createElement;
const { useEffect, useMemo, useRef, useState } = react;

function weekdayName(date, t) {
	const names = t("w.weekdays").split(",");
	return names[new Date(date + "T00:00:00Z").getUTCDay()];
}

function dayLabel(date, t, full) {
	return (full ? date : date.slice(5)) + " " + t("w.dayPrefix") + weekdayName(date, t);
}

function monthLabel(month, t) {
	const names = t("tr.months").split(",");
	return names[month - 1] || String(month);
}

function rangeText(dates, today, t) {
	if (!dates.length) return t("tl.rangeValue").replace("%s", "—").replace("%s", "—");
	const start = dates[0];
	const end = dates[dates.length - 1];
	const sameYear = start.slice(0, 4) === today.slice(0, 4) && end.slice(0, 4) === today.slice(0, 4);
	return t("tl.rangeValue").replace("%s", sameYear ? start.slice(5) : start).replace("%s", sameYear ? end.slice(5) : end);
}

// 摘要条日均：保留原摘要的 status，部分计价也带"*"（悬停说明原因）。
function averageText(totals, activeDays, metric, t) {
	if (activeDays <= 0) return "—";
	if (metric === "token") return fmtTokens(totals.tokens / activeDays);
	const amount = amountOf(totals.cost);
	if (amount == null) return "—";
	return e(CostText, { summary: { ...totals.cost, totals: [{ currency: "CNY", amount: amount / activeDays, exactAmount: 0, estimatedAmount: 0 }] }, t });
}

function monthSpanText(points, t) {
	if (!points || !points.length) return t("tr.allMonths");
	const first = points[0].month;
	const last = points[points.length - 1].month;
	if (first === last) return first;
	return t("tl.rangeValue").replace("%s", first).replace("%s", last);
}

function monthShortLabel(ym, today, multiYear, t) {
	if (today && ym === today.slice(0, 7)) return t("nav.thisMonth");
	const m = Number(ym.slice(5, 7));
	if (multiYear && m === 1) return ym.slice(2, 4) + "/" + ym.slice(5, 7);
	return monthLabel(m, t);
}

function TrendsTools(props) {
	const { prefs, setPrefs, today, rangeProjects, monthlyPoints, hidden, onToggle, onShowAll, colorIndexes, t } = props;
	const isMonthly = prefs.range === RANGE_MONTH;
	const dates = isMonthly ? [] : rangeDates(today, prefs.range);
	const filterProjects = useMemo(function() {
		return (rangeProjects || []).filter(hasTokenUsage);
	}, [rangeProjects]);
	return e("div", { className: "dss-tools dss-tr-tools" },
		e("div", { className: "dss-seg", role: "group", "aria-label": t("tr.range") },
			RANGES.map(function(n) {
				const on = prefs.range === n;
				return e("button", {
					key: n,
					type: "button",
					className: on ? "on" : "",
					"aria-pressed": on,
					"data-action": "tr-range-" + n,
					onClick: function() { setPrefs({ range: n }); }
				}, t("tr.rangeDays").replace("%d", String(n)));
			}),
			e("button", {
				key: RANGE_MONTH,
				type: "button",
				className: isMonthly ? "on" : "",
				"aria-pressed": isMonthly,
				"data-action": "tr-range-month",
				onClick: function() { setPrefs({ range: RANGE_MONTH }); }
			}, t("tr.rangeMonth"))
		),
		e("span", { className: "dss-range-label dss-tr-range", "aria-live": "polite" },
			isMonthly ? monthSpanText(monthlyPoints, t) : rangeText(dates, today, t)),
		e("div", { className: "dss-tr-group" },
			e("span", { className: "dss-tr-ctl-k" }, t("tr.metric")),
			e("div", { className: "dss-seg", role: "group", "aria-label": t("tr.metric") },
				[["cost", "tl.metricCost"], ["token", "tl.metricToken"]].map(function(entry) {
					const on = prefs.metric === entry[0];
					return e("button", {
						key: entry[0],
						type: "button",
						className: on ? "on" : "",
						"aria-pressed": on,
						"data-action": "tr-metric-" + entry[0],
						onClick: function() { setPrefs({ metric: entry[0] }); }
					}, t(entry[1]));
				})
			)
		),
		e(ProjectFilterMenu, {
			projects: filterProjects,
			hidden,
			onToggle,
			onShowAll,
			colorIndexes,
			filterKey: "trends:" + prefs.range,
			t
		})
	);
}

function TrendsKpis(props) {
	const { totals, previous, range, activeDays, models, metric, pending, saving, onOpenPricing, t } = props;
	const isMonthly = range === RANGE_MONTH;
	const input = totals.input;
	const cache = totals.cacheRead;
	const uncached = Math.max(0, input - cache);
	const output = totals.output;
	const tokenTotal = input + output;
	const hitPct = input > 0 ? Math.round(cache / input * 100) : null;
	const sub = [];
	const delta = !isMonthly ? costDelta(totals.cost, previous && previous.cost) : null;
	if (delta) {
		const pct = Math.round(delta.ratio * 100 + Math.sign(delta.ratio) * 1e-9);
		sub.push(e("span", { key: "delta", className: "dss-kpi-delta" },
			pct === 0 ? t("kpi.flat") : t("tr.kpi.vs").replace("%d", String(range)) + " " + (pct > 0 ? "↑" : "↓") + Math.abs(pct) + "%"));
	}
	if (totals.cost.unpricedTokens > 0) {
		sub.push(e(PendingChip, {
			key: "pending",
			focus: pending,
			label: t("kpi.pending").replace("%s", fmtTokens(totals.cost.unpricedTokens)),
			onOpen: onOpenPricing
		}));
	}

	const top = topModel(models, metric);
	const shareMetric = top ? top.metric : metric;
	const shares = modelShares(models, shareMetric);
	const share = top ? shares.get(top.row.key) : null;
	const provider = top && top.row.providerId && top.row.providerId !== "unknown" ? top.row.providerId : null;
	const shareText = share == null ? null : t(shareMetric === "token" ? "tr.kpi.shareToken" : "tr.kpi.shareCost").replace("%s", fmtSharePct(share * 100));
	const topSub = [shareText, provider].filter(Boolean).join(" · ");
	const avgDenom = isMonthly ? (totals.activeMonths || 0) : activeDays;
	const avgTitle = isMonthly
		? t(metric === "token" ? "tr.kpi.perMonthToken" : "tr.kpi.perMonth")
		: t("tr.kpi.perDay");
	const avgSub = isMonthly
		? t("tr.kpi.activeMonths").replace("%d", String(totals.activeMonths || 0)).replace("%d", String(totals.months || 0))
		: t("tr.kpi.active").replace("%d", String(activeDays)).replace("%d", String(totals.days));

	return e("section", { className: "dss-tr-kpis", "aria-label": t("tr.kpiLabel") },
		e("div", { className: "dss-kpi cost" },
			e("div", { className: "dss-kpi-k" }, t("card.cost"), e(InfoTip, { id: "dss-tr-cost-tip", label: t("kpi.costInfo"), text: t("w.estimatedHint") })),
			e("div", { className: "dss-kpi-v dss-cost" }, e(CostText, { summary: totals.cost, t, mark: !(totals.cost.unpricedTokens > 0) })),
			sub.length ? e("div", { className: "dss-kpi-s" }, sub) : null
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, t("kpi.tokens")),
			e("div", { className: "dss-kpi-v" }, fmtTokens(tokenTotal)),
			e("div", { className: "dss-tokbar", role: "img", "aria-label": t("kpi.tokAria").replace("%s", fmtTokens(cache)).replace("%s", fmtTokens(uncached)).replace("%s", fmtTokens(output)) },
				e("i", { className: "cache", style: { flexGrow: cache } }),
				e("i", { className: "unc", style: { flexGrow: uncached } }),
				e("i", { className: "out", style: { flexGrow: output } })
			),
			e("div", { className: "dss-tok-legend" },
				e("span", null, e("i", { className: "dot cache" }), t("kpi.hit") + " " + (hitPct == null ? "—" : hitPct + "%"), e(CacheSaved, { saving, t })),
				e("span", null, e("i", { className: "dot unc" }), t("kpi.uncached")),
				e("span", null, e("i", { className: "dot out" }), t("w.output") + " " + fmtTokens(output))
			)
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, avgTitle),
			e("div", { className: "dss-kpi-v" }, averageText(totals, avgDenom, metric, t)),
			e("div", { className: "dss-kpi-s" }, e("span", null, avgSub))
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, t("tr.kpi.topModel")),
			e("div", { className: "dss-kpi-v is-model", title: top ? (top.row.displayName || modelDisplayName(top.row)) : "" }, top ? modelNameOnly(top.row) : "—"),
			top && topSub ? e("div", { className: "dss-kpi-s" }, e("span", { className: "dss-tr-ell" }, topSub)) : null
		)
	);
}

function barTip(point, t) {
	const rows = [
		[t("card.cost"), fmtCostSummary(point.cost, t)],
		[t("kpi.tokens"), fmtTokens(point.tokens)],
		[t("w.input"), fmtTokens(point.input)],
		[t("w.output"), fmtTokens(point.output)]
	];
	if (point.reasoning > 0) rows.push([t("tr.reasoning"), fmtTokens(point.reasoning)]);
	rows.push([t("w.cacheHit"), point.input > 0 ? Math.round(point.cacheRead / point.input * 100) + "%" : "—"]);
	if (point.partial) rows.push([t("tl.partial"), fmtTokens(point.cost.unpricedTokens) + " " + t("kpi.tokens")]);
	return rows;
}

// 柱区和热力格共用的 roving tabindex：方向键只在活跃日之间移动。
function focusDate(refs, date) {
	const node = refs.current.get(date);
	if (node && typeof node.focus === "function") node.focus();
}

function rovingKeyDown(ev, options) {
	const { dates, date, moveTo, onOpen, vertical } = options;
	const index = dates.indexOf(date);
	let next = null;
	if (ev.key === "ArrowLeft" || (vertical && ev.key === "ArrowUp")) next = dates[Math.max(0, index - 1)];
	else if (ev.key === "ArrowRight" || (vertical && ev.key === "ArrowDown")) next = dates[Math.min(dates.length - 1, index + 1)];
	else if (ev.key === "Home") next = dates[0];
	else if (ev.key === "End") next = dates[dates.length - 1];
	else if (ev.key === "Enter" || ev.key === " ") {
		ev.preventDefault();
		ev.stopPropagation();
		onOpen();
		return;
	} else return;
	ev.preventDefault();
	ev.stopPropagation();
	if (next && next !== date) moveTo(next);
}

function DailyChart(props) {
	const { points, totals, metric, today, barDate, setBarDate, onOpenDay, canOpen, monthly, t } = props;
	const isMonthly = !!monthly;
	const isToken = metric === "token";
	const count = points.length;
	const active = points.filter(function(point) { return point.active; });
	const peak = active.reduce(function(best, point) {
		return !best || metricValue(point, metric) >= metricValue(best, metric) ? point : best;
	}, null);
	const top = niceMax(peak ? metricValue(peak, metric) : 0);
	const selected = active.some(function(point) { return point.date === barDate; }) ? barDate : peak ? peak.date : null;
	const activeDates = active.map(function(point) { return point.date; });
	const barRefs = useRef(new Map());

	const valueText = function(point) {
		return isToken ? fmtTokens(metricValue(point, "token")) : fmtCostSummary(point.cost, t);
	};
	const activeBuckets = isMonthly ? (totals.activeMonths || active.length) : totals.activeDays;
	const average = activeBuckets > 0 ? (isToken ? totals.tokens : amountOf(totals.cost)) / activeBuckets : 0;
	const averageNode = isToken
		? fmtTokens(average)
		: e(CostText, { summary: { ...totals.cost, totals: [{ currency: "CNY", amount: average, exactAmount: 0, estimatedAmount: 0 }] }, t });
	const averageBadge = isToken ? fmtTokens(average) : fmtAxisCost(average);
	const title = isMonthly
		? (isToken ? t("tr.monthly.token") : t("tr.monthly.cost"))
		: (isToken ? t("tr.daily.token") : t("tr.daily.cost"));
	// Fill a "%s" template with a node so a partial "*" keeps its tooltip.
	const fill = function(template, node) {
		const at = template.indexOf("%s");
		return at < 0 ? [template] : [template.slice(0, at), node, template.slice(at + 2)];
	};
	const scopeText = isMonthly
		? t("tr.monthCount").replace("%d", String(count))
		: t("tr.recent").replace("%d", String(count));
	const note = [scopeText];
	if (peak) {
		const peakNode = isToken ? valueText(peak) : e(CostText, { summary: peak.cost, t });
		const peakStamp = isMonthly ? peak.month : peak.date.slice(5);
		note.push(" · ", ...fill(t("tl.peak"), e(react.Fragment, null, peakStamp + " ", peakNode)));
		if (!isMonthly) note.push(" · ", ...fill(t("kpi.perDay"), averageNode));
	}

	const moveTo = function(date) {
		setBarDate(date);
		focusDate(barRefs, date);
	};
	const onBarKeyDown = function(ev, date) {
		rovingKeyDown(ev, {
			dates: activeDates,
			date,
			moveTo,
			onOpen: function() { if (canOpen(date)) onOpenDay(date); },
			vertical: false
		});
	};

	const anyPartial = !isToken && points.some(function(point) { return point.active && point.partial; });
	const columns = points.map(function(point) {
		if (!point.active) return e("div", { key: point.date, className: "dss-tr-col" });
		const value = metricValue(point, metric);
		const height = top > 0 ? Math.max(0, value / top * 100) : 0;
		const stamp = isMonthly ? point.month : dayLabel(point.date, t, false);
		const label = stamp + " " + valueText(point);
		const openable = canOpen(point.date);
		const segments = isToken ? [
			e("i", { key: "cache", className: "cache", style: { flexGrow: point.cacheRead } }),
			e("i", { key: "unc", className: "unc", style: { flexGrow: point.uncached } }),
			e("i", { key: "out", className: "out", style: { flexGrow: point.output } })
		] : null;
		const tipTitle = isMonthly ? point.month + " · " + t("kpi.activeDays").replace("%d", String(point.activeDays || 0)) : dayLabel(point.date, t, false);
		return e("div", {
			key: point.date,
			className: "dss-tr-col is-active" + (openable ? " is-openable" : ""),
			onClick: openable ? function(ev) {
				if (ev.target && ev.target.closest && ev.target.closest("button.dss-tr-bar")) return;
				onOpenDay(point.date);
			} : undefined
		},
			e("button", {
				type: "button",
				className: "dss-tr-bar" + (isToken ? " is-token" : "") + (!isToken && point.partial ? " is-partial" : ""),
				"data-date": isMonthly ? undefined : point.date,
				"data-month": isMonthly ? point.month : undefined,
				"data-action": isMonthly ? "tr-month" : "tr-day",
				"aria-label": openable ? t(isMonthly ? "tr.openMonth" : "tr.openDay").replace("%s", label) : label,
				"aria-disabled": openable ? undefined : "true",
				tabIndex: point.date === selected ? 0 : -1,
				style: { height: height + "%" },
				ref: function(node) { if (node) barRefs.current.set(point.date, node); else barRefs.current.delete(point.date); },
				onClick: openable ? function() { onOpenDay(point.date); } : undefined,
				onKeyDown: function(ev) { onBarKeyDown(ev, point.date); },
				...tipProps(function() { return tipRows(tipTitle, barTip(point, t)); })
			}, segments)
		);
	});

	let labels;
	if (isMonthly) {
		const multiYear = count > 1 && points[0].month.slice(0, 4) !== points[count - 1].month.slice(0, 4);
		const step = count > 16 ? 3 : count > 10 ? 2 : 1;
		labels = [];
		points.forEach(function(point, index) {
			const isLast = index === count - 1;
			const isCurrent = today && point.month === today.slice(0, 7);
			if (!isLast && !isCurrent && index !== 0 && index % step !== 0) return;
			if (!isLast && count - 1 - index < step && step > 1) return;
			// Few months make wide columns: every label sits under its bar. Many
			// months keep the outer labels inside the chart, like the daily axis.
			const classes = ["dss-tr-xlabel"];
			if (step === 1) classes.push("is-mid");
			else if (index === 0) classes.push("is-start");
			if (isCurrent) classes.push("is-today");
			labels.push(e("span", { key: point.month, className: classes.join(" "), style: { gridColumn: index + 1 } },
				monthShortLabel(point.month, today, multiYear, t)));
		});
	} else {
		labels = xLabels(points.map(function(point) { return point.date; }), today).map(function(label) {
			const text = label.kind === "today" ? t("nav.today") : label.kind === "month" ? monthLabel(Number(label.date.slice(5, 7)), t) : label.date.slice(5);
			const classes = ["dss-tr-xlabel"];
			if (label.index === 0) classes.push("is-start");
			if (label.kind === "today") classes.push("is-today");
			return e("span", { key: label.date, className: classes.join(" "), style: { gridColumn: label.index + 1 } }, text);
		});
	}

	const showAvg = activeBuckets >= 2 && top > 0;
	const legend = isToken
		? [
			e("span", { key: "cache", className: "dss-tr-legend-grp" }, e("i", { className: "dss-tr-sw is-cache" }), t("w.cacheHit")),
			e("span", { key: "unc", className: "dss-tr-legend-grp" }, e("i", { className: "dss-tr-sw is-unc" }), t("kpi.uncached")),
			e("span", { key: "out", className: "dss-tr-legend-grp" }, e("i", { className: "dss-tr-sw is-out" }), t("w.output"))
		]
		: [
			showAvg ? e("span", { key: "avg", className: "dss-tr-legend-grp" }, e("i", { className: "dss-tr-sw is-dash" }), t(isMonthly ? "tr.avgLineMonth" : "tr.avgLine")) : null,
			anyPartial ? e("span", { key: "partial", className: "dss-tr-legend-grp" }, e("i", { className: "dss-tr-sw is-part" }), t("tl.partial")) : null
		];

	return e("section", { className: "dss-tr-sec dss-tr-daily" },
		e("div", { className: "dss-tr-sec-head" },
			e("h3", null, title),
			e(InfoTip, { id: "dss-tr-daily-tip", label: t("tl.legendInfo"), text: t(isMonthly ? "tr.monthlyInfo" : "tr.dailyInfo") }),
			e("span", { className: "dss-tr-sec-note" }, ...note)
		),
		e("div", { className: "dss-tr-chart" },
			e("div", { className: "dss-tr-y", "aria-hidden": "true" },
				e("span", { className: "dss-tr-ytick is-top", style: { bottom: "100%" } }, isToken ? fmtTokens(top) : fmtAxisCost(top)),
				e("span", { className: "dss-tr-ytick", style: { bottom: "50%" } }, isToken ? fmtTokens(top / 2) : fmtAxisCost(top / 2)),
				e("span", { className: "dss-tr-ytick is-zero" }, isToken ? fmtTokens(0) : fmtAxisCost(0))
			),
			e("div", { className: "dss-tr-plot" },
				e("div", { className: "dss-tr-grid", "aria-hidden": "true" },
					e("i", { className: "dss-tr-gline", style: { bottom: "100%" } }),
					e("i", { className: "dss-tr-gline", style: { bottom: "50%" } }),
					e("i", { className: "dss-tr-gline is-base", style: { bottom: "0" } })
				),
				showAvg ? e("div", { className: "dss-tr-avg", "aria-hidden": "true", style: { bottom: (average / top * 100) + "%" } },
					e("span", { className: "dss-tr-avg-tag" }, t("tr.avgShort") + " " + averageBadge)
				) : null,
				e("div", {
					className: "dss-tr-bars" + (count >= 90 ? " is-dense" : ""),
					role: "group",
					"aria-label": t("tr.groupAria").replace("%s", title).replace("%s", scopeText),
					style: { "--n": count }
				}, columns)
			),
			e("div", { className: "dss-tr-x" + (count >= 90 ? " is-dense" : ""), "aria-hidden": "true", style: { "--n": count } }, labels)
		),
		legend.some(Boolean) ? e("div", { className: "dss-tr-legend" }, legend) : null
	);
}

function heatTip(point, t) {
	const rows = [
		[t("card.cost"), fmtCostSummary(point.cost, t)],
		[t("kpi.tokens"), fmtTokens(point.tokens)],
		[t("w.cacheHit"), point.input > 0 ? Math.round(point.cacheRead / point.input * 100) + "%" : "—"]
	];
	if (point.partial) rows.push([t("tl.partial"), fmtTokens(point.cost.unpricedTokens) + " " + t("kpi.tokens")]);
	return rows;
}

function Heatmap(props) {
	const { heat, today, metric, range, canOpen, onOpenDay, cellDate, setCellDate, t } = props;
	const isToken = metric === "token";
	const rangeFrom = range > 0 ? addDays(today, 1 - range) : null;
	const activeDates = heat.cells.filter(function(cell) { return cell.active; }).map(function(cell) { return cell.date; });
	// 默认停在今天；今天不活跃时停在最近的活跃日。切换指标或筛选后仍然活跃就保留。
	const fallback = activeDates.indexOf(today) >= 0 ? today : activeDates.length ? activeDates[activeDates.length - 1] : null;
	const selected = cellDate && activeDates.indexOf(cellDate) >= 0 ? cellDate : fallback;
	const cellRefs = useRef(new Map());
	const moveTo = function(date) {
		setCellDate(date);
		focusDate(cellRefs, date);
	};

	const months = heatMonths(heat.window).map(function(mark) {
		return e("span", {
			key: "m" + mark.column,
			className: "dss-tr-month" + (mark.column >= HEAT_WEEKS ? " is-end" : ""),
			style: { gridColumn: mark.column }
		}, monthLabel(mark.month, t));
	});

	const weekdayNames = t("w.weekdays").split(",");
	const dow = [1, 2, 3, 4, 5, 6, 7].map(function(row) {
		return e("span", { key: row }, row === 1 || row === 3 || row === 5 ? weekdayNames[row] : "");
	});

	const cells = heat.cells.map(function(cell) {
		const style = { gridColumn: cell.column, gridRow: cell.row };
		const inRange = !!rangeFrom && cell.date >= rangeFrom && cell.date <= today;
		const classes = "dss-tr-cell" + (cell.today ? " is-today" : "") + (inRange ? " is-in-range" : "");
		// 上方选中范围的外轮廓，只画挨着范围外的边。
		const edges = inRange ? rangeEdges(cell.date, rangeFrom, today) : "";
		const outline = edges ? e("span", { className: "dss-tr-in-range" + edges.split("").map(function(edge) { return " is-" + edge; }).join(""), "aria-hidden": "true" }) : null;
		const point = cell.active ? heat.points.get(cell.date) : null;
		if (!point) {
			return e("i", { key: cell.date, className: classes, "data-date": cell.date, "data-level": 0, "aria-hidden": "true", style }, outline);
		}
		const openable = canOpen(cell.date);
		const label = dayLabel(cell.date, t, true);
		const amount = isToken ? fmtTokens(point.tokens) : fmtCostSummary(point.cost, t);
		return e("button", {
			key: cell.date,
			type: "button",
			className: classes,
			"data-date": cell.date,
			"data-level": cell.level,
			"data-action": "tr-heat-day",
			"aria-label": openable ? t("tr.openDay").replace("%s", label + " " + amount) : label + " " + amount,
			"aria-disabled": openable ? undefined : "true",
			tabIndex: cell.date === selected ? 0 : -1,
			style,
			ref: function(node) { if (node) cellRefs.current.set(cell.date, node); else cellRefs.current.delete(cell.date); },
			onClick: openable ? function() { onOpenDay(cell.date); } : undefined,
			onKeyDown: function(ev) {
				rovingKeyDown(ev, {
					dates: activeDates,
					date: cell.date,
					moveTo,
					onOpen: function() { if (openable) onOpenDay(cell.date); },
					vertical: true
				});
			},
			...tipProps(function() { return tipRows(label, heatTip(point, t)); })
		}, outline);
	});

	// 右侧按星期合计，每行和左边网格的同一行对齐。
	const weekly = weekdayTotals(heat.cells, heat.values);
	const weekdayText = function(value) { return value > 0 ? (isToken ? fmtTokens(value) : fmtAxisCost(value)) : "—"; };
	const weekParts = weekly.rows.map(function(row) { return t("w.dayPrefix") + weekdayNames[row.row % 7] + " " + weekdayText(row.value); });
	const weekHead = e("span", { className: "dss-tr-heat-wk-h", "aria-hidden": "true" }, t("tr.weekday"));
	const week = e("div", {
		className: "dss-tr-heat-wk",
		role: "img",
		"aria-label": t("tr.weekdayAria").replace("%s", weekParts.join(t("tr.listSep")))
	},
		weekly.rows.map(function(row) {
			const width = weekly.max > 0 ? (row.value / weekly.max * 100).toFixed(1) + "%" : "0";
			return e("span", { key: row.row, className: "dss-tr-wk", "aria-hidden": "true" },
				e("i", { className: "dss-tr-wk-bar" }, e("b", { style: { width: row.value > 0 ? "max(2px, " + width + ")" : "0" } })),
				e("span", { className: "dss-tr-wk-v" }, weekdayText(row.value))
			);
		})
	);

	const stats = heat.stats;
	const note = t("tr.heatNote").replace("%s", t(isToken ? "tr.byToken" : "tr.byCost"));
	const currentEnd = stats.currentEnd === "today" ? t("tr.stat.today") : stats.currentEnd === "yesterday" ? t("tr.stat.yesterday") : null;

	return e("section", { className: "dss-tr-sec dss-tr-heat" },
		e("div", { className: "dss-tr-sec-head" },
			e("h3", null, t("tr.heat")),
			e(InfoTip, { id: "dss-tr-heat-tip", label: t("tl.legendInfo"), text: t("tr.heatInfo") }),
			e("span", { className: "dss-tr-sec-note" }, note)
		),
		e("div", { className: "dss-tr-heat-body" },
			e("div", { className: "dss-tr-heat-map" },
				e("div", { className: "dss-tr-heat-months", "aria-hidden": "true" }, months),
				weekHead,
				e("div", { className: "dss-tr-heat-dow", "aria-hidden": "true" }, dow),
				e("div", { className: "dss-tr-heat-grid", role: "group", "aria-label": t("tr.groupAria").replace("%s", t("tr.heat")).replace("%s", note) }, cells),
				week
			),
			e("dl", { className: "dss-tr-heat-stats" },
				e("div", { className: "dss-tr-stat" },
					e("dt", null, t("tr.stat.active")),
					e("dd", null, t("tl.activeValue").replace("%d", String(stats.active)).replace("%d", String(stats.total)))
				),
				e("div", { className: "dss-tr-stat" },
					e("dt", null, t("tr.stat.current")),
					e("dd", null, t("tl.days").replace("%d", String(stats.current)),
						currentEnd ? e("span", { className: "dss-tr-stat-sub" }, currentEnd) : null)
				),
				e("div", { className: "dss-tr-stat" },
					e("dt", null, t("tr.stat.longest")),
					e("dd", null, t("tl.days").replace("%d", String(stats.longest)),
						stats.longest > 0 && stats.longestStart && stats.longestEnd
							? e("span", { className: "dss-tr-stat-sub" }, rangeText([stats.longestStart, stats.longestEnd], today, t))
							: null)
				)
			)
		),
		e("div", { className: "dss-tr-legend" },
			e("span", { className: "dss-tr-legend-grp" },
				t("trends.less"),
				[0, 1, 2, 3, 4].map(function(level) { return e("i", { key: level, className: "dss-mx-lg", "data-level": level }); }),
				t("trends.more")
			),
			rangeFrom ? e("span", { className: "dss-tr-legend-grp" },
				e("i", { className: "dss-tr-sw is-range" }),
				t("tr.rangeMark").replace("%d", String(range))
			) : null
		)
	);
}

function DonutRing({ stops, activeKey, onHover, ringAria, center, isRow, othersCount, t }) {
	const arcs = useMemo(function() { return donutArcs(stops, 55, 2.5); }, [stops]);
	return e("div", { className: "dss-tr-ring-wrap" },
		e("div", {
			className: "dss-tr-ring",
			role: "img",
			"aria-label": ringAria,
			onMouseLeave: function() { if (onHover) onHover(null); }
		},
			e("svg", { className: "dss-tr-donut", viewBox: "0 0 132 132", "aria-hidden": "true" },
				e("circle", { cx: 66, cy: 66, r: 55, fill: "none", className: "dss-tr-donut-track" }),
				arcs.map(function(arc) {
					const matched = activeKey != null && (arc.key === activeKey || (arc.stop.keys && arc.stop.keys.indexOf(activeKey) >= 0));
					const dimmed = activeKey != null && !matched;
					const cls = "dss-tr-donut-seg" + (matched ? " is-hi" : "") + (dimmed ? " is-dim" : "");
					const stroke = arc.colorIndex == null ? "var(--dss-text-3)" : "var(--dss-p" + arc.colorIndex + ")";
					return e("circle", {
						key: arc.key,
						cx: 66,
						cy: 66,
						r: 55,
						fill: "none",
						className: cls,
						stroke: stroke,
						strokeDasharray: arc.dashArray,
						strokeDashoffset: arc.dashOffset,
						transform: "rotate(-90 66 66)",
						onMouseEnter: function() { if (onHover) onHover(arc.key); }
					});
				})
			),
			e("div", { className: "dss-tr-ring-hole" + (isRow ? " is-row" : "") },
				e("b", null, center[0]),
				e("span", null, center[1])
			)
		),
		othersCount > 0 ? e("p", { className: "dss-tr-ring-note" },
			e("i", { className: "dss-pdot is-other" }),
			t("tr.ringOther").replace("%d", String(othersCount))
		) : null
	);
}

function ModelScrollCard({ resetKey, rowCount, label, children }) {
	const portRef = useRef(null);
	useEffect(function() {
		const node = portRef.current;
		if (node) node.scrollTop = 0;
	}, [resetKey]);
	useEffect(function() {
		const node = portRef.current;
		if (!node) return undefined;
		const nativeState = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("container-type", "scroll-state");
		if (nativeState) return undefined;
		const sync = function() {
			const overflow = node.scrollHeight > node.clientHeight + 2;
			node.classList.toggle("is-scroll-top", overflow && node.scrollTop > 2);
			node.classList.toggle("is-scroll-bottom", overflow && node.scrollTop + node.clientHeight < node.scrollHeight - 2);
		};
		sync();
		node.addEventListener("scroll", sync, { passive: true });
		let ro = null;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(sync);
			ro.observe(node);
		}
		return function() {
			node.removeEventListener("scroll", sync);
			if (ro) ro.disconnect();
		};
	}, [resetKey, rowCount]);
	return e("div", { className: "dss-tr-mcard" },
		e("div", {
			ref: portRef,
			className: "dss-tr-mscroll",
			tabIndex: 0,
			"aria-label": label
		}, children)
	);
}

function ModelSection(props) {
	const { models, modelColors, visibleProjects, projectColors, metric, range, totals, sort, onSort, onSortNarrow, onOpenPricing, t } = props;
	const isToken = metric === "token";
	const isMonthly = range === RANGE_MONTH;
	const [dim, setDim] = useState("model");
	const list = useMemo(function() { return models || []; }, [models]);
	const shares = useMemo(function() { return modelShares(list, metric); }, [list, metric]);
	const rows = useMemo(function() { return sortModels(list, sort.key, sort.dir, metric); }, [list, sort.key, sort.dir, metric]);
	const stops = useMemo(function() { return ringStops(list, shares, modelColors); }, [list, shares, modelColors]);
	const byKey = useMemo(function() {
		const map = new Map();
		list.forEach(function(row) { map.set(row.key, row); });
		return map;
	}, [list]);
	const projData = useMemo(function() {
		return Array.isArray(visibleProjects) ? projectBreakdown(visibleProjects, null, metric) : null;
	}, [visibleProjects, metric]);
	const chanData = useMemo(function() {
		return channelBreakdown(list, metric);
	}, [list, metric]);
	// 鼠标或焦点所在的表格行或环图扇区；双向高亮并同步环图中心。
	const [ringKey, setRingKey] = useState(null);
	useEffect(function() { setRingKey(null); }, [dim, metric, range]);
	// 提前返回放在所有 hooks 之后：挂载期间 models 变成空时 hooks 数量不变。
	if (!list.length) return null;

	const rangeText = isMonthly ? t("tr.allMonths") : t("tr.recent").replace("%d", String(range));
	const hasProjects = !!(projData && projData.rows.length);
	const effectiveDim = dim === "project" && !hasProjects ? "model" : dim;
	const dimSwitch = e("div", { className: "dss-seg dss-tr-dim-seg", role: "group", "aria-label": t("tr.models") },
		e("button", {
			type: "button",
			className: effectiveDim === "model" ? "on" : "",
			"aria-pressed": effectiveDim === "model",
			"data-action": "tr-dim-model",
			onClick: function() { setDim("model"); }
		}, t("tr.dim.model")),
		hasProjects ? e("button", {
			type: "button",
			className: effectiveDim === "project" ? "on" : "",
			"aria-pressed": effectiveDim === "project",
			"data-action": "tr-dim-project",
			onClick: function() { setDim("project"); }
		}, t("tr.dim.project")) : null,
		e("button", {
			type: "button",
			className: effectiveDim === "channel" ? "on" : "",
			"aria-pressed": effectiveDim === "channel",
			"data-action": "tr-dim-channel",
			onClick: function() { setDim("channel"); }
		}, t("tr.dim.channel"))
	);

	if (effectiveDim === "project" && projData) {
		const pColors = new Map();
		projData.rows.forEach(function(row, idx) {
			const c = projectColors && projectColors.get(row.id);
			pColors.set(row.key, Number.isInteger(c) ? c : (idx < 8 ? idx : null));
		});
		const pShares = new Map(projData.rows.map(function(row) { return [row.key, row.share]; }));
		const pStops = ringStops(projData.rows, pShares, pColors);
		const pByKey = new Map(projData.rows.map(function(row) { return [row.key, row]; }));
		const activeProj = ringKey != null ? pByKey.get(ringKey) : null;
		const pCenter = activeProj
			? [fmtSharePct((activeProj.share || 0) * 100), activeProj.name]
			: [t("tr.projectCount").replace("%d", String(projData.rows.length)), rangeText];
		const pAriaParts = pStops.map(function(stop) {
			if (stop.colorIndex == null) return t("tr.other") + " " + fmtSharePct(stop.share * 100);
			const row = pByKey.get(stop.keys[0]);
			return (row ? row.name : "") + " " + fmtSharePct(stop.share * 100);
		});
		const pRingAria = t("tr.ringProjectAria").replace("%s", t(projData.metric === "token" ? "tr.ringToken" : "tr.ringCost")).replace("%s", pAriaParts.join(t("tr.listSep")));
		const pOthers = pStops.filter(function(stop) { return stop.colorIndex == null; });
		return e("section", { className: "dss-tr-sec dss-tr-models" },
			e("div", { className: "dss-tr-sec-head" },
				e("h3", null, t("tr.projects")),
				e("span", { className: "dss-tr-sec-note" }, rangeText + " · " + t(projData.metric === "token" ? "tr.shareByToken" : "tr.shareByCost")),
				dimSwitch
			),
			e("div", { className: "dss-tr-models-body" },
				e(DonutRing, {
					stops: pStops, activeKey: ringKey, onHover: setRingKey, ringAria: pRingAria,
					center: pCenter, isRow: !!activeProj, othersCount: pOthers.length ? pOthers[0].keys.length : 0, t
				}),
				e("div", { className: "dss-tr-mtable-wrap" },
					e(ModelScrollCard, { resetKey: "project|" + range + "|" + metric, rowCount: projData.rows.length, label: t("tr.projects") },
						e("table", { className: "dss-tr-mtable" },
							e("thead", null, e("tr", null,
								e("th", { scope: "col", className: "c-model" }, t("th.project")),
								e("th", { scope: "col", className: "c-sessions" }, t("th.sessions")),
								e("th", { scope: "col", className: "c-tokens" }, t("kpi.tokens")),
								e("th", { scope: "col", className: "c-hit" }, t("th.cacheHit")),
								e("th", { scope: "col", className: "c-cost" }, t("th.cost")),
								e("th", { scope: "col", className: "c-share" }, t("tr.col.share"))
							)),
							e("tbody", {
								onMouseLeave: function() { setRingKey(null); },
								onBlur: function(ev) { if (!ev.currentTarget.contains(ev.relatedTarget)) setRingKey(null); }
							}, projData.rows.map(function(row) {
								const dotColor = pColors.get(row.key);
								const hit = row.input > 0 ? Math.round((row.cacheRead || 0) / row.input * 100) + "%" : "—";
								const hi = ringKey === row.key;
								return e("tr", {
									key: row.key,
									className: "dss-tr-mrow" + (hi ? " is-hi" : ""),
									"data-project-key": row.key,
									onMouseEnter: function() { setRingKey(row.key); },
									onFocus: function() { setRingKey(row.key); }
								},
									e("td", { className: "c-model" },
										e("div", { className: "dss-tr-mname" },
											dotColor == null ? e("i", { className: "dss-pdot is-other" }) : e("i", { className: "dss-pdot", "data-color": String(dotColor) }),
											e("span", { title: row.name }, row.name)
										),
										row.path ? e("div", { className: "dss-cell-sub" }, row.path) : null
									),
									e("td", { className: "c-meta" }, fmtTokens(row.tokens) + " · " + hit),
									e("td", { className: "c-sessions" }, fmtN(row.sessions || 0)),
									e("td", { className: "c-tokens" }, fmtTokens(row.tokens)),
									e("td", { className: "c-hit" }, hit),
									e("td", { className: "c-cost" }, e("span", { className: "dss-cost-amt" }, e(CostText, { summary: row.costSummary, t }))),
									e("td", { className: "c-share" },
										e("div", { className: "dss-share" },
											e("span", { className: "dss-share-bar dss-tr-share" + (dotColor == null ? " is-other" : ""), "data-color": dotColor == null ? undefined : String(dotColor) }, e("i", { style: { width: (row.share * 100) + "%" } })),
											e("span", { className: "dss-share-pct" }, fmtSharePct(row.share * 100))
										)
									)
								);
							}))
						)
					)
				)
			)
		);
	}

	if (effectiveDim === "channel") {
		const cColors = new Map();
		chanData.rows.forEach(function(row, idx) {
			cColors.set(row.key, row.channelKind === "pending" ? null : (idx < 8 ? idx : null));
		});
		const cShares = new Map(chanData.rows.map(function(row) { return [row.key, row.share]; }));
		const cStops = ringStops(chanData.rows, cShares, cColors);
		const cByKey = new Map(chanData.rows.map(function(row) { return [row.key, row]; }));
		const channelLabel = function(row) {
			const prov = row.providerId && row.providerId !== "unknown" ? row.providerId : t("tr.providerUnknown");
			return prov + " · " + t("tr.channel." + row.channelKind);
		};
		const activeChan = ringKey != null ? cByKey.get(ringKey) : null;
		const cCenter = activeChan
			? [fmtSharePct((activeChan.share || 0) * 100), channelLabel(activeChan)]
			: [t("tr.channelCount").replace("%d", String(chanData.rows.length)), rangeText];
		const cAriaParts = cStops.map(function(stop) {
			if (stop.colorIndex == null) return t("tr.other") + " " + fmtSharePct(stop.share * 100);
			const row = cByKey.get(stop.keys[0]);
			return (row ? channelLabel(row) : "") + " " + fmtSharePct(stop.share * 100);
		});
		const cRingAria = t("tr.ringChannelAria").replace("%s", t(chanData.metric === "token" ? "tr.ringToken" : "tr.ringCost")).replace("%s", cAriaParts.join(t("tr.listSep")));
		return e("section", { className: "dss-tr-sec dss-tr-models" },
			e("div", { className: "dss-tr-sec-head" },
				e("h3", null, t("tr.channels")),
				e("span", { className: "dss-tr-sec-note" }, rangeText + " · " + t(chanData.metric === "token" ? "tr.shareByToken" : "tr.shareByCost")),
				dimSwitch
			),
			chanData.subscriptionTokens > 0 && chanData.totalTokens > 0 ? e("div", { className: "dss-tr-ch-strip" },
				e("div", { className: "dss-tr-ch-bar", "aria-hidden": "true" },
					chanData.apiTokens > 0 ? e("i", { className: "dss-tr-ch-seg is-api", style: { flexGrow: chanData.apiTokens } }) : null,
					e("i", { className: "dss-tr-ch-seg is-sub", style: { flexGrow: chanData.subscriptionTokens } }),
					chanData.pendingTokens > 0 ? e("i", { className: "dss-tr-ch-seg is-pend", style: { flexGrow: chanData.pendingTokens } }) : null
				),
				e("span", { className: "dss-tr-ch-note" },
					t("tr.channel.subNote")
						.replace("%s", fmtSharePct(chanData.subscriptionShare * 100))
						.replace("%s", fmtTokens(chanData.subscriptionTokens))
				)
			) : null,
			e("div", { className: "dss-tr-models-body" },
				e(DonutRing, {
					stops: cStops, activeKey: ringKey, onHover: setRingKey, ringAria: cRingAria,
					center: cCenter, isRow: !!activeChan, othersCount: 0, t
				}),
				e("div", { className: "dss-tr-mtable-wrap" },
					e(ModelScrollCard, { resetKey: "channel|" + range + "|" + metric, rowCount: chanData.rows.length, label: t("tr.channels") },
						e("table", { className: "dss-tr-mtable" },
							e("thead", null, e("tr", null,
								e("th", { scope: "col", className: "c-model" }, t("tr.col.channel")),
								e("th", { scope: "col", className: "c-sessions" }, t("th.sessions")),
								e("th", { scope: "col", className: "c-tokens" }, t("kpi.tokens")),
								e("th", { scope: "col", className: "c-hit" }, t("th.cacheHit")),
								e("th", { scope: "col", className: "c-cost" }, t("th.cost")),
								e("th", { scope: "col", className: "c-share" }, t("tr.col.share"))
							)),
							e("tbody", {
								onMouseLeave: function() { setRingKey(null); },
								onBlur: function(ev) { if (!ev.currentTarget.contains(ev.relatedTarget)) setRingKey(null); }
							}, chanData.rows.map(function(row) {
								const dotColor = cColors.get(row.key);
								const hit = row.input > 0 ? Math.round((row.cacheRead || 0) / row.input * 100) + "%" : "—";
								const hi = ringKey === row.key;
								const prov = row.providerId && row.providerId !== "unknown" ? row.providerId : t("tr.providerUnknown");
								return e("tr", {
									key: row.key,
									className: "dss-tr-mrow" + (hi ? " is-hi" : ""),
									"data-channel-key": row.key.replace(/\u0000/g, "|"),
									onMouseEnter: function() { setRingKey(row.key); },
									onFocus: function() { setRingKey(row.key); }
								},
									e("td", { className: "c-model" },
										e("div", { className: "dss-tr-mname" },
											dotColor == null ? e("i", { className: "dss-pdot is-other" }) : e("i", { className: "dss-pdot", "data-color": String(dotColor) }),
											e("span", null, prov)
										),
										e("div", { className: "dss-cell-sub" }, t("tr.channel." + row.channelKind) + " · " + t("tr.modelCount").replace("%d", String(row.modelCount)))
									),
									e("td", { className: "c-meta" }, t("tr.channel." + row.channelKind) + " · " + fmtTokens(row.tokens)),
									e("td", { className: "c-sessions" }, fmtN(row.sessions || 0)),
									e("td", { className: "c-tokens" }, fmtTokens(row.tokens)),
									e("td", { className: "c-hit" }, hit),
									e("td", { className: "c-cost" }, e("span", { className: "dss-cost-amt" }, e(CostText, { summary: row.costSummary, t }))),
									e("td", { className: "c-share" },
										e("div", { className: "dss-share" },
											e("span", { className: "dss-share-bar dss-tr-share" + (dotColor == null ? " is-other" : ""), "data-color": dotColor == null ? undefined : String(dotColor) }, e("i", { style: { width: (row.share * 100) + "%" } })),
											e("span", { className: "dss-share-pct" }, fmtSharePct(row.share * 100))
										)
									)
								);
							}))
						)
					)
				)
			)
		);
	}

	const total = isToken ? totals.tokens : amountOf(totals.cost);
	const others = stops.filter(function(stop) { return stop.colorIndex == null; });
	const otherStop = others.length ? others[0] : null;
	const ringRow = ringKey != null && ringKey !== "__other__" ? byKey.get(ringKey) : null;
	const center = ringRow
		? [fmtSharePct((shares.get(ringRow.key) || 0) * 100), modelNameOnly(ringRow)]
		: ringKey === "__other__" && otherStop
			? [fmtSharePct(otherStop.share * 100), t("tr.other")]
			: [t("tr.modelCount").replace("%d", String(list.length)), rangeText];
	const ringParts = stops.map(function(stop) {
		if (stop.colorIndex == null) return t("tr.other") + " " + fmtSharePct(stop.share * 100);
		const row = byKey.get(stop.keys[0]);
		return modelNameOnly(row) + " " + fmtSharePct(stop.share * 100);
	});
	const ringAria = t("tr.ringAria").replace("%s", t(isToken ? "tr.ringToken" : "tr.ringCost")).replace("%s", ringParts.join(t("tr.listSep")));

	const columns = [
		{ key: "name", label: t("tr.col.model"), cls: "c-model" },
		{ key: "sessions", label: t("th.sessions"), cls: "c-sessions" },
		{ key: "tokens", label: t("kpi.tokens"), cls: "c-tokens" },
		{ key: "hit", label: t("th.cacheHit"), cls: "c-hit" },
		{ key: "cost", label: t("th.cost"), cls: "c-cost" },
		{ key: "share", label: t("tr.col.share"), cls: "c-share", sortable: false }
	];
	const head = e("thead", null, e("tr", null, columns.map(function(column) {
		const active = column.sortable !== false && sort.key === column.key;
		return e("th", {
			key: column.key,
			scope: "col",
			className: column.cls || "",
			"aria-sort": active ? (sort.dir < 0 ? "descending" : "ascending") : undefined
		}, column.sortable === false ? column.label : e("button", {
			type: "button",
			className: "dss-sort-btn" + (active ? " on" : ""),
			"data-action": "tr-sort",
			"data-key": column.key,
			onClick: function() { onSort(column.key); }
		}, column.label, active ? e("span", { className: "dss-sort-arr", "aria-hidden": "true" }, sort.dir < 0 ? "↓" : "↑") : null));
	})));

	const body = e("tbody", {
		onMouseLeave: function() { setRingKey(null); },
		onBlur: function(ev) { if (!ev.currentTarget.contains(ev.relatedTarget)) setRingKey(null); }
	}, rows.map(function(row) {
		const color = modelColors.get(row.key);
		const dotColor = Number.isInteger(color) ? color : null;
		const tokens = (row.input || 0) + (row.output || 0);
		const hit = row.input > 0 ? Math.round((row.cacheRead || 0) / row.input * 100) + "%" : "—";
		const share = shares.get(row.key) || 0;
		const providerText = row.providerId && row.providerId !== "unknown" ? row.providerId : t("tr.providerUnknown");
		const accountSuffix = row.accountType && row.accountType !== "api" ? " · " + row.accountType : "";
		const unpriced = row.costSummary && row.costSummary.unpricedTokens > 0 ? row.costSummary.unpricedTokens : 0;
		const meta = providerText + " · " + t("th.sessions") + " " + fmtN(row.sessions || 0) + " · " + fmtTokens(tokens) + " · " + t("kpi.hit") + " " + hit;
		const costText = fmtCostSummary(row.costSummary, t);
		// 完全未计价：只留 chip，不再重复写"待计价"。
		const chipOnly = unpriced > 0 && costText === t("pricing.pending");
		const dot = dotColor == null
			? e("i", { className: "dss-pdot is-other" })
			: e("i", { className: "dss-pdot", "data-color": String(dotColor) });
		const isHi = ringKey === row.key || (ringKey === "__other__" && dotColor == null);
		return e("tr", {
			key: row.key,
			className: "dss-tr-mrow" + (isHi ? " is-hi" : ""),
			"data-model-key": String(row.key).replace(/\u0000/g, "|"),
			onMouseEnter: function() { setRingKey(row.key); },
			onFocus: function() { setRingKey(row.key); }
		},
			e("td", { className: "c-model" },
				e("div", { className: "dss-tr-mname" }, dot, e("span", { title: row.displayName || modelDisplayName(row) }, modelNameOnly(row))),
				e("div", { className: "dss-cell-sub" }, providerText + accountSuffix)
			),
			e("td", { className: "c-meta" }, meta),
			e("td", { className: "c-sessions" }, fmtN(row.sessions || 0)),
			e("td", { className: "c-tokens" },
				fmtTokens(tokens),
				e("div", { className: "dss-cell-sub" }, t("w.input") + " " + fmtTokens(row.input || 0) + " · " + t("w.output") + " " + fmtTokens(row.output || 0))
			),
			e("td", { className: "c-hit" }, hit),
			e("td", { className: "c-cost" },
				e("div", { className: "dss-cost-line" },
					unpriced > 0 ? e(PendingChip, {
						key: "pending",
						compact: true,
						label: t("tr.pendingShort"),
						focus: { provider: row.providerId, model: row.modelRaw, tokens: unpriced },
						onOpen: onOpenPricing
					}) : null,
					chipOnly ? null : e("span", { className: "dss-cost-amt" }, e(CostText, { summary: row.costSummary, t, mark: !(unpriced > 0) }))
				)
			),
			e("td", { className: "c-share" },
				e("div", { className: "dss-share" },
					e("span", {
						className: "dss-share-bar dss-tr-share" + (dotColor == null ? " is-other" : ""),
						"data-color": dotColor == null ? undefined : String(dotColor)
					}, e("i", { style: { width: (share * 100) + "%" } })),
					e("span", { className: "dss-share-pct" }, fmtSharePct(share * 100))
				)
			)
		);
	}));

	return e("section", { className: "dss-tr-sec dss-tr-models" },
		e("div", { className: "dss-tr-sec-head" },
			e("h3", null, t("tr.models")),
			e("span", { className: "dss-tr-sec-note" }, rangeText + " · " + t(isToken ? "tr.shareByToken" : "tr.shareByCost")),
			dimSwitch
		),
		e("div", { className: "dss-tr-models-body" },
			e(DonutRing, {
				stops: total > 0 ? stops : [],
				activeKey: ringKey,
				onHover: setRingKey,
				ringAria,
				center,
				isRow: !!(ringRow || (ringKey === "__other__" && otherStop)),
				othersCount: otherStop ? otherStop.keys.length : 0,
				t
			}),
			e("div", { className: "dss-tr-mtable-wrap" },
				e("select", {
					className: "dss-sort-narrow",
					"data-action": "tr-sort-narrow",
					"aria-label": t("table.sort"),
					value: sort.key,
					onChange: function(ev) { onSortNarrow(ev.target.value); }
				}, columns.filter(function(column) { return column.sortable !== false; }).map(function(column) {
					return e("option", { key: column.key, value: column.key }, column.label);
				})),
				e(ModelScrollCard, {
					resetKey: "model|" + range + "|" + metric + "|" + sort.key + "|" + sort.dir,
					rowCount: rows.length,
					label: t("tr.tableLabel").replace("%s", rangeText)
				},
					e("table", { className: "dss-tr-mtable" },
						e("caption", { className: "dss-sr" }, t("tr.tableLabel").replace("%s", rangeText)),
						head,
						body
					)
				)
			)
		)
	);
}

// The range's five costliest sessions (most tokens on the Token metric). The
// title opens the conversation; the share is of the range total.
function TopSessions(props) {
	const { top, metric, range, totals, colorIndexes, onOpenSession, t } = props;
	if (!top || !top.rows.length) return null;
	const isToken = metric === "token";
	const value = function(row) { return isToken ? row.tokens : row.amount; };
	const total = isToken ? totals.tokens : amountOf(totals.cost);
	const shareOf = function(amount) { return total > 0 ? Math.min(1, amount / total) : 0; };
	const isMonthly = range === RANGE_MONTH;
	const rangeText = isMonthly ? t("tr.allMonths") : t("tr.recent").replace("%d", String(range));
	const heading = t(isToken ? "tr.topToken" : "tr.topCost");
	let note = t("tr.topCount").replace("%s", rangeText).replace("%d", fmtN(top.count));
	if (top.count > top.rows.length) {
		const topShare = shareOf(top.rows.reduce(function(sum, row) { return sum + value(row); }, 0));
		note += " · " + t("tr.topShare").replace("%d", String(top.rows.length)).replace("%s", fmtSharePct(topShare * 100));
	}
	const columns = [
		{ key: "session", label: t("tr.col.session"), cls: "c-model" },
		{ key: "model", label: t("sess.model"), cls: "c-smodel" },
		{ key: "dur", label: t("sess.duration"), cls: "c-dur" },
		{ key: "tokens", label: t("kpi.tokens"), cls: "c-tokens" },
		{ key: "cost", label: t("th.cost"), cls: "c-cost" },
		{ key: "share", label: isMonthly ? t("tr.col.shareAll") : t("tr.col.shareRange").replace("%d", String(range)), cls: "c-share" }
	];
	const body = e("tbody", null, top.rows.map(function(row) {
		const session = row.session;
		const title = session.title || t("w.untitled");
		const projectName = row.project.name || row.project.id;
		const color = colorIndexes && colorIndexes.get(row.project.id);
		const model = modelNameOnly(session);
		const share = shareOf(value(row));
		const day = row.date ? dayLabel(row.date, t, false) : "—";
		const titleNode = onOpenSession ? e("button", {
			type: "button",
			className: "dss-tr-top-title",
			"data-action": "tr-open-session",
			title: t("openSession") + ": " + title,
			"aria-label": t("openSession") + ": " + title,
			onClick: function() { onOpenSession(session); }
		}, title) : e("span", { title }, title);
		return e("tr", { key: session.id, className: "dss-tr-srow", "data-session-id": session.id },
			e("td", { className: "c-model" },
				e("div", { className: "dss-tr-mname" },
					e("i", { className: "dss-pdot", "data-color": Number.isInteger(color) ? String(color) : undefined }),
					titleNode
				),
				e("div", { className: "dss-cell-sub" }, projectName + " · " + day)
			),
			e("td", { className: "c-meta" }, [projectName, row.date ? row.date.slice(5) : "—", fmtTokens(row.tokens)].join(" · ")),
			e("td", { className: "c-smodel", title: model }, model),
			e("td", { className: "c-dur" }, fmtDuration(sessionActiveMs(session))),
			e("td", { className: "c-tokens" }, fmtTokens(row.tokens)),
			e("td", { className: "c-cost" },
				e("div", { className: "dss-cost-line" }, e("span", { className: "dss-cost-amt" }, e(CostText, { summary: row.cost, t })))
			),
			e("td", { className: "c-share" },
				e("div", { className: "dss-share" },
					e("span", { className: "dss-share-bar" }, e("i", { style: { width: (share * 100) + "%" } })),
					e("span", { className: "dss-share-pct" }, fmtSharePct(share * 100))
				)
			)
		);
	}));
	return e("section", { className: "dss-tr-sec dss-tr-top" },
		e("div", { className: "dss-tr-sec-head" },
			e("h3", null, heading),
			e("span", { className: "dss-tr-sec-note" }, note)
		),
		e("div", { className: "dss-tr-mtable-wrap" },
			e("table", { className: "dss-tr-mtable dss-tr-toptable" },
				e("caption", { className: "dss-sr" }, heading + t("tr.listSep") + rangeText),
				e("thead", null, e("tr", null, columns.map(function(column) {
					return e("th", { key: column.key, scope: "col", className: column.cls }, column.label);
				}))),
				body
			)
		)
	);
}

function TrendsView(props) {
	const t = props.t;
	const today = props.today;
	const prefs = Object.assign({ range: 30, metric: "cost" }, props.prefs);
	const range = prefs.range;
	const metric = prefs.metric;
	const projects = props.projects || [];
	const rangeProjects = props.rangeProjects || [];
	const hidden = Object.assign(Object.create(null), props.hidden || {});
	const hiddenKey = props.hiddenKey || "";
	const [barDate, setBarDate] = useState(null);
	const [cellDate, setCellDate] = useState(null);
	const [sortState, setSortState] = useState(function() {
		const initial = defaultModelSort(metric);
		return { key: initial.key, dir: initial.dir };
	});
	// 指标一变就回到新指标的默认排序。渲染时调整状态，既不用 effect 补一帧，
	// 也不会把上一次停留在同一指标时选的排序又捡回来。
	const [sortMetric, setSortMetric] = useState(metric);
	if (sortMetric !== metric) {
		setSortMetric(metric);
		const next = defaultModelSort(metric);
		setSortState({ key: next.key, dir: next.dir });
	}
	const sort = sortState;
	const changeSort = function(key) {
		setSortState(function(current) {
			return { key: key, dir: current.key === key ? -current.dir : defaultSortDir(key) };
		});
	};
	const changeSortNarrow = function(key) {
		setSortState({ key: key, dir: defaultSortDir(key) });
	};

	const visibleSessions = useMemo(function() {
		const sessions = [];
		projects.forEach(function(project) {
			if (!project || hidden[project.id]) return;
			(project.sessions || []).forEach(function(session) { sessions.push(session); });
		});
		return sessions;
	}, [projects, hiddenKey]);
	const isMonthly = range === RANGE_MONTH;
	const byDay = useMemo(function() { return sessionDayTokens(visibleSessions); }, [visibleSessions]);
	const dayCosts = useMemo(function() { return dayCostSummaries(projects, hidden); }, [projects, hiddenKey]);
	const monthlyPoints = useMemo(function() {
		return isMonthly ? monthPoints(byDay, dayCosts, today) : [];
	}, [isMonthly, byDay, dayCosts, today]);
	const points = useMemo(function() {
		return isMonthly ? monthlyPoints : dayPoints(rangeDates(today, range), byDay, dayCosts);
	}, [isMonthly, monthlyPoints, today, range, byDay, dayCosts]);
	const previousPoints = useMemo(function() {
		return isMonthly ? [] : dayPoints(previousDates(today, range), byDay, dayCosts);
	}, [isMonthly, today, range, byDay, dayCosts]);
	const totals = useMemo(function() {
		return isMonthly ? monthRangeTotals(monthlyPoints) : rangeTotals(points);
	}, [isMonthly, monthlyPoints, points]);
	const previous = useMemo(function() { return isMonthly ? null : rangeTotals(previousPoints); }, [isMonthly, previousPoints]);
	const effectiveRangeProjects = useMemo(function() {
		if (!isMonthly || !monthlyPoints.length) return rangeProjects;
		return applyMonthRange(rangeProjects, monthlyPoints[0].month, monthlyPoints[monthlyPoints.length - 1].month);
	}, [isMonthly, monthlyPoints, rangeProjects]);
	const rangeSessions = useMemo(function() {
		const sessions = [];
		effectiveRangeProjects.forEach(function(project) {
			if (!project || hidden[project.id]) return;
			(project.sessions || []).forEach(function(session) { sessions.push(session); });
		});
		return sessions;
	}, [effectiveRangeProjects, hiddenKey]);
	const saving = useMemo(function() {
		return isMonthly ? cacheSavings(rangeSessions) : cacheSavings(visibleSessions, rangeDates(today, range));
	}, [isMonthly, rangeSessions, visibleSessions, today, range]);
	const models = useMemo(function() { return modelAgg(rangeSessions); }, [rangeSessions]);
	const top = useMemo(function() { return topSessions(effectiveRangeProjects, hidden, metric); }, [effectiveRangeProjects, hiddenKey, metric]);
	// 颜色只按全部历史排序，不看筛选和范围：同一个模型换视图不换色。
	const allModels = useMemo(function() {
		const sessions = [];
		projects.forEach(function(project) {
			if (!project) return;
			(project.sessions || []).forEach(function(session) { sessions.push(session); });
		});
		return modelAgg(sessions);
	}, [projects]);
	const modelColors = useMemo(function() { return modelColorIndexes(allModels); }, [allModels]);
	const rangeWithToken = useMemo(function() { return effectiveRangeProjects.filter(hasTokenUsage); }, [effectiveRangeProjects]);
	const visibleRange = useMemo(function() { return rangeWithToken.filter(function(project) { return !hidden[project.id]; }); }, [rangeWithToken, hiddenKey]);
	const pending = useMemo(function() { return pendingFocus(visibleRange); }, [visibleRange]);
	const anyHistory = useMemo(function() { return projects.some(hasTokenUsage); }, [projects]);
	const canOpen = function(date) { return (props.dates || []).indexOf(date) >= 0; };
	const canOpenMonth = function(ym) {
		if (typeof props.onOpenMonth !== "function") return false;
		if (Array.isArray(props.months)) return props.months.indexOf(ym) >= 0;
		return (props.dates || []).some(function(d) { return String(d).slice(0, 7) === ym; });
	};

	// 热力图固定近 26 周，只跟随筛选和指标，不跟随范围。
	const heat = useMemo(function() {
		const win = heatWindow(today);
		const windowPoints = dayPoints(win.dates, byDay, dayCosts);
		const values = new Map();
		const pointsByDate = new Map();
		const activeSet = new Set();
		windowPoints.forEach(function(point) {
			values.set(point.date, { value: metricValue(point, metric), active: point.active });
			pointsByDate.set(point.date, point);
			if (point.active) activeSet.add(point.date);
		});
		return {
			window: win,
			points: pointsByDate,
			values,
			cells: heatCells(win, values, today),
			stats: streaks(activeSet, win, today)
		};
	}, [byDay, dayCosts, today, metric]);

	if (!anyHistory) return e("div", { className: "dss-tr" }, e("p", { className: "dss-empty" }, t("empty")));

	const tools = e(TrendsTools, {
		prefs, setPrefs: props.setPrefs, today, rangeProjects, monthlyPoints, hidden,
		onToggle: props.onToggle, onShowAll: props.onShowAll, colorIndexes: props.colorIndexes, t
	});

	if (rangeWithToken.length && !visibleRange.length) {
		return e("div", { className: "dss-tr" }, tools,
			e("div", { className: "dss-tr-empty", role: "status" },
				e("p", null, t("filter.allHidden")),
				e("button", { type: "button", className: "dss-tool-btn", "data-action": "tr-show-all", onClick: props.onShowAll }, t("filter.showAll"))
			)
		);
	}

	if (!isMonthly && totals.activeDays === 0) {
		// 存在更大的、有 Token 的范围时，给一个直接切换的入口。
		const nextRange = RANGES.filter(function(n) { return n > range; }).find(function(n) {
			return rangeTotals(dayPoints(rangeDates(today, n), byDay, dayCosts)).activeDays > 0;
		});
		return e("div", { className: "dss-tr" }, tools,
			e("div", { className: "dss-tr-empty", role: "status" },
				e("p", null, t("tr.emptyRange").replace("%d", String(range))),
				nextRange ? e("button", {
					type: "button",
					className: "dss-tool-btn",
					"data-action": "tr-empty-range",
					onClick: function() { props.setPrefs({ range: nextRange }); }
				}, t("tr.viewRange").replace("%d", String(nextRange))) : null
			),
			e(Heatmap, { heat, today, metric, range, canOpen, onOpenDay: props.onOpenDay, cellDate, setCellDate, t })
		);
	}

	return e("div", { className: "dss-tr" },
		tools,
		e(TrendsKpis, {
			totals, previous, range, activeDays: totals.activeDays, models, metric,
			pending, saving, onOpenPricing: props.onOpenPricing, t
		}),
		e(DailyChart, {
			points, totals, metric, today, barDate, setBarDate,
			monthly: isMonthly,
			onOpenDay: isMonthly ? props.onOpenMonth : props.onOpenDay,
			canOpen: isMonthly ? canOpenMonth : canOpen,
			t
		}),
		e(Heatmap, { heat, today, metric, range: isMonthly ? 0 : range, canOpen, onOpenDay: props.onOpenDay, cellDate, setCellDate, t }),
		// 没有模型时整节不挂载，ModelSection 的 hooks 也就不会从有到无。
		models.length ? e(ModelSection, {
			models, modelColors, visibleProjects: visibleRange, projectColors: props.colorIndexes,
			metric, range, totals, sort,
			onSort: changeSort, onSortNarrow: changeSortNarrow,
			onOpenPricing: props.onOpenPricing, t
		}) : null,
		e(TopSessions, { top, metric, range, totals, colorIndexes: props.colorIndexes, onOpenSession: props.onOpenSession, t })
	);
}

module.exports = { TrendsView, TrendsTools, TrendsKpis, DailyChart, Heatmap, ModelSection, TopSessions };
