// Half-hour slot strings (each digit = 5-minute units, 6 = a full slot) and the all-history day list.
// Lane totals, session dev time, the 10-21 day total, matrix rows, heatmap and streaks are all derived here.
(function () {
  var D = PV.data, MIN = 60000;
  var sum = function (a, b) { return a + b; };
  var firstIndex = function (arr) { for (var i = 0; i < arr.length; i++) if (arr[i] > 0) return i; return -1; };
  var lastIndex = function (arr) { for (var i = arr.length - 1; i >= 0; i--) if (arr[i] > 0) return i; return -1; };
  function slots(spec) {
    var out = new Array(48).fill(0);
    spec.forEach(function (run) { String(run[1]).split("").forEach(function (ch, i) { out[run[0] + i] = Number(ch); }); });
    return out;
  }
  var SPECS = {
    "api-service": [[[32, "666665"]], [[26, "66665"]], [[19, "56664"]], [[2, "55543"]], [[0, "21"]]],
    "client-dashboard": [[[18, "566"], [24, "45666"], [34, "6666"], [40, "5666665"]]],
    "docs-site": [[[14, "4566"]], [[38, "465"]], [[31, "34"]]],
    "docs-site:sub": [[[38, "2"]]],
    "mobile-app": [[[42, "566"]], [[36, "34"]], [[22, "456"]], [[10, "3"]]],
    "billing-worker": [[[8, "4566"]], [[12, "35"]], [[20, "2"]]],
    "data-pipeline": [[[15, "34"]], [[11, "2"]]],
    "infra-scripts": [[[12, "3"]], [[13, "2"]]],
    "design-system": [[[4, "2"]]],
    "gpt-lab": [[[42, "32"]]],
    "kimi-trial": [[[44, "43"]]]
  };
  var TITLES = {
    "client-dashboard": ["仪表盘图表改用 Canvas 渲染"],
    "billing-worker": ["账单导出加上时区", "重试队列的退避上限", "补一条迁移脚本"],
    "data-pipeline": ["每日聚合任务改成增量", "修正分区字段类型"],
    "infra-scripts": ["备份脚本支持 R2", "清理旧的 CI 缓存"],
    "design-system": ["按钮 focus 样式对齐"]
  };
  D.projects.forEach(function (p) {
    var specs = SPECS[p.id];
    if (!p.sessions) {
      var units = specs.map(function (s) { return slots(s).reduce(sum, 0); });
      var total = units.reduce(sum, 0);
      p.sessions = specs.map(function (s, i) {
        var w = units[i] / total;
        return { title: TITLES[p.id][i], model: p.id === "billing-worker" ? "deepseek-v4-pro" : "deepseek-v4-flash",
          turns: Math.max(1, Math.round(p.turns * w)), steps: Math.max(1, Math.round(p.steps * w)), llmMs: p.llmMs * w, toolMs: p.toolMs * w,
          hit: p.hit, input: p.input * w, output: p.output * w, cost: p.cost * w };
      });
    }
    p.sessions.forEach(function (s, i) { s.slots = slots(specs[i]); });
    (p.subs || []).forEach(function (s, i) { s.subagent = true; s.slots = slots(SPECS[p.id + ":sub"][i]); });
    var all = p.sessions.concat(p.subs || []);
    all.forEach(function (s) { var last = lastIndex(s.slots); s.dev = s.slots.reduce(sum, 0) * 5 * MIN; s.end = last * 30 + s.slots[last] * 5; });
    p.lane = s48(function (k) { return Math.min(6, Math.max.apply(null, all.map(function (s) { return s.slots[k]; }))); });
    p.dev = p.lane.reduce(sum, 0) * 5 * MIN;
    p.first = firstIndex(p.lane); p.last = lastIndex(p.lane);
    p.models = all.map(function (s) { return s.model; }).filter(function (m, i, arr) { return arr.indexOf(m) === i; });
    p.laneSum = p.lane.reduce(sum, 0);
  });
  function s48(fn) { return new Array(48).fill(0).map(function (_, k) { return fn(k); }); }
  D.dayUnion = s48(function (k) { return Math.min(6, D.projects.reduce(function (a, p) { return a + p.lane[k]; }, 0)); });
  D.dayDev = D.dayUnion.reduce(sum, 0) * 5 * MIN;
  D.dayFirst = firstIndex(D.dayUnion); D.dayLast = lastIndex(D.dayUnion);
  D.slotCost = s48(function (k) { return D.projects.reduce(function (a, p) { return a + (p.laneSum ? p.cost * p.lane[k] / p.laneSum : 0); }, 0); });
  D.slotPartial = s48(function (k) { return D.projects.some(function (p) { return p.pending && p.lane[k] > 0; }); });
  D.dayTokens = D.projects.reduce(function (a, p) { return a + p.input + p.output; }, 0);
  D.allTokens = D.allProjects.reduce(function (a, p) { return a + p.tokens; }, 0);
  // All-history days with any activity: [MM-DD, dev minutes, first slot, last slot, tool-only].
  var DAYS = [
    ["10-20", 412, 2, 46], ["10-19", 305, 18, 44], ["10-18", 188, 20, 40], ["10-17", 356, 16, 46], ["10-14", 268, 18, 45], ["10-13", 341, 14, 47],
    ["10-12", 97, 22, 30], ["10-10", 415, 10, 47], ["10-09", 233, 18, 42], ["10-08", 156, 20, 38], ["10-03", 274, 16, 44], ["10-02", 198, 18, 40],
    ["09-28", 62, 28, 33], ["09-21", 1, 30, 30, true], ["09-20", 288, 16, 44], ["09-19", 331, 14, 46], ["09-18", 245, 18, 43], ["09-17", 402, 8, 47],
    ["09-16", 187, 20, 39], ["09-15", 144, 22, 36], ["09-14", 96, 26, 34], ["09-12", 1, 40, 40, true], ["09-11", 1, 18, 18, true], ["09-07", 222, 18, 42],
    ["09-02", 133, 20, 34], ["08-27", 75, 26, 33], ["08-20", 117, 18, 31], ["08-14", 48, 30, 35]
  ];
  var FIXED = { "10-17": 61.20, "10-18": 28.45, "10-19": 74.82, "10-20": 69.13 };
  var PARTIAL = { "10-13": true, "09-19": true };
  var seed = 7;
  var rnd = function () { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  var days = DAYS.map(function (d) {
    var n = d[3] - d[2] + 1, avg = Math.min(6, d[1] / 5 / n);
    var cells = s48(function (k) { return k < d[2] || k > d[3] ? 0 : d[4] ? 1 : Math.max(0, Math.min(6, Math.round(avg + (rnd() - 0.45) * 3))); });
    var colors = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(function () { return rnd() < 0.34; }).slice(0, 4);
    if (!colors.length) colors = [Math.floor(rnd() * 9)];
    return { md: d[0], minutes: d[1], tool: !!d[4], cells: cells, mix: colors.map(function (c) { return { color: c, w: 1 + rnd() * 4 }; }), cost: FIXED[d[0]], partial: !!PARTIAL[d[0]] };
  });
  days.unshift({ md: "10-21", minutes: D.dayDev / MIN, tool: false, cells: D.dayUnion, cost: 86.33, partial: true, tokens: D.dayTokens,
    mix: D.projects.map(function (p) { return { color: p.color, w: p.laneSum }; }) });
  var fixedTotal = days.reduce(function (a, d) { return a + (d.cost || 0); }, 0);
  var restMin = days.reduce(function (a, d) { return a + (d.cost == null && !d.tool ? d.minutes : 0); }, 0);
  var perToken = D.allTokens / D.allCost;
  days.forEach(function (d) {
    if (d.tool) { d.cost = 0; d.tokens = 0; return; }
    if (d.cost == null) d.cost = (D.allCost - fixedTotal) * d.minutes / restMin;
    if (d.tokens == null) d.tokens = d.cost * perToken;
    d.level = function (k) { var v = d.cells[k]; return v === 0 ? 0 : v <= 2 ? 1 : v === 3 ? 2 : v <= 5 ? 3 : 4; };
  });
  days.forEach(function (d) { d.date = "2026-" + d.md; d.idx = dayIndex(d.date); if (!d.level) d.level = function (k) { return d.cells[k] ? 1 : 0; }; });
  function dayIndex(date) { var p = date.split("-").map(Number); return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000); }
  PV.dayIndex = dayIndex;
  PV.dateOf = function (idx) { var d = new Date(idx * 86400000); return d.getUTCFullYear() + "-" + PV.pad(d.getUTCMonth() + 1) + "-" + PV.pad(d.getUTCDate()); };
  D.days = days;
  D.byIdx = {}; days.forEach(function (d) { D.byIdx[d.idx] = d; });
  D.todayIdx = dayIndex("2026-10-21"); D.firstIdx = dayIndex("2026-08-14");
  function streak(pred) {
    var best = 0, run = 0, bestEnd = null;
    for (var i = D.firstIdx; i <= D.todayIdx; i++) { var d = D.byIdx[i]; if (d && pred(d)) { run++; if (run > best) { best = run; bestEnd = i; } } else run = 0; }
    return { len: best, start: bestEnd - best + 1, end: bestEnd };
  }
  var total = days.reduce(function (a, d) { return a + d.minutes; }, 0) * MIN;
  D.range = { spanDays: D.todayIdx - D.firstIdx + 1, total: total,
    anyDays: days.length, tokenDays: days.filter(function (d) { return !d.tool; }).length,
    anyStreak: streak(function () { return true; }), tokenStreak: streak(function (d) { return !d.tool; }) };
})();
