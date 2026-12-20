// 计价设置抽屉: SettingsDrawer (src/client-header.cjs) + PricingPanel 模型价格分区 (src/pricing-panel.cjs).
// 价格均为示例数值，只用来演示列表的显示方式。
(function () {
  var m = PV.m;
  // [model, provider, before main, before meta, after main, after meta]
  var ROWS = [
    ["deepseek-v4-flash", "deepseek", "分档价格 · 2 条当前规则", "", "输入 ¥1.5–3 / 输出 ¥4.5–9", "CNY · 分时段（高峰 / 非高峰）"],
    ["deepseek-v4-pro", "deepseek", "分档价格 · 2 条当前规则", "", "输入 ¥3–6 / 输出 ¥9–18", "CNY · 分时段（高峰 / 非高峰）"],
    ["MiniMax-M3", "minimax", "输入 ¥2.1 / 输出 ¥8.4", "CNY · 未限定账户类型", null, null],
    ["gpt-5.4", "openai", "分档价格 · 1 条当前规则", "", "输入 $2.5 起 / 输出 $15 起", "USD · 超过 272k 上下文加价"],
    ["gemini-3.8-flash", "google", "输入 $0.75 / 输出 $3.75", "USD · 未限定账户类型", null, null]
  ];
  function row(r, i) {
    var after = PV.after(), changed = r[4] != null;
    var main = after && changed ? r[4] : r[2], meta = after && changed ? r[5] : r[3];
    var tag = after ? (i === 0 ? PV.ghost(19, "已使用") : "") : '<span class="dss-price-used-tag"' + (i === 0 ? m(19, true) : "") + ">已使用</span>";
    return '<button type="button" class="dss-price-model-row" data-model-key="' + r[1] + "/" + r[0] + '"><span class="dss-price-model-identity"><span class="dss-price-model-line">' +
      '<span class="dss-price-model-name">' + r[0] + "</span>" + tag + '</span><span class="dss-price-model-provider">' + r[1] + "</span></span>" +
      '<span class="dss-price-model-summary"><span class="dss-price-model-price"' + (changed ? m(19) : "") + ">" + main + "</span>" +
      (meta ? '<span class="dss-price-model-meta">' + meta + "</span>" : "") + "</span></button>";
  }
  PV.drawer = function () {
    var after = PV.after();
    var catalog = after
      ? '<strong title="目录版本 2026101867"' + m(19, true) + ">当前目录 · 10-21 06:00 发布</strong>"
      : "<strong" + m(19, true) + ">当前目录 2026101867</strong>";
    var sync = '<div class="dss-price-sync"><div class="dss-price-sync-line">' + catalog + '<button type="button" class="dss-export">检查更新</button></div>' +
      '<span class="dss-price-sync-last">上次成功同步: 2026-10-21 06:12 北京时间</span></div>';
    var pending = '<section class="dss-price-pending" aria-label="待计价模型"><div class="dss-price-pending-head"><h5>待计价模型</h5><span role="status">1 个模型待计价</span></div>' +
      '<div class="dss-price-pending-list"><div class="dss-price-pending-row"><span class="dss-price-pending-id">moonshot / kimi-k3-preview</span>' +
      '<button type="button" class="dss-export">设置价格</button></div></div></section>';
    var list = '<input type="search" class="dss-price-search-input" placeholder="搜索模型或供应商" aria-label="搜索模型或供应商">' +
      '<div class="dss-price-scope" role="group" aria-label="模型价格"><button type="button" class="dss-price-scope-btn is-on" aria-pressed="true">已用模型</button>' +
      '<button type="button" class="dss-price-scope-btn" aria-pressed="false">全部模型</button></div>' +
      '<div class="dss-price-count" role="status">5 个模型 · 7 条价格规则</div><div class="dss-price-model-list">' + ROWS.map(row).join("") + "</div>";
    var repo = after ? '<p class="dss-price-muted pv-repo-line"' + m(23) + '>DSH 用量 0.5.2 · <a class="dss-price-source-link" href="#">项目仓库 · GitHub ↗</a></p>' : "";
    var nav = '<div class="dss-price-nav" role="group" aria-label="计价设置分区">' + [["模型价格", true], ["自定义规则", false], ["更新与版本", false]].map(function (s) {
      return '<button type="button" class="dss-price-nav-btn' + (s[1] ? " is-on" : "") + '" aria-pressed="' + s[1] + '">' + s[0] + "</button>";
    }).join("") + "</div>";
    return '<div class="dss-drawer-scrim" data-pv="drawer-close" aria-hidden="true"></div><aside class="dss-drawer" role="dialog" aria-modal="true" aria-labelledby="dss-drawer-title">' +
      '<div class="dss-drawer-head"><h3 id="dss-drawer-title">计价设置</h3><button type="button" class="dss-close" data-pv="drawer-close" aria-label="关闭" title="关闭">' + PV.icon.close + "</button></div>" +
      '<section class="dss-pricing" aria-label="计价设置">' + nav + '<div class="dss-drawer-body">' + sync + pending + list + repo + "</div></section></aside>";
  };
})();
