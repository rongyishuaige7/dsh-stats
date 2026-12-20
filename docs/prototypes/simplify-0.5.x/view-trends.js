// 用量趋势: TrendsKpis / DailyChart / Heatmap / ModelSection from src/client-trends.cjs (近 7 天, 按费用), before vs after.
(function () {
  var D = PV.data, m = PV.m, k = PV.k, esc = PV.esc, MIN = 60000;
  var WD = ["日", "一", "二", "三", "四", "五", "六"];
  // 近 7 天 by model; token totals are rescaled to the day list in data-days.js.
  var MODELS = [
    ["deepseek-v4-flash", "deepseek", 46, 2093, 97.4, 18 * 60 + 12, 164.42, 0],
    ["deepseek-v4-pro", "deepseek", 18, 712, 97.8, 6 * 60 + 40, 73.92, 1],
    ["MiniMax-M3", "minimax", 14, 641, 96.6, 5 * 60 + 2, 41.31, 2],
    ["gpt-5.4", "openai", 6, 412, 95.9, 2 * 60 + 55, 31.48, 3],
    ["gemini-3.8-flash", "google", 3, 190, 97.1, 49, 8.80, 4],
    ["kimi-k3-preview", "moonshot", 1, 8.9, 94.0, 4, 0, 5]
  ].map(function (r) { return { name: r[0], provider: r[1], sessions: r[2], tokens: r[3] * 1e6, hit: r[4], llmMs: r[5] * MIN, cost: r[6], color: r[7], pending: r[6] === 0 }; });
  function week() {
    var out = [];
    for (var i = D.todayIdx - 6; i <= D.todayIdx; i++) { var d = D.byIdx[i]; out.push({ idx: i, date: PV.dateOf(i), day: d && !d.tool ? d : null }); }
    return out;
  }
  function kpis(pts) {
    var after = PV.after(), active = pts.filter(function (p) { return p.day; });
    var cost = active.reduce(function (a, p) { return a + p.day.cost; }, 0), tokens = active.reduce(function (a, p) { return a + p.day.tokens; }, 0);
    var output = tokens * 0.0028, input = tokens - output, cache = input * 0.972;
    var top = MODELS[0], share = top.cost / cost * 100;
    return '<section class="dss-tr-kpis" aria-label="趋势摘要">' +
      '<div class="dss-kpi cost"><div class="dss-kpi-k">预估费用' + PV.info("费用说明", "按公开模型价格与固定汇率换算，仅供估算，不等同 Provider 账单") + '</div><div class="dss-kpi-v dss-cost">' +
      PV.costPartial(cost, true) + '</div><div class="dss-kpi-s"><span class="dss-kpi-delta">较前 7 天 ↑12%</span><button type="button" class="dss-pending-chip" data-pv="drawer">另有 ' +
      PV.tok(D.dayPending) + " Token 待计价</button></div></div>" +
      '<div class="dss-kpi"><div class="dss-kpi-k">Token</div><div class="dss-kpi-v">' + PV.tok(tokens) + '</div><div class="dss-tokbar" role="img"><i class="cache" style="flex-grow:' + cache +
      '"></i><i class="unc" style="flex-grow:' + (input - cache) + '"></i><i class="out" style="flex-grow:' + output + '"></i></div><div class="dss-tok-legend"><span><i class="dot cache"></i>命中 97%</span>' +
      '<span><i class="dot unc"></i>未命中</span><span><i class="dot out"></i>输出 ' + PV.tok(output) + "</span></div></div>" +
      '<div class="dss-kpi"><div class="dss-kpi-k">日均费用</div><div class="dss-kpi-v"' + (after ? "" : m(9)) + ">" + PV.costPartial(cost / active.length, false) + '</div><div class="dss-kpi-s"><span' + (after ? m(13) : "") + ">活跃 " +
      active.length + " / 7 天</span></div></div>" +
      '<div class="dss-kpi"><div class="dss-kpi-k">最常用模型</div><div class="dss-kpi-v is-model">' + top.name + '</div><div class="dss-kpi-s"><span class="dss-tr-ell">deepseek · 费用占比 ' +
      PV.share(share) + "</span></div></div></section>";
  }
  function daily(pts) {
    var after = PV.after(), active = pts.filter(function (p) { return p.day; });
    var peak = active.reduce(function (a, p) { return !a || p.day.cost > a.day.cost ? p : a; }, null);
    var avg = active.reduce(function (a, p) { return a + p.day.cost; }, 0) / active.length, top = 100;
    var note = "近 7 天 · 峰值 " + peak.date.slice(5) + " " + PV.costPartial(peak.day.cost, false) + " · 日均 " + PV.costPartial(avg, false);
    var cols = pts.map(function (p) {
      if (!p.day) return '<div class="dss-tr-col"></div>';
      return '<div class="dss-tr-col"><button type="button" class="dss-tr-bar' + (p.day.partial ? " is-partial" : "") + '" style="height:' + (p.day.cost / top * 100) +
        '%" title="' + p.date.slice(5) + " · " + PV.cny(p.day.cost) + (p.day.partial ? "*" : "") + '"></button></div>';
    }).join("");
    var labels = pts.map(function (p, i) {
      var today = i === pts.length - 1;
      return '<span class="dss-tr-xlabel' + (i === 0 ? " is-start" : "") + (today ? " is-today" : "") + '" style="grid-column:' + (i + 1) + '">' + (today ? "今天" : p.date.slice(5)) + "</span>";
    }).join("");
    var hint = after ? PV.info("每日费用说明", "虚线 = 活跃日的日均。点柱子查看当天总览。", m(11)) : "";
    var legend = '<span class="dss-tr-legend-grp"><i class="dss-tr-sw is-dash"></i>虚线 = 活跃日的日均</span><span class="dss-tr-legend-grp"><i class="dss-tr-sw is-part"></i>部分待计价</span>' +
      (after ? PV.ghost(11, "点柱子查看当天总览") : '<span class="dss-tr-legend-grp is-hint"' + m(11) + ">点柱子查看当天总览</span>");
    return '<section class="dss-tr-sec dss-tr-daily"><div class="dss-tr-sec-head"><h3>每日费用</h3>' + hint + '<span class="dss-tr-sec-note">' + note + "</span></div>" +
      '<div class="dss-tr-chart"><div class="dss-tr-y" aria-hidden="true"><span class="dss-tr-ytick is-top" style="bottom:100%">¥100</span><span class="dss-tr-ytick" style="bottom:50%">¥50</span>' +
      '<span class="dss-tr-ytick is-zero">¥0</span></div><div class="dss-tr-plot"><div class="dss-tr-grid" aria-hidden="true"><i class="dss-tr-gline" style="bottom:100%"></i><i class="dss-tr-gline" style="bottom:50%"></i>' +
      '<i class="dss-tr-gline is-base" style="bottom:0"></i></div><div class="dss-tr-avg" style="bottom:' + (avg / top * 100) + '%"></div><div class="dss-tr-bars" style="--n:7">' + cols + "</div></div>" +
      '<div class="dss-tr-x" style="--n:7">' + labels + '</div></div><div class="dss-tr-legend">' + legend + "</div></section>";
  }
  PV.TR_MODELS = MODELS;
  PV.trWeek = week; PV.trKpis = kpis; PV.trDaily = daily;
  function heat() {
    var after = PV.after(), wd = (new Date(D.todayIdx * 86400000).getUTCDay() + 6) % 7, start = D.todayIdx - wd - 25 * 7;
    var vals = [];
    for (var i = start; i <= D.todayIdx; i++) { var d = D.byIdx[i]; if (d && !d.tool) vals.push(d.cost); }
    vals.sort(function (a, b) { return a - b; });
    var level = function (v) { var r = vals.indexOf(v) / vals.length; return r < 0.25 ? 1 : r < 0.5 ? 2 : r < 0.75 ? 3 : 4; };
    var cells = "", months = "";
    for (var j = start; j <= D.todayIdx; j++) {
      var off = j - start, col = Math.floor(off / 7) + 1, row = off % 7 + 1, day = D.byIdx[j], date = PV.dateOf(j);
      var cls = "dss-tr-cell" + (j === D.todayIdx ? " is-today" : "") + (after && j > D.todayIdx - 7 ? " pv-in-range" : "");
      var style = "grid-column:" + col + ";grid-row:" + row;
      if (day && !day.tool) cells += '<button type="button" class="' + cls + '" data-level="' + level(day.cost) + '" style="' + style + '" title="' + date + " · " + PV.cny(day.cost) + '"></button>';
      else cells += '<i class="' + cls + '" data-level="0" style="' + style + '"></i>';
      if (date.slice(8) === "01") months += '<span class="dss-tr-month' + (col >= 26 ? " is-end" : "") + '" style="grid-column:' + col + '">' + Number(date.slice(5, 7)) + "月</span>";
    }
    var dow = [1, 2, 3, 4, 5, 6, 7].map(function (r) { return "<span>" + (r === 1 || r === 3 || r === 5 ? WD[r] : "") + "</span>"; }).join("");
    var R = D.range, s = R.tokenStreak;
    var note = after ? '<span class="dss-tr-sec-note"' + m(14) + ">固定近 26 周 · 按费用 · 不随上方 7 / 30 / 90 天切换</span>" : '<span class="dss-tr-sec-note"' + m(14) + ">近 26 周 · 按费用</span>";
    var hint = after ? PV.info("热力图说明", "每格 = 1 天，颜色按活跃日的分位数分级。点格子查看当天总览。", m(11)) : "";
    var legend = '<span class="dss-tr-legend-grp">少' + [0, 1, 2, 3, 4].map(function (l) { return '<i class="dss-mx-lg" data-level="' + l + '"></i>'; }).join("") + "多</span>" +
      (after ? '<span class="dss-tr-legend-grp"' + m(14) + '><i class="pv-range-sw"></i>当前选中的近 7 天</span>' + PV.ghost(11, "每格 = 1 天… · 点格子查看当天总览")
        : '<span class="dss-tr-legend-grp"' + m(11) + '>每格 = 1 天，颜色按活跃日的分位数分级</span><span class="dss-tr-legend-grp is-hint">点格子查看当天总览</span>');
    return '<section class="dss-tr-sec dss-tr-heat"><div class="dss-tr-sec-head"><h3>活动热力图</h3>' + hint + note + "</div>" +
      '<div class="dss-tr-heat-body"><div class="dss-tr-heat-map"><div class="dss-tr-heat-months" aria-hidden="true">' + months + '</div><div class="dss-tr-heat-dow" aria-hidden="true">' + dow +
      '</div><div class="dss-tr-heat-grid" role="group">' + cells + "</div></div>" +
      '<dl class="dss-tr-heat-stats"><div class="dss-tr-stat"><dt>活跃天数</dt><dd>' + vals.length + " / " + (D.todayIdx - start + 1) + ' 天</dd></div>' +
      '<div class="dss-tr-stat"><dt>当前连续</dt><dd>5 天<span class="dss-tr-stat-sub">截至今天</span></dd></div>' +
      '<div class="dss-tr-stat"' + (after ? "" : m(13)) + "><dt>最长连续</dt><dd>" + s.len + ' 天<span class="dss-tr-stat-sub">' + PV.dateOf(s.start).slice(5) + " 至 " + PV.dateOf(s.end).slice(5) + "</span></dd></div></dl></div>" +
      '<div class="dss-tr-legend">' + legend + "</div></section>";
  }
  function models(pts) {
    var after = PV.after(), total = MODELS.reduce(function (a, r) { return a + r.cost; }, 0);
    var dayTok = pts.reduce(function (a, p) { return a + (p.day ? p.day.tokens : 0); }, 0), modelTok = MODELS.reduce(function (a, r) { return a + r.tokens; }, 0);
    var deg = 0, stops = MODELS.filter(function (r) { return r.cost > 0; }).map(function (r) {
      var from = deg; deg += r.cost / total * 360; return "var(--dss-p" + r.color + ") " + from.toFixed(2) + "deg " + deg.toFixed(2) + "deg";
    });
    var center = after ? "<b" + m(15) + ">" + MODELS.length + " 个模型</b><span>近 7 天</span>" : "<b" + m(15) + ">" + PV.costPartial(total, true) + "</b><span>近 7 天</span>";
    var cols = [["c-model", "模型"], ["c-sessions", "会话"], ["c-tokens", "Token"], ["c-hit", "缓存命中"]];
    if (!after) cols.push(["c-llm", "LLM", m(15)]);
    cols.push(["c-cost", "预估费用"], ["c-share", "占比"]);
    var head = "<thead><tr>" + cols.map(function (c) {
      var on = c[1] === "预估费用", inner = c[0] === "c-share" ? c[1] : '<button type="button" class="dss-sort-btn' + (on ? " on" : "") + '">' + c[1] + (on ? '<span class="dss-sort-arr">↓</span>' : "") + "</button>";
      return '<th scope="col" class="' + c[0] + '"' + (c[2] || "") + ">" + inner + "</th>";
    }).join("") + "</tr></thead>";
    var body = MODELS.map(function (r) {
      var tok = r.tokens * dayTok / modelTok, share = total ? r.cost / total * 100 : 0, out = tok * 0.0028;
      var cost = r.pending ? '<button type="button" class="dss-pending-chip sm" data-pv="drawer">待计价</button>' : '<span class="dss-cost-amt">' + PV.cny(r.cost) + "</span>";
      return '<tr class="dss-tr-mrow" data-ring="' + PV.share(share) + "|" + esc(r.name) + '"><td class="c-model"><div class="dss-tr-mname"><i class="dss-pdot" data-color="' + r.color + '"></i><span>' + esc(r.name) + "</span></div>" +
        '<div class="dss-cell-sub">' + r.provider + '</div></td><td class="c-meta">' + r.provider + " · 会话 " + r.sessions + " · " + PV.tok(tok) + " · 命中 " + Math.round(r.hit) + "%</td>" +
        '<td class="c-sessions">' + r.sessions + '</td><td class="c-tokens">' + PV.tok(tok) + '<div class="dss-cell-sub">输入 ' + PV.tok(tok - out) + " · 输出 " + PV.tok(out) + "</div></td>" +
        '<td class="c-hit">' + Math.round(r.hit) + "%</td>" + (after ? "" : '<td class="c-llm">' + PV.dur(r.llmMs) + "</td>") +
        '<td class="c-cost"><div class="dss-cost-line">' + cost + '</div></td><td class="c-share"><div class="dss-share"><span class="dss-share-bar dss-tr-share" data-color="' + r.color + '"><i style="width:' + share +
        '%"></i></span><span class="dss-share-pct">' + PV.share(share) + "</span></div></td></tr>";
    }).join("");
    var note = after ? "近 7 天 · 按费用占比" + PV.ghost(15, "6 个模型（移到环图中心）") : "近 7 天 · 6 个模型 · 按费用占比";
    var foot = after ? PV.ghost(15, "LLM 列与脚注「LLM 时长按 Token 占比从会话分摊，是近似值。」", true) : '<p class="dss-tr-foot"' + m(15) + ">LLM 时长按 Token 占比从会话分摊，是近似值。</p>";
    return '<section class="dss-tr-sec dss-tr-models"><div class="dss-tr-sec-head"><h3>模型</h3><span class="dss-tr-sec-note">' + note + "</span></div>" +
      '<div class="dss-tr-models-body"><div class="dss-tr-ring-wrap"><div class="dss-tr-ring" role="img" style="background:conic-gradient(' + stops.join(", ") + ')"><div class="dss-tr-ring-hole" id="pv-ring"' +
      (after ? ' data-default="' + esc(center) + '"' : "") + ">" + center + "</div></div></div>" +
      '<div class="dss-tr-mtable-wrap"><select class="dss-sort-narrow" aria-label="排序"><option>预估费用</option></select><table class="dss-tr-mtable">' + head + "<tbody>" + body + "</tbody></table>" + foot + "</div></div></section>";
  }
  function tools() {
    return '<div class="dss-tools dss-tr-tools"><div class="dss-seg" role="group" aria-label="范围"><button type="button" class="on">7 天</button><button type="button">30 天</button><button type="button">90 天</button></div>' +
      '<span class="dss-range-label dss-tr-range">10-15 至 10-21</span><div class="dss-tr-group"><span class="dss-tr-ctl-k">指标</span><div class="dss-seg"><button type="button" class="on">费用</button><button type="button">Token</button></div></div>' +
      '<div class="dss-popover-wrap"><button type="button" class="dss-tool-btn dss-filter-btn">' + PV.icon.filter + "<span>筛选项目</span></button></div></div>";
  }
  PV.views.trends = function () { var pts = week(); return '<div class="dss-tr">' + tools() + kpis(pts) + daily(pts) + heat() + models(pts) + "</div>"; };
})();
