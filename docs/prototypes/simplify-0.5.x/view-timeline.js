// 开发时间线: TimelineDay (10-21) and TimelineRange (all history) from src/client-timeline.cjs, before vs after.
(function () {
  var D = PV.data, m = PV.m, esc = PV.esc, MIN = 60000;
  var pct = function (slot) { return (slot / 48 * 100).toFixed(3) + "%"; };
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
      return '<button type="button" class="dss-tl-run' + (thin ? " is-thin" : "") + '" data-color="' + color + '" style="left:' + pct(r.from) + ";width:" + pct(r.to - r.from) +
        '" title="' + PV.clock(r.from) + "–" + PV.clock(r.to) + " · " + PV.dur(r.total) + '">' + r.segs.map(function (o) { return '<i style="--o:' + o + '"></i>'; }).join("") + "</button>";
    }).join("") + "</div>";
  }
  function lanesOpen() { return PV.after() ? PV.state.lanesAfter : PV.state.lanesBefore; }
  function lane(p, i) {
    var open = !!lanesOpen()[p.id];
    var head = '<div class="dss-tl-row dss-tl-lane' + (open ? " is-open" : "") + '"' + (i === 0 ? m(12) : "") + '><div class="dss-tl-lab">' +
      '<button type="button" class="dss-tl-chev" data-pv="lane" data-v="' + p.id + '" aria-expanded="' + open + '">' + PV.icon.chevron14 + "</button>" +
      '<i class="dss-pdot" data-color="' + p.color + '"></i><span class="dss-tl-name" title="' + esc(p.name) + '">' + esc(p.name) + "</span>" +
      '<span class="dss-tl-count">' + p.main + " 会话</span></div>" + track(p.lane, p.color) + '<div class="dss-tl-tot"' + (i === 1 ? m(6) : "") + ">" + PV.dur(p.dev) + "</div></div>";
    if (!open) return head;
    var list = p.sessions.slice().sort(function (a, b) { return b.end - a.end; }).concat(p.subs || []);
    return head + list.map(function (s, j) {
      return '<div class="dss-tl-row dss-tl-sess' + (s.subagent ? " is-sub" : "") + (j === list.length - 1 ? " is-last" : "") + '"><div class="dss-tl-lab">' +
        '<button type="button" class="dss-tl-sess-link">' + (s.subagent ? '<span class="dss-tag">子对话</span>' : "") + '<span class="dss-tl-name">' + esc(s.title) + "</span></button></div>" +
        track(s.slots, p.color, true) + '<div class="dss-tl-tot">' + PV.dur(s.dev) + "</div></div>";
    }).join("");
  }
  function day() {
    var after = PV.after();
    var lanes = D.projects.slice().sort(function (a, b) { return b.dev - a.dev; });
    var maxCost = Math.max.apply(null, D.slotCost), peak = D.slotCost.indexOf(maxCost);
    var top = '<div class="dss-tl-top"><div class="dss-tl-sum"><span>开发时长<b>' + PV.dur(D.dayDev) + "</b></span><span>活跃时段<b>" + PV.clock(D.dayFirst) + "–" + PV.clock(D.dayLast + 1) + "</b></span></div>" +
      '<div class="dss-tl-ctl"><div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">时间轴</span><div class="dss-seg"><button type="button" class="on">活跃时段</button><button type="button">全天</button></div></div>' +
      '<div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">柱图</span><div class="dss-seg"><button type="button" class="on">费用</button><button type="button">Token</button></div></div></div></div>';
    var lines = '<div class="dss-tl-lines" aria-hidden="true">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h) {
      return '<i class="dss-tl-grid-line' + (h % 6 === 0 ? " is-major" : "") + '" style="left:' + pct(h * 2) + '"></i>';
    }).join("") + "</div>";
    var axis = '<div class="dss-tl-row dss-tl-axis" aria-hidden="true"><div></div><div class="dss-tl-track">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h, i) {
      return '<span class="dss-tl-tick' + (h === 0 ? " is-first" : h === 24 ? " is-last" : "") + (i % 2 ? " is-odd" : "") + '" style="left:' + pct(h * 2) + '">' + PV.pad(h) + ":00</span>";
    }).join("") + "</div><div></div></div>";
    var bars = D.slotCost.map(function (v, s) {
      if (!(v > 0)) return "";
      return '<button type="button" class="dss-tl-bar' + (D.slotPartial[s] ? " is-partial" : "") + '" style="left:calc(' + pct(s) + " + 1px);width:calc(" + pct(1) + " - 2px);height:" +
        Math.max(3, v / maxCost * 100).toFixed(1) + '%" title="' + PV.clock(s) + "–" + PV.clock(s + 1) + " · " + PV.cny(v) + (D.slotPartial[s] ? "*" : "") + '"></button>';
    }).join("");
    var hist = '<div class="dss-tl-row dss-tl-hist"><div class="dss-tl-hist-lab"><span>当天费用</span><b class="dss-tl-hist-total"' + (after ? "" : m(9)) + ">" + PV.costPartial(86.33, false) + "</b></div>" +
      '<div class="dss-tl-track"><i class="dss-tl-ref" aria-hidden="true"></i>' + bars + '</div><div class="dss-tl-peak"><span>峰值 ' + PV.clock(peak) + "</span><b>" + PV.cny(maxCost) + "</b></div></div>";
    var scale = '<span class="dss-tl-scale"><span>活跃比例</span>' + [0.3, 0.53, 0.77, 1].map(function (o) { return '<i class="dss-tl-sw" style="--o:' + o + '"></i>'; }).join("") + "<span>满 30 分钟</span></span>";
    var legend = after
      ? '<div class="dss-tl-legend">' + scale + PV.info("时间线说明", "每节色条、每根柱 = 半小时。点色条或柱子查看这半小时的明细。", m(11)) +
        PV.ghost(11, "每节色条、每根柱 = 半小时 · 点色条或柱子查看这半小时的明细") + "</div>"
      : '<div class="dss-tl-legend">' + scale + "<span" + m(11) + ">每节色条、每根柱 = 半小时</span><span>点色条或柱子查看这半小时的明细</span></div>";
    return '<div class="dss-tl" data-mode="day">' + top + '<div class="dss-tl-day">' + lines + axis + hist + lanes.map(lane).join("") + "</div>" + legend + "</div>";
  }
  PV.views = PV.views || {};
  PV.extras = PV.extras || {};
  PV.views.timeline = function () { return PV.tools() + (PV.state.mode === "day" ? day() : range()); };
  var WD = ["日", "一", "二", "三", "四", "五", "六"];
  function weekOf(idx) { return Math.floor((idx + 3) / 7); } // epoch day 0 is a Thursday; +3 makes weeks start on Monday
  function range() {
    var after = PV.after(), R = D.range;
    var rows = D.days.slice().sort(function (a, b) { return b.idx - a.idx; });
    var maxDay = Math.max.apply(null, rows.map(function (d) { return d.minutes; }));
    var days = after ? R.tokenDays : R.anyDays, streak = after ? R.tokenStreak : R.anyStreak;
    var avgTip = after ? PV.info("活跃口径", "活跃 = 有 Token 消耗的日子，和用量趋势一致。只有工具活动的日子仍显示在下方，但不计入活跃、日均和最长连续。", m(13)) : "";
    var sum = '<div class="dss-tl-sum"><span>范围<b>08-14 至 10-21</b></span><span' + m(13) + ">活跃<b>" + days + " / " + R.spanDays + " 天</b></span>" + avgTip +
      "<span>开发时长<b>" + PV.dur(R.total) + "</b></span><span>日均<b>" + PV.dur(R.total / days) + "</b></span>" +
      '<span>费用<b class="dss-tl-sum-cost"' + (after ? "" : m(9)) + ">" + PV.costPartial(D.allCost, false) + "</b></span>" +
      "<span" + m(13) + ">最长连续<b>" + streak.len + " 天</b></span></div>";
    var pager = after ? PV.ghost(10, "第 1/1 页 · 更新 · 更早 · 回到最新（只有 1 页时整组隐藏）")
      : '<div class="dss-tl-pager"' + m(10) + '><span>第 1/1 页</span><button type="button" class="dss-tool-btn" disabled>更新</button><button type="button" class="dss-tool-btn" disabled>更早</button>' +
        '<button type="button" class="dss-tool-btn" disabled>回到最新</button></div>';
    var controls = '<div class="dss-tl-ctl"><div class="dss-tl-ctl-inline"><span class="dss-tl-ctl-k">着色</span><div class="dss-seg"><button type="button" class="on">强度</button><button type="button">项目</button></div></div>' +
      '<label class="dss-tl-check"' + (after ? m(13) : "") + '><input type="checkbox" checked> ' + (after ? "隐藏空白日期" : "只看活跃日期") + "</label>" + pager + "</div>";
    var profile = new Array(48).fill(0);
    rows.forEach(function (d) { for (var c = 0; c < 48; c++) profile[c] += d.level(c); });
    var pmax = Math.max.apply(null, profile), peak = profile.indexOf(pmax);
    var head = '<div class="dss-mx-row is-head"><div class="dss-mx-k">时段分布</div><div class="dss-mx-prof" role="img">' + profile.map(function (v, c) {
      return v > 0 ? '<i class="dss-mx-prof-bar' + (c === peak ? " is-peak" : "") + '" style="left:calc(' + c + " * (100% + 2px) / 48);width:calc((100% + 2px) / 48 - 2px);height:" + Math.max(2, v / pmax * 100).toFixed(1) + '%"></i>' : "";
    }).join("") + '</div><div class="dss-mx-side">高峰 ' + PV.clock(peak) + "</div></div>";
    var axis = '<div class="dss-mx-row is-axis" aria-hidden="true"><div></div><div class="dss-mx-axis">' + [0, 3, 6, 9, 12, 15, 18, 21, 24].map(function (h, i) {
      return '<span class="dss-tl-tick' + (h === 0 ? " is-first" : h === 24 ? " is-last" : "") + (i % 2 ? " is-odd" : "") + '" style="left:' + (h === 24 ? "100%" : "calc(" + h * 2 + " * (100% + 2px) / 48)") + '">' + PV.pad(h) + "</span>";
    }).join("") + '</div><div class="dss-mx-side">当日时长</div></div>';
    var prevWeek = null, firstTool = true;
    var body = rows.map(function (d) {
      var wd = new Date(d.idx * 86400000).getUTCDay(), week = weekOf(d.idx), newWeek = prevWeek != null && week !== prevWeek;
      prevWeek = week;
      var toolMark = d.tool && firstTool ? m(13) : ""; if (d.tool) firstTool = false;
      var date = '<button type="button" class="dss-mx-date' + (wd === 0 || wd === 6 ? " is-weekend" : "") + (d.md === "10-21" ? " is-today" : "") + '"' + toolMark +
        (d.tool && after ? ' title="只有工具活动，没有 Token 用量；不计入活跃天数"' : "") + ">" + d.md + '<span class="dss-mx-wd"> ' + WD[wd] + "</span>" +
        (d.tool && after ? '<span class="pv-tool-tag">仅工具</span><i class="pv-tool-dot"></i>' : "") + "</button>";
      var cells = '<div class="dss-mx-cells" aria-hidden="true">' + d.cells.map(function (_, c) { return '<i class="dss-mx-cell" data-level="' + d.level(c) + '"></i>'; }).join("") + "</div>";
      var bar = '<div class="dss-mx-tot"><span class="dss-mx-bar"><span style="width:max(3px,' + (d.minutes / maxDay * 100).toFixed(1) + '%)">' +
        d.mix.map(function (x) { return '<i data-color="' + x.color + '" style="flex-grow:' + x.w.toFixed(2) + '"></i>'; }).join("") + '</span></span><span class="dss-mx-dur">' + PV.dur(d.minutes * MIN) + "</span></div>";
      return '<div class="dss-mx-row is-day' + (newWeek ? " is-week" : "") + '">' + date + cells + bar + "</div>";
    }).join("");
    var scale = '<span class="dss-tl-scale">' + [1, 2, 3, 4].map(function (l) { return '<i class="dss-mx-lg" data-level="' + l + '"></i>'; }).join("") + "</span>";
    var legend = after
      ? '<div class="dss-tl-legend">' + scale + '<span class="pv-tool-key"><i class="pv-tool-dot"></i>仅工具活动</span>' + PV.info("矩阵说明", "每格 = 半小时内的活跃时长，并行项目按满格计。点日期或格子进入当天。", m(11)) + PV.ghost(11, "每格 = 半小时内的活跃时长… · 点日期或格子进入当天") + "</div>"
      : '<div class="dss-tl-legend">' + scale + "<span" + m(11) + ">每格 = 半小时内的活跃时长，并行项目按满格计</span><span>点日期或格子进入当天</span></div>";
    return '<div class="dss-tl" data-mode="all">' + sum + controls + '<div class="dss-mx" style="--n:48">' + head + axis + body + "</div>" + legend + "</div>";
  }
  PV.extras.timeline = function () {
    var btn = function (label, disabled) { return '<button type="button" class="dss-tool-btn"' + (disabled ? " disabled" : "") + ">" + label + "</button>"; };
    var before = '<div class="pv-side is-before"><div class="dss-tl-ctl"><div class="dss-tl-pager"' + m(10) + "><span>第 2/3 页</span>" + btn("更新") + btn("更早") + btn("回到最新") + "</div></div></div>";
    var after = '<div class="pv-side is-after"><div class="dss-tl-ctl"><div class="dss-tl-pager"' + m(10) + "><span>第 2/3 页</span>" + btn("较新") + btn("较早") + btn("回到最新") + "</div></div></div>";
    return '<div class="pv-extra"><h4><span class="pv-num">10</span> 补充：「全部」模式有多页时</h4>' +
      "<p>只有 1 页时整组隐藏（见上方面板）。多页时保留，「更新」改成「较新」，避免被读成刷新数据。</p>" +
      '<div class="pv-pair"><div><div class="pv-pair-k is-before">改前</div>' + before + '</div><div><div class="pv-pair-k is-after">改后</div>' + after + "</div></div></div>";
  };
})();
