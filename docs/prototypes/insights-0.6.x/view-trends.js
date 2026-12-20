// 用量趋势 (近 7 天, 按费用): TrendsKpis / DailyChart / Heatmap / ModelSection as shipped in 0.5.4,
// plus item 3 (Token 卡的缓存省钱) and item 4 (费用最高的会话).
(function () {
  var D = PV.data, m = PV.m, esc = PV.esc, MIN = 60000;
  var WD = ["日", "一", "二", "三", "四", "五", "六"];
  var MODELS = [
    ["deepseek-v4-flash", "deepseek", 46, 2093, 97.4, 164.42, 0],
    ["deepseek-v4-pro", "deepseek", 18, 712, 97.8, 73.92, 1],
    ["MiniMax-M3", "minimax", 14, 641, 96.6, 41.31, 2],
    ["gpt-5.4", "openai", 6, 412, 95.9, 31.48, 3],
    ["gemini-3.8-flash", "google", 3, 190, 97.1, 8.80, 4],
    ["kimi-k3-preview", "moonshot", 1, 8.9, 94.0, 0, 5]
  ].map(function (r) { return { name: r[0], provider: r[1], sessions: r[2], tokens: r[3] * 1e6, hit: r[4], cost: r[5], color: r[6], pending: r[5] === 0 }; });
  PV.TR_MODELS = MODELS;
  function week() {
    var out = [];
    for (var i = D.todayIdx - 6; i <= D.todayIdx; i++) { var d = D.byIdx[i]; out.push({ idx: i, date: PV.dateOf(i), day: d && !d.tool ? d : null }); }
    return out;
  }
  PV.trWeek = week;
  PV.trTotals = function () {
    var pts = week(), active = pts.filter(function (p) { return p.day; });
    var cost = active.reduce(function (a, p) { return a + p.day.cost; }, 0), tokens = active.reduce(function (a, p) { return a + p.day.tokens; }, 0);
    var output = tokens * 0.0028, input = tokens - output, cache = input * 0.972;
    // Savings scale with the priced cost of the range at the 10-21 ratio (data-insights.js).
    var dayT = PV.overviewTotals("day"), ratio = dayT.saved / D.dayCost, cacheRatio = dayT.savedCache / dayT.cache;
    return { pts: pts, active: active, cost: cost, tokens: tokens, output: output, input: input, cache: cache, unc: input - cache, hit: cache / input * 100,
      saved: cost * ratio, savedCache: cache * cacheRatio, pending: D.dayPending };
  };
  function kpis(t) {
    var top = MODELS[0], share = top.cost / t.cost * 100;
    return '<section class="dss-tr-kpis" aria-label="趋势摘要">' +
      '<div class="dss-kpi cost"><div class="dss-kpi-k">预估费用' + PV.info("费用说明", "按公开模型价格与固定汇率换算，仅供估算，不等同 Provider 账单") + '</div><div class="dss-kpi-v dss-cost">' +
      PV.cny(t.cost) + '</div><div class="dss-kpi-s"><span class="dss-kpi-delta">较前 7 天 ↑12%</span><button type="button" class="dss-pending-chip">另有 ' +
      PV.tok(t.pending) + " Token 待计价</button></div></div>" +
      PV.tokenCard(t) +
      '<div class="dss-kpi"><div class="dss-kpi-k">日均费用</div><div class="dss-kpi-v">' + PV.cny(t.cost / t.active.length) + PV.tip("*", "部分用量还没有价格，没算进这个金额", "", "dss-cost-mark") +
      '</div><div class="dss-kpi-s"><span>活跃 ' + t.active.length + " / 7 天</span></div></div>" +
      '<div class="dss-kpi"><div class="dss-kpi-k">最常用模型</div><div class="dss-kpi-v is-model">' + top.name + '</div><div class="dss-kpi-s"><span class="dss-tr-ell">费用占比 ' +
      PV.share(share) + " · deepseek</span></div></div></section>";
  }
  function daily(t) {
    var pts = t.pts, active = t.active;
    var peak = active.reduce(function (a, p) { return !a || p.day.cost > a.day.cost ? p : a; }, null);
    var avg = t.cost / active.length, top = 100;
    var note = "近 7 天 · 峰值 " + peak.date.slice(5) + " " + PV.cny(peak.day.cost) + " · 日均 " + PV.cny(avg);
    var cols = pts.map(function (p) {
      if (!p.day) return '<div class="dss-tr-col"></div>';
      return '<div class="dss-tr-col"><button type="button" class="dss-tr-bar' + (p.day.partial ? " is-partial" : "") + '" style="height:' + (p.day.cost / top * 100) +
        '%" title="' + p.date.slice(5) + " · " + PV.cny(p.day.cost) + (p.day.partial ? "*" : "") + '"></button></div>';
    }).join("");
    var labels = pts.map(function (p, i) {
      var today = i === pts.length - 1;
      return '<span class="dss-tr-xlabel' + (i === 0 ? " is-start" : "") + (today ? " is-today" : "") + '" style="grid-column:' + (i + 1) + '">' + (today ? "今天" : p.date.slice(5)) + "</span>";
    }).join("");
    return '<section class="dss-tr-sec dss-tr-daily"><div class="dss-tr-sec-head"><h3>每日费用</h3>' + PV.info("图例说明", "每根柱 = 1 天。点柱子查看当天总览。") + '<span class="dss-tr-sec-note">' + note + "</span></div>" +
      '<div class="dss-tr-chart"><div class="dss-tr-y" aria-hidden="true"><span class="dss-tr-ytick is-top" style="bottom:100%">¥100</span><span class="dss-tr-ytick" style="bottom:50%">¥50</span>' +
      '<span class="dss-tr-ytick is-zero">¥0</span></div><div class="dss-tr-plot"><div class="dss-tr-grid" aria-hidden="true"><i class="dss-tr-gline" style="bottom:100%"></i><i class="dss-tr-gline" style="bottom:50%"></i>' +
      '<i class="dss-tr-gline is-base" style="bottom:0"></i></div><div class="dss-tr-avg" aria-hidden="true" style="bottom:' + (avg / top * 100) + '%"></div><div class="dss-tr-bars" style="--n:7">' + cols + "</div></div>" +
      '<div class="dss-tr-x" style="--n:7" aria-hidden="true">' + labels + '</div></div><div class="dss-tr-legend"><span class="dss-tr-legend-grp"><i class="dss-tr-sw is-dash"></i>虚线 = 活跃日的日均</span>' +
      '<span class="dss-tr-legend-grp"><i class="dss-tr-sw is-part"></i>部分待计价</span></div></section>';
  }
  function heat() {
    var wd0 = (new Date(D.todayIdx * 86400000).getUTCDay() + 6) % 7, start = D.todayIdx - wd0 - 25 * 7, from = D.todayIdx - 6;
    var vals = [];
    for (var i = start; i <= D.todayIdx; i++) { var d = D.byIdx[i]; if (d && !d.tool) vals.push(d.cost); }
    var sorted = vals.slice().sort(function (a, b) { return a - b; });
    var level = function (v) { var r = sorted.indexOf(v) / sorted.length; return r < 0.25 ? 1 : r < 0.5 ? 2 : r < 0.75 ? 3 : 4; };
    var inRange = function (j) { return j >= from && j <= D.todayIdx; };
    var pos = function (j) { var off = j - start; return { col: Math.floor(off / 7) + 1, row: off % 7 + 1 }; };
    var cells = "", months = "", wk = [0, 0, 0, 0, 0, 0, 0];
    for (var j = start; j <= D.todayIdx; j++) {
      var p = pos(j), day = D.byIdx[j], date = PV.dateOf(j);
      var cls = "dss-tr-cell" + (j === D.todayIdx ? " is-today" : "") + (inRange(j) ? " is-in-range" : "");
      var style = "grid-column:" + p.col + ";grid-row:" + p.row;
      var edges = "";
      if (inRange(j)) {
        if (p.row === 1 || !inRange(j - 1)) edges += " is-t";
        if (p.row === 7 || !inRange(j + 1)) edges += " is-b";
        if (!inRange(j - 7)) edges += " is-l";
        if (!inRange(j + 7)) edges += " is-r";
      }
      var outline = edges ? '<span class="dss-tr-in-range' + edges + '" aria-hidden="true"></span>' : "";
      if (day && !day.tool) { cells += '<button type="button" class="' + cls + '" data-level="' + level(day.cost) + '" style="' + style + '" title="' + date + " · " + PV.cny(day.cost) + '">' + outline + "</button>"; wk[p.row - 1] += day.cost; }
      else cells += '<i class="' + cls + '" data-level="0" style="' + style + '" aria-hidden="true">' + outline + "</i>";
      if (date.slice(8) === "01") months += '<span class="dss-tr-month' + (p.col >= 26 ? " is-end" : "") + '" style="grid-column:' + p.col + '">' + Number(date.slice(5, 7)) + "月</span>";
    }
    var dow = [1, 2, 3, 4, 5, 6, 7].map(function (r) { return "<span>" + (r === 1 || r === 3 || r === 5 ? WD[r] : "") + "</span>"; }).join("");
    var wmax = Math.max.apply(null, wk);
    var weekBars = '<div class="dss-tr-heat-wk" role="img">' + wk.map(function (v) {
      return '<span class="dss-tr-wk" aria-hidden="true"><i class="dss-tr-wk-bar"><b style="width:' + (v > 0 ? "max(2px, " + (v / wmax * 100).toFixed(1) + "%)" : "0") + '"></b></i><span class="dss-tr-wk-v">' +
        (v > 0 ? "¥" + Math.round(v) : "—") + "</span></span>";
    }).join("") + "</div>";
    var s = D.range.tokenStreak;
    return '<section class="dss-tr-sec dss-tr-heat"><div class="dss-tr-sec-head"><h3>活动热力图</h3>' +
      PV.info("图例说明", "每格 = 1 天，颜色按活跃日的分位数分级。热力图固定显示近 26 周，不随上方范围切换；描边框出的是当前选中的范围。点格子查看当天总览。") +
      '<span class="dss-tr-sec-note">固定近 26 周 · 按费用</span></div>' +
      '<div class="dss-tr-heat-body"><div class="dss-tr-heat-map"><div class="dss-tr-heat-months" aria-hidden="true">' + months + '</div><span class="dss-tr-heat-wk-h" aria-hidden="true">按星期合计</span>' +
      '<div class="dss-tr-heat-dow" aria-hidden="true">' + dow + '</div><div class="dss-tr-heat-grid" role="group">' + cells + "</div>" + weekBars + "</div>" +
      '<dl class="dss-tr-heat-stats"><div class="dss-tr-stat"><dt>活跃天数</dt><dd>' + vals.length + " / " + (D.todayIdx - start + 1) + " 天</dd></div>" +
      '<div class="dss-tr-stat"><dt>当前连续</dt><dd>5 天<span class="dss-tr-stat-sub">截至今天</span></dd></div>' +
      '<div class="dss-tr-stat"><dt>最长连续</dt><dd>' + s.len + ' 天<span class="dss-tr-stat-sub">' + PV.dateOf(s.start).slice(5) + " 至 " + PV.dateOf(s.end).slice(5) + "</span></dd></div></dl></div>" +
      '<div class="dss-tr-legend"><span class="dss-tr-legend-grp">少' + [0, 1, 2, 3, 4].map(function (l) { return '<i class="dss-mx-lg" data-level="' + l + '"></i>'; }).join("") + "多</span>" +
      '<span class="dss-tr-legend-grp"><i class="dss-tr-sw is-range"></i>当前选中的近 7 天</span></div></section>';
  }
  function models(t) {
    var total = MODELS.reduce(function (a, r) { return a + r.cost; }, 0);
    var modelTok = MODELS.reduce(function (a, r) { return a + r.tokens; }, 0);
    var deg = 0, stops = MODELS.filter(function (r) { return r.cost > 0; }).map(function (r) {
      var from = deg; deg += r.cost / total * 360; return "var(--dss-p" + r.color + ") " + from.toFixed(2) + "deg " + deg.toFixed(2) + "deg";
    });
    var center = "<b>" + MODELS.length + " 个模型</b><span>近 7 天</span>";
    var cols = [["c-model", "模型"], ["c-sessions", "会话"], ["c-tokens", "Token"], ["c-hit", "缓存命中"], ["c-cost", "预估费用"], ["c-share", "占比"]];
    var head = "<thead><tr>" + cols.map(function (c) {
      var on = c[1] === "预估费用", inner = c[0] === "c-share" ? c[1] : '<button type="button" class="dss-sort-btn' + (on ? " on" : "") + '">' + c[1] + (on ? '<span class="dss-sort-arr">↓</span>' : "") + "</button>";
      return '<th scope="col" class="' + c[0] + '">' + inner + "</th>";
    }).join("") + "</tr></thead>";
    var body = MODELS.map(function (r) {
      var tok = r.tokens * t.tokens / modelTok, share = total ? r.cost / total * 100 : 0, out = tok * 0.0028;
      var cost = r.pending ? '<button type="button" class="dss-pending-chip sm">待计价</button>' : '<span class="dss-cost-amt">' + PV.cny(r.cost) + "</span>";
      return '<tr class="dss-tr-mrow" data-ring="' + PV.share(share) + "|" + esc(r.name) + '"><td class="c-model"><div class="dss-tr-mname"><i class="dss-pdot" data-color="' + r.color + '"></i><span>' + esc(r.name) + "</span></div>" +
        '<div class="dss-cell-sub">' + r.provider + '</div></td><td class="c-meta">' + r.provider + " · 会话 " + r.sessions + " · " + PV.tok(tok) + " · 命中 " + Math.round(r.hit) + "%</td>" +
        '<td class="c-sessions">' + r.sessions + '</td><td class="c-tokens">' + PV.tok(tok) + '<div class="dss-cell-sub">输入 ' + PV.tok(tok - out) + " · 输出 " + PV.tok(out) + "</div></td>" +
        '<td class="c-hit">' + Math.round(r.hit) + "%</td>" +
        '<td class="c-cost"><div class="dss-cost-line">' + cost + '</div></td><td class="c-share"><div class="dss-share"><span class="dss-share-bar dss-tr-share" data-color="' + r.color + '"><i style="width:' + share +
        '%"></i></span><span class="dss-share-pct">' + PV.share(share) + "</span></div></td></tr>";
    }).join("");
    return '<section class="dss-tr-sec dss-tr-models"><div class="dss-tr-sec-head"><h3>模型</h3><span class="dss-tr-sec-note">近 7 天 · 按费用占比</span></div>' +
      '<div class="dss-tr-models-body"><div class="dss-tr-ring-wrap"><div class="dss-tr-ring" role="img" style="background:conic-gradient(' + stops.join(", ") + ')"><div class="dss-tr-ring-hole" id="pv-ring" data-default="' +
      esc(center) + '">' + center + "</div></div></div>" +
      '<div class="dss-tr-mtable-wrap"><select class="dss-sort-narrow" aria-label="排序"><option>预估费用</option></select><table class="dss-tr-mtable">' + head + "<tbody>" + body + "</tbody></table></div></div></section>";
  }
  // Item 4: the five most expensive sessions of the range. Session costs are already clipped to the range.
  function topSessions(t) {
    var rows = D.topSessions, top = rows.reduce(function (a, r) { return a + r.cost; }, 0);
    var body = rows.map(function (r, i) {
      var share = r.cost / t.cost * 100, wd = WD[new Date(r.date + "T00:00:00Z").getUTCDay()], day = r.date.slice(5) + " 周" + wd;
      return '<tr class="dss-tr-mrow"><td class="c-model"><div class="dss-tr-mname"><i class="dss-pdot" data-color="' + r.project.color + '"></i>' +
        '<button type="button" class="pv-top-title" data-pv="open-session" title="打开对话: ' + esc(r.title) + '"' + (i === 0 ? m(4, true) : "") + ">" + esc(r.title) + "</button></div>" +
        '<div class="dss-cell-sub">' + esc(r.project.name) + " · " + day + "</div></td>" +
        '<td class="c-meta">' + esc(r.project.name) + " · " + r.date.slice(5) + " · " + PV.tok(r.tokens) + "</td>" +
        '<td class="pv-c-model">' + esc(r.model) + '</td><td class="c-hit">' + PV.dur(r.dev) + '</td><td class="c-tokens">' + PV.tok(r.tokens) + "</td>" +
        '<td class="c-cost"><div class="dss-cost-line"><span class="dss-cost-amt">' + PV.cny(r.cost) + "</span></div></td>" +
        '<td class="c-share"><div class="dss-share"><span class="dss-share-bar"><i style="width:' + share + '%"></i></span><span class="dss-share-pct">' + PV.share(share) + "</span></div></td></tr>";
    }).join("");
    var head = '<thead><tr><th scope="col" class="c-model">会话</th><th scope="col" class="pv-c-model">模型</th><th scope="col" class="c-hit">时长</th><th scope="col" class="c-tokens">Token</th>' +
      '<th scope="col" class="c-cost">预估费用</th><th scope="col" class="c-share">占近 7 天</th></tr></thead>';
    return '<section class="dss-tr-sec pv-tr-top"' + m(4) + '><div class="dss-tr-sec-head"><h3>费用最高的会话</h3><span class="dss-tr-sec-note">近 7 天 ' + D.weekSessions + " 个会话 · 前 5 个占 " +
      Math.round(top / t.cost * 100) + "%</span></div>" +
      '<div class="dss-tr-mtable-wrap"><table class="dss-tr-mtable pv-top-table">' + head + "<tbody>" + body + "</tbody></table></div></section>";
  }
  function tools() {
    return '<div class="dss-tools dss-tr-tools"><div class="dss-seg" role="group" aria-label="范围"><button type="button" class="on">7 天</button><button type="button">30 天</button><button type="button">90 天</button></div>' +
      '<span class="dss-range-label dss-tr-range">10-15 至 10-21</span><div class="dss-tr-group"><span class="dss-tr-ctl-k">指标</span><div class="dss-seg"><button type="button" class="on">费用</button><button type="button">Token</button></div></div>' +
      '<div class="dss-popover-wrap"><button type="button" class="dss-tool-btn dss-filter-btn">' + PV.icon.filter + "<span>筛选项目</span></button></div></div>";
  }
  PV.views.trends = function () {
    var t = PV.trTotals();
    return '<div class="dss-tr">' + tools() + kpis(t) + daily(t) + heat() + models(t) + (PV.after() ? topSessions(t) : "") + "</div>";
  };
})();
