// 开发时间线: TimelineDay and TimelineRange as shipped in 0.5.4, plus item 5 (DeepSeek 高峰价时段) and item 1 (按月 = 当月的日期矩阵).
(function () {
  var D = PV.data, m = PV.m, esc = PV.esc, MIN = 60000;
  var pct = function (slot) { return (slot / 48 * 100).toFixed(3) + "%"; };
  var PEAK_TIP = "DeepSeek 工作日 09:00–12:00、14:00–18:00 按高峰价计费，是其他时段的 2 倍；周末和法定节假日全天按平时价。";
  function runs(sl) {
    var out = [], i = 0;
    while (i < 48) {
      if (!(sl[i] > 0)) { i++; continue; }
      var j = i; while (j + 1 < 48 && sl[j + 1] > 0) j++;
      var segs = [], total = 0;
      for (var x = i; x <= j; x++) { total += sl[x] * 5 * MIN; segs.push((0.3 + 0.7 * Math.min(1, sl[x] / 6)).toFixed(2)); }
      out.push({ from: i, to: j + 1, total: total, segs: segs }); i = j + 1;
    }
    return out;
  }
  function track(sl, color, thin) {
    return '<div class="dss-tl-track">' + runs(sl).map(function (r) {
      return '<button type="button" class="dss-tl-run' + (thin ? " is-thin" : "") + '" data-color="' + color + '" data-pv="slot" data-v="' + r.from + '" style="left:' + pct(r.from) + ";width:" + pct(r.to - r.from) +
        '" title="' + PV.clock(r.from) + "–" + PV.clock(r.to) + " · " + PV.dur(r.total) + '">' + r.segs.map(function (o) { return '<i style="--o:' + o + '"></i>'; }).join("") + "</button>";
    }).join("") + "</div>";
  }
  function lane(p) {
    var open = !!PV.state.lanes[p.id];
    var head = '<div class="dss-tl-row dss-tl-lane' + (open ? " is-open" : "") + '"><div class="dss-tl-lab">' +
      '<button type="button" class="dss-tl-chev" data-pv="lane" data-v="' + p.id + '" aria-expanded="' + open + '">' + PV.icon.chevron + "</button>" +
      '<i class="dss-pdot" data-color="' + p.color + '"></i><span class="dss-tl-name" title="' + esc(p.name) + '">' + esc(p.name) + "</span>" +
      '<span class="dss-tl-count">' + p.main + " 会话</span></div>" + track(p.lane, p.color) + '<div class="dss-tl-tot">' + PV.dur(p.dev) + "</div></div>";
    if (!open) return head;
    var list = p.sessions.slice().sort(function (a, b) { return b.end - a.end; }).concat(p.subs || []);
    return head + list.map(function (s, j) {
      return '<div class="dss-tl-row dss-tl-sess' + (s.subagent ? " is-sub" : "") + (j === list.length - 1 ? " is-last" : "") + '"><div class="dss-tl-lab">' +
        '<button type="button" class="dss-tl-sess-link" data-pv="open-session">' + (s.subagent ? '<span class="dss-tag">子对话</span>' : "") + '<span class="dss-tl-name">' + esc(s.title) + "</span></button></div>" +
        track(s.slots, p.color, true) + '<div class="dss-tl-tot">' + PV.dur(s.dev) + "</div></div>";
    }).join("");
  }
  function day() {
    var after = PV.after();
    var lanes = D.projects.slice().sort(function (a, b) { return b.dev - a.dev; });
    var maxCost = Math.max.apply(null, D.slotCost), peak = D.slotCost.indexOf(maxCost);
    var share = D.peakCost / D.dayCost * 100;
    var peakSum = after ? '<span' + m(5) + ">高峰价时段<b>" + PV.cny(D.peakCost) + " · " + Math.round(share) + "%</b></span>" +
      PV.info("高峰价说明", PEAK_TIP + "今天这部分用量放到其他时段约少花 " + PV.cny(D.peakCost / 2) + "。") : "";
    var top = '<div class="dss-tl-top"><div class="dss-tl-sum"><span>开发时长<b>' + PV.dur(D.dayDev) + "</b></span><span>活跃时段<b>" + PV.clock(D.dayFirst) + "–" + PV.clock(D.dayLast + 1) + "</b></span>" + peakSum + "</div>" +
      '<div class="dss-tl-ctl"><div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">时间轴</span><div class="dss-seg"><button type="button" class="on">活跃时段</button><button type="button">全天</button></div></div>' +
      '<div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">柱图</span><div class="dss-seg"><button type="button" class="on">费用</button><button type="button">Token</button></div></div></div></div>';
    var bands = after ? D.peakRuns.map(function (r, i) {
      return '<span class="pv-pk-band" style="left:' + pct(r[0]) + ";width:" + pct(r[1] - r[0]) + '"' + (i === 0 ? m(5, true) : "") + "></span>";
    }).join("") : "";
    var lines = '<div class="dss-tl-lines" aria-hidden="true">' + bands + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h) {
      return '<i class="dss-tl-grid-line' + (h % 6 === 0 ? " is-major" : "") + '" style="left:' + pct(h * 2) + '"></i>';
    }).join("") + "</div>";
    var axis = '<div class="dss-tl-row dss-tl-axis" aria-hidden="true"><div></div><div class="dss-tl-track">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h, i) {
      return '<span class="dss-tl-tick' + (h === 0 ? " is-first" : h === 24 ? " is-last" : "") + (i % 2 ? " is-odd" : "") + '" style="left:' + pct(h * 2) + '">' + PV.pad(h) + ":00</span>";
    }).join("") + "</div><div></div></div>";
    var bars = D.slotCost.map(function (v, s) {
      if (!(v > 0)) return "";
      var title = PV.clock(s) + "–" + PV.clock(s + 1) + " · " + PV.cny(v) + (D.slotPartial[s] ? "*" : "") + (after && D.isPeak(s) ? " · 高峰价" : "");
      return '<button type="button" class="dss-tl-bar' + (D.slotPartial[s] ? " is-partial" : "") + '" data-pv="slot" data-v="' + s + '" style="left:calc(' + pct(s) + " + 1px);width:calc(" + pct(1) + " - 2px);height:" +
        Math.max(3, v / maxCost * 100).toFixed(1) + '%" title="' + title + '"></button>';
    }).join("");
    var hist = '<div class="dss-tl-row dss-tl-hist"><div class="dss-tl-hist-lab"><span>当天费用</span><b class="dss-tl-hist-total">' + PV.cny(D.dayCost) +
      PV.tip("*", "部分用量还没有价格，没算进这个金额", "", "dss-cost-mark") + "</b></div>" +
      '<div class="dss-tl-track"><i class="dss-tl-ref" aria-hidden="true"></i>' + bars + '</div><div class="dss-tl-peak"><span>峰值 ' + PV.clock(peak) + "</span><b>" + PV.cny(maxCost) + "</b></div></div>";
    var scale = '<span class="dss-tl-scale"><span>活跃比例</span>' + [0.3, 0.53, 0.77, 1].map(function (o) { return '<i class="dss-tl-sw" style="--o:' + o + '"></i>'; }).join("") + "<span>满 30 分钟</span></span>";
    var pkKey = after ? '<span class="pv-pk-key"' + m(5) + '><i class="pv-pk-sw"></i>DeepSeek 高峰价</span>' : "";
    var legend = '<div class="dss-tl-legend">' + scale + pkKey + PV.info("图例说明", "每节色条、每根柱 = 半小时。点色条或柱子查看这半小时的明细。") + "</div>";
    return '<div class="dss-tl" data-mode="day">' + top + '<div class="dss-tl-day">' + lines + axis + hist + lanes.map(lane).join("") + "</div>" + legend + "</div>";
  }
  PV.views = PV.views || {};
  PV.extras = PV.extras || {};
  PV.views.timeline = function () { var mode = PV.mode(); return PV.tools() + (mode === "day" ? day() : range(mode)); };
  var WD = ["日", "一", "二", "三", "四", "五", "六"];
  function weekOf(idx) { return Math.floor((idx + 3) / 7); } // epoch day 0 is a Thursday; +3 makes weeks start on Monday
  function streakIn(rows, fromIdx, toIdx) {
    var by = {}; rows.forEach(function (d) { if (!d.tool) by[d.idx] = true; });
    var best = 0, run = 0;
    for (var i = fromIdx; i <= toIdx; i++) { if (by[i]) { run++; best = Math.max(best, run); } else run = 0; }
    return best;
  }
  // TimelineRange. Month mode reuses it with the rows, totals and range of one month.
  function range(mode) {
    var month = mode === "month" ? PV.month(PV.state.month) : null, R = D.range;
    var source = month ? month.days : D.days;
    var rows = source.slice().sort(function (a, b) { return b.idx - a.idx; });
    var maxDay = Math.max.apply(null, rows.map(function (d) { return d.minutes; }));
    var active = month ? month.active : R.tokenDays, span = month ? month.span : R.spanDays;
    var total = month ? month.dev : R.total, cost = month ? month.cost : D.allCost;
    var streak = month ? streakIn(source, PV.dayIndex(month.from), PV.dayIndex(month.to)) : R.tokenStreak.len;
    var rangeText = month ? month.from.slice(5) + " 至 " + month.to.slice(5) : "08-14 至 10-21";
    var avgTip = PV.info("活跃口径", "活跃 = 有 Token 消耗的日子，和用量趋势一致。只有工具活动的日子仍显示在下方，但不计入活跃、日均和最长连续。");
    var sum = '<div class="dss-tl-sum"' + (month ? m(1) : "") + "><span>范围<b>" + rangeText + "</b></span><span>活跃<b>" + active + " / " + span + " 天</b></span>" + avgTip +
      "<span>开发时长<b>" + PV.dur(total) + "</b></span><span>日均<b>" + PV.dur(total / active) + "</b></span>" +
      '<span>费用<b class="dss-tl-sum-cost">' + PV.cny(cost) + PV.tip("*", "部分用量还没有价格，没算进这个金额", "", "dss-cost-mark") + "</b></span>" +
      "<span>最长连续<b>" + streak + " 天</b></span></div>";
    var controls = '<div class="dss-tl-ctl"><div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">着色</span><div class="dss-seg"><button type="button" class="on">强度</button><button type="button">项目</button></div></div>' +
      '<label class="dss-tl-check"><input type="checkbox" checked> 隐藏空白日期</label></div>';
    var profile = new Array(48).fill(0);
    rows.forEach(function (d) { for (var c = 0; c < 48; c++) profile[c] += d.level(c); });
    var pmax = Math.max.apply(null, profile), peak = profile.indexOf(pmax);
    var head = '<div class="dss-mx-row is-head"><div class="dss-mx-k">时段分布</div><div class="dss-mx-prof" role="img">' + profile.map(function (v, c) {
      return v > 0 ? '<i class="dss-mx-prof-bar' + (c === peak ? " is-peak" : "") + '" style="left:calc(' + c + " * (100% + 2px) / 48);width:calc((100% + 2px) / 48 - 2px);height:" + Math.max(2, v / pmax * 100).toFixed(1) + '%"></i>' : "";
    }).join("") + '</div><div class="dss-mx-side">高峰 ' + PV.clock(peak) + "</div></div>";
    var axis = '<div class="dss-mx-row is-axis" aria-hidden="true"><div></div><div class="dss-mx-axis">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h, i) {
      return '<span class="dss-tl-tick' + (h === 0 ? " is-first" : h === 24 ? " is-last" : "") + (i % 2 ? " is-odd" : "") + '" style="left:' + (h === 24 ? "100%" : "calc(" + h * 2 + " * (100% + 2px) / 48)") + '">' + PV.pad(h) + "</span>";
    }).join("") + '</div><div class="dss-mx-side">当日时长</div></div>';
    var prevWeek = null;
    var body = rows.map(function (d) {
      var wd = new Date(d.idx * 86400000).getUTCDay(), week = weekOf(d.idx), newWeek = prevWeek != null && week !== prevWeek;
      prevWeek = week;
      var date = '<button type="button" class="dss-mx-date' + (wd === 0 || wd === 6 ? " is-weekend" : "") + (d.md === "10-21" ? " is-today" : "") + '"' +
        (d.tool ? ' title="只有工具活动，没有 Token 用量；不计入活跃天数"' : "") + ">" + d.md + '<span class="dss-mx-wd"> ' + WD[wd] + "</span></button>";
      var cells = '<div class="dss-mx-cells" aria-hidden="true">' + d.cells.map(function (_, c) { return '<i class="dss-mx-cell" data-level="' + d.level(c) + '"></i>'; }).join("") + "</div>";
      var bar = '<div class="dss-mx-tot"><span class="dss-mx-bar"><span style="width:max(3px,' + (d.minutes / maxDay * 100).toFixed(1) + '%)">' +
        d.mix.map(function (x) { return '<i data-color="' + x.color + '" style="flex-grow:' + x.w.toFixed(2) + '"></i>'; }).join("") + '</span></span><span class="dss-mx-dur">' + PV.dur(d.minutes * MIN) + "</span></div>";
      return '<div class="dss-mx-row is-day' + (d.tool ? " is-tool-only" : "") + (newWeek ? " is-week" : "") + '">' + date + cells + bar + "</div>";
    }).join("");
    var scale = '<span class="dss-tl-scale">' + [1, 2, 3, 4].map(function (l) { return '<i class="dss-mx-lg" data-level="' + l + '"></i>'; }).join("") + "</span>";
    var legend = '<div class="dss-tl-legend">' + scale + PV.info("矩阵说明", "每格 = 半小时内的活跃时长，并行项目按满格计。点日期或格子进入当天。") + "</div>";
    return '<div class="dss-tl" data-mode="' + (month ? "month" : "all") + '">' + sum + controls + '<div class="dss-mx" style="--n:48">' + head + axis + body + "</div>" + legend + "</div>";
  }
  // Item 5 supplement: the half-hour detail (SlotPopover) of a peak slot, before and after.
  function popover(slot, withTag) {
    var rows = D.projects.filter(function (p) { return p.lane[slot] > 0; }).map(function (p) {
      var c = p.laneSum ? p.cost * p.lane[slot] / p.laneSum : 0;
      return '<div class="dss-tl-pop-p"><div class="dss-tl-pop-pr"><i class="dss-pdot" data-color="' + p.color + '"></i><span class="dss-tl-name">' + esc(p.name) + '</span><span class="dss-tl-v">' +
        PV.dur(p.lane[slot] * 5 * MIN) + '</span><span class="dss-tl-v is-cost">' + PV.cny(c) + "</span></div></div>";
    });
    var ms = D.projects.reduce(function (a, p) { return a + p.lane[slot] * 5 * MIN; }, 0);
    var tag = withTag ? '<span class="pv-pk-tag"' + m(5, true) + ' title="' + esc(PEAK_TIP) + '">高峰价</span>' : "";
    return '<div class="dss-tl-pop pv-pop-static" role="dialog"><div class="dss-tl-pop-h"><b>' + PV.clock(slot) + "–" + PV.clock(slot + 1) + "</b>" + tag +
      '<span class="dss-tl-pop-date">10-21 周三</span><button type="button" class="dss-tl-pop-close" aria-label="关闭明细"><span aria-hidden="true">×</span></button></div>' + rows.join("") +
      '<div class="dss-tl-pop-f">合计 · ' + PV.dur(ms) + " · " + PV.cny(D.slotCost[slot]) + (rows.length > 1 ? " · " + rows.length + " 个项目并行" : "") + "</div></div>";
  }
  PV.extras.timeline = function () {
    if (PV.mode() !== "day") return "";
    var slot = 20;
    return '<div class="pv-extra"><h4><span class="pv-num">5</span> 补充：高峰时段里的半小时明细</h4>' +
      "<p>点开 10:00–10:30 的柱子。改后在时间后面标「高峰价」，悬停说明计费规则；平时段不加标记。</p>" +
      '<div class="pv-pair"><div><div class="pv-pair-k is-before">改前</div><div class="pv-side is-before">' + PV.withVer("before", function () { return popover(slot, false); }) + "</div></div>" +
      '<div><div class="pv-pair-k is-after">改后</div><div class="pv-side is-after">' + PV.withVer("after", function () { return popover(slot, true); }) + "</div></div></div></div>";
  };
  PV.withVer = function (v, fn) { var old = PV.state.ver; PV.state.ver = v; try { return fn(); } finally { PV.state.ver = old; } };
})();
