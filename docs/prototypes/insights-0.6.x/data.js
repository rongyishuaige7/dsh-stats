// Fictional sample data at the scale of the 10-21 real screenshots (copied from simplify-0.5.x; 9 projects, ~¥86 per day, ~97% cache hit).
// Session dev time, lane totals and per-slot cost are derived from the slot strings in data-days.js.
(function () {
  var M = 1e6, MIN = 60000, S = 1000;
  function sess(title, model, turns, steps, llm, tool, hit, inp, out, cost, extra) {
    return Object.assign({ title: title, model: model, turns: turns, steps: steps, llmMs: llm, toolMs: tool, hit: hit, input: inp, output: out, cost: cost }, extra || {});
  }
  var projects = [
    { id: "api-service", name: "api-service", path: "~/work/api-service", color: 0, main: 5, sub: 0, input: 381.2 * M, output: 1.2 * M, hit: 97.1,
      llmMs: 2 * 3600 * S + 47 * MIN, toolMs: 61 * MIN, cost: 31.12, turns: 38, steps: 412, ttft: 2.1 * S, tps: 61,
      sessions: [
        sess("重构鉴权中间件，拆出 token 校验", "deepseek-v4-flash", 14, 162, 58 * MIN + 44 * S, 19 * MIN + 2 * S, 97.4, 140.9 * M, 412 * 1e3, 11.42),
        sess("排查 webhook 重试导致的重复扣款", "deepseek-v4-flash", 11, 118, 52 * MIN + 31 * S, 21 * MIN + 40 * S, 96.8, 121.4 * M, 461 * 1e3, 10.06),
        sess("OpenAPI 文档迁移到 v3.1", "deepseek-v4-flash", 7, 79, 23 * MIN + 12 * S, 12 * MIN + 10 * S, 97.6, 71.6 * M, 231 * 1e3, 5.85),
        sess("分页游标在空结果时越界", "deepseek-v4-flash", 4, 41, 30 * MIN + 51 * S, 7 * MIN + 51 * S, 96.2, 41.9 * M, 88 * 1e3, 3.54),
        sess("清理过期的 feature flag", "deepseek-v4-flash", 2, 12, 38 * S + 300, 4 * S, 95.1, 5.4 * M, 8 * 1e3, 0.25)
      ] },
    { id: "client-dashboard", name: "client-dashboard", path: "~/work/client-dashboard", color: 1, main: 1, sub: 0, input: 368.7 * M, output: 1.1 * M, hit: 98.4,
      llmMs: 2 * 3600 * S + 6 * MIN, toolMs: 38 * MIN, cost: 24.59, turns: 24, steps: 287, ttft: 2.4 * S, tps: 57 },
    { id: "docs-site", name: "docs-site", path: "~/work/docs-site", color: 2, main: 3, sub: 1, input: 92.8 * M, output: 412 * 1e3, hit: 72.4,
      llmMs: 51 * MIN + 10 * S, toolMs: 22 * MIN, cost: 7.43, turns: 12, steps: 131, ttft: 2.6 * S, tps: 55,
      sessions: [
        sess("首页改版：新的侧栏导航", "deepseek-v4-flash", 6, 64, 24 * MIN + 5 * S, 9 * MIN + 30 * S, 74.1, 45.2 * M, 205 * 1e3, 3.61),
        sess("补齐 API 参考的示例代码", "deepseek-v4-flash", 4, 45, 17 * MIN + 40 * S, 8 * MIN + 2 * S, 70.3, 31.7 * M, 141 * 1e3, 2.58),
        sess("修复搜索索引里的死链", "deepseek-v4-flash", 2, 22, 9 * MIN + 25 * S, 4 * MIN + 28 * S, 71.8, 15.9 * M, 66 * 1e3, 1.24)
      ],
      subs: [sess("检查 120 个页面的链接", "deepseek-v4-flash", 1, 9, 2 * MIN + 12 * S, 1 * MIN, 69.2, 1.1 * M, 4 * 1e3, 0.08)] },
    { id: "mobile-app", name: "mobile-app", path: "~/work/mobile-app", color: 3, main: 4, sub: 0, input: 68.9 * M, output: 233 * 1e3, hit: 97.0,
      llmMs: 41 * MIN + 33 * S, toolMs: 14 * MIN + 10 * S, cost: 6.21, turns: 12, steps: 135, ttft: 1.8 * S, tps: 64,
      sessions: [
        sess("登录页适配深色模式", "deepseek-v4-flash", 5, 58, 17 * MIN + 2 * S, 5 * MIN + 48 * S, 97.3, 28.4 * M, 96 * 1e3, 2.31),
        sess("推送权限弹窗文案", "MiniMax-M3", 3, 31, 9 * MIN + 41 * S, 3 * MIN + 12 * S, 96.1, 15.2 * M, 52 * 1e3, 1.58),
        sess("修复 Android 返回键退出", "deepseek-v4-flash", 3, 35, 10 * MIN + 44 * S, 3 * MIN + 40 * S, 97.4, 19.8 * M, 63 * 1e3, 1.72),
        sess("首页列表卡顿排查", "MiniMax-M3", 1, 11, 4 * MIN + 6 * S, 1 * MIN + 30 * S, 96.5, 5.5 * M, 22 * 1e3, 0.60)
      ] },
    { id: "billing-worker", name: "billing-worker", path: "~/work/billing-worker", color: 4, main: 3, sub: 0, input: 101.4 * M, output: 160 * 1e3, hit: 98.1,
      llmMs: 40 * MIN, toolMs: 17 * MIN, cost: 7.94, turns: 14, steps: 104, ttft: 2.3 * S, tps: 58 },
    { id: "data-pipeline", name: "data-pipeline", path: "~/work/data-pipeline", color: 5, main: 2, sub: 0, input: 33.6 * M, output: 98 * 1e3, hit: 97.8,
      llmMs: 18 * MIN, toolMs: 9 * MIN, cost: 2.83, turns: 7, steps: 48, ttft: 2.0 * S, tps: 60 },
    { id: "infra-scripts", name: "infra-scripts", path: "~/work/infra-scripts", color: 6, main: 2, sub: 0, input: 16.8 * M, output: 51 * 1e3, hit: 96.9,
      llmMs: 9 * MIN + 12 * S, toolMs: 5 * MIN + 30 * S, cost: 1.53, turns: 4, steps: 22, ttft: 1.9 * S, tps: 62 },
    { id: "design-system", name: "design-system", path: "~/work/design-system", color: 7, main: 1, sub: 0, input: 4.3 * M, output: 15 * 1e3, hit: 96.2,
      llmMs: 3 * MIN + 41 * S, toolMs: 1 * MIN + 2 * S, cost: 0.41, turns: 2, steps: 9, ttft: 2.2 * S, tps: 59 },
    { id: "gpt-lab", name: "gpt-lab", path: "~/sandbox/gpt-lab", color: 8, main: 1, sub: 0, input: 19.3 * M, output: 72 * 1e3, hit: 95.4,
      llmMs: 6 * MIN + 30 * S, toolMs: 40 * S, cost: 4.27, turns: 2, steps: 5, ttft: 3.1 * S, tps: 48,
      sessions: [sess("gpt-5.4 长上下文检索实验", "gpt-5.4", 2, 5, 6 * MIN + 30 * S, 40 * S, 95.4, 19.3 * M, 72 * 1e3, 4.27)] },
    // Fully unpriced project: demonstrates item 8 (chip only, no duplicated "待计价" text).
    { id: "kimi-trial", name: "kimi-trial", path: "~/sandbox/kimi-trial", color: 9, main: 1, sub: 0, input: 8.9 * M, output: 30 * 1e3, hit: 94.0,
      llmMs: 4 * MIN + 12 * S, toolMs: 50 * S, cost: 0, pending: 8.9 * M, turns: 2, steps: 6, ttft: 2.8 * S, tps: 52,
      sessions: [sess("试用 kimi-k3-preview 写迁移脚本", "kimi-k3-preview", 2, 6, 4 * MIN + 12 * S, 50 * S, 94.0, 8.9 * M, 30 * 1e3, 0, { pending: 8.9 * M })] }
  ];
  // "全部" mode: lifetime totals per project (same projects, all history).
  var allProjects = [
    ["api-service", 486.37, 6012.4, 18.9, 97.0, 41 * 3600 * S + 12 * MIN, 92, 14, "10-21 18:31"],
    ["client-dashboard", 371.92, 4688.1, 14.2, 98.1, 33 * 3600 * S + 40 * MIN, 31, 0, "10-21 23:29"],
    ["docs-site", 131.68, 1704.9, 6.1, 74.8, 13 * 3600 * S + 2 * MIN, 44, 12, "10-21 15:58"],
    ["mobile-app", 118.03, 1490.2, 5.2, 96.8, 11 * 3600 * S + 51 * MIN, 39, 0, "10-21 21:14"],
    ["billing-worker", 104.55, 1356.8, 3.9, 97.9, 9 * 3600 * S + 20 * MIN, 27, 0, "10-21 11:02"],
    ["data-pipeline", 61.27, 812.6, 2.6, 97.5, 6 * 3600 * S + 5 * MIN, 18, 0, "10-21 08:24"],
    ["infra-scripts", 38.62, 512.7, 1.7, 96.4, 3 * 3600 * S + 48 * MIN, 21, 0, "10-21 06:41"],
    ["design-system", 22.14, 301.5, 1.1, 96.0, 2 * 3600 * S + 3 * MIN, 9, 0, "10-21 02:12"],
    ["gpt-lab", 13.48, 281.9, 0.9, 95.1, 1 * 3600 * S + 7 * MIN, 6, 0, "10-21 21:33"],
    ["kimi-trial", 0, 40.6, 0.1, 94.0, 1 * 3600 * S + 10 * MIN, 4, 0, "10-21 22:41"]
  ].map(function (r) { return { id: r[0], cost: r[1], tokens: r[2] * M, output: r[3] * M, hit: r[4], llmMs: r[5], main: r[6], sub: r[7], last: r[8] }; });
  allProjects.forEach(function (p) { p.input = p.tokens - p.output; });
  PV.data = { projects: projects, allProjects: allProjects, allPending: 40.6 * M, allCost: 1348.06, dayPending: 8.9 * M,
    prevDate: "10-20", dayDelta: 25 };
})();
