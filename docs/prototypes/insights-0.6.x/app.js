// Prototype shell: toolbar, panel render, numbered badges, item list and hash state.
(function () {
  var st = PV.state, $ = function (id) { return document.getElementById(id); };
  var VIEWS = PV.TABS;
  var VERS = [["before", "改前 0.5.4"], ["after", "改后"]], WIDTHS = [["desktop", "桌面"], ["phone", "窄屏 390"]];
  var TYPES = { view: "新视图", estimate: "含估算", insight: "新信息" };
  var esc = PV.esc;

  function seg(el, items, cur, kind) {
    el.innerHTML = items.map(function (it) {
      var on = it[0] === cur;
      return '<button type="button" data-ctl="' + kind + '" data-v="' + it[0] + '" class="' + (on ? "on" + (kind === "ver" ? " is-" + it[0] : "") : "") + '" aria-pressed="' + on + '">' + it[1] + "</button>";
    }).join("");
  }
  function marks(root) {
    var out = [];
    root.querySelectorAll("[data-pm]").forEach(function (el) {
      el.getAttribute("data-pm").split(",").forEach(function (n) { out.push({ n: n, el: el }); });
    });
    return out;
  }
  function render() {
    seg($("pv-views"), VIEWS, st.view, "view");
    seg($("pv-vers"), VERS, st.ver, "ver");
    seg($("pv-widths"), WIDTHS, st.width, "width");
    $("pv-anno").checked = st.annos;
    $("pv-bar-note").textContent = "示例数据 · 北京时间 2026-10-21 周三";
    var stage = $("pv-stage"), view = PV.views[st.view] ? st.view : "overview";
    stage.className = "pv-stage is-" + st.ver + (st.annos ? " is-annos" : "") + (st.width === "phone" ? " is-phone" : "");
    $("pv-overlay").innerHTML = '<div class="dss-panel" role="dialog" aria-labelledby="dss-title-text">' + PV.header() +
      '<div class="dss-body" id="dss-tabpanel" role="tabpanel">' + PV.views[view]() + "</div></div>";
    var extras = $("pv-extras"), fn = PV.extras[view];
    extras.className = "pv-extras dss-overlay pv-overlay" + (st.annos ? " is-annos" : "");
    extras.innerHTML = fn ? fn() : "";
    try {
      history.replaceState(null, "", "#view=" + view + "&mode=" + st.mode + "&month=" + st.month + "&ver=" + st.ver + "&w=" + st.width + "&annos=" + (st.annos ? 1 : 0));
    } catch (e) { /* file:// may refuse */ }
    syncNotes();
    requestAnimationFrame(placeBadges);
  }

  // Badges: one per number (unless data-pb), anchored to the top-left of the first visible marked element.
  function visibleRect(el) {
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return r;
  }
  function placeBadges() {
    var layer = $("pv-badges");
    layer.innerHTML = "";
    if (!st.annos || st.ver !== "after") return;
    var base = layer.getBoundingClientRect(), seen = {}, placed = [], html = "";
    marks($("pv-overlay")).forEach(function (mk) {
      if (seen[mk.n] && !mk.el.hasAttribute("data-pb")) return;
      var r = visibleRect(mk.el);
      if (!r) return;
      seen[mk.n] = true;
      var x = r.left - base.left - 9, y = r.top - base.top - 11;
      for (var i = 0; i < placed.length; i++) {
        if (Math.abs(placed[i][0] - x) < 22 && Math.abs(placed[i][1] - y) < 18) { x = placed[i][0] + 22; i = -1; }
      }
      placed.push([x, y]);
      html += '<button type="button" class="pv-badge is-after" data-note="' + mk.n + '" style="left:' + Math.max(-6, x) + "px;top:" + Math.max(-6, y) + 'px" title="查看第 ' + mk.n + ' 条说明">' + mk.n + "</button>";
    });
    layer.innerHTML = html;
  }

  function notesHtml() {
    var sum = PV.SUMMARY.map(function (s) { return "<div><b>" + s.k + "</b>" + esc(s.v) + "</div>"; }).join("");
    var list = PV.NOTES.map(function (n) {
      var chips = '<span class="pv-chip t-' + n.type + '">' + TYPES[n.type] + "</span>" + (n.host ? '<span class="pv-chip t-host">要改宿主</span>' : "");
      var rows = '<dt class="is-b">现状</dt><dd>' + esc(n.before) + '</dd><dt class="is-a">改后</dt><dd>' + esc(n.after) + "</dd>" +
        (n.why ? "<dt>原因</dt><dd>" + esc(n.why) + "</dd>" : "") + (n.data ? "<dt>数据</dt><dd>" + esc(n.data) + "</dd>" : "") +
        (n.assume ? "<dt>待定</dt><dd><b>" + esc(n.assume) + "</b></dd>" : "") + (n.try ? "<dt>试试</dt><dd>" + esc(n.try) + "</dd>" : "");
      return '<li class="pv-note" id="pv-note-' + n.n + '" data-n="' + n.n + '"><div class="pv-note-h"><span class="pv-num">' + n.n + "</span><b>" + esc(n.title) + "</b>" + chips +
        '<button type="button" class="pv-note-go" data-go="' + n.n + '">定位</button></div><dl>' + rows + "</dl></li>";
    }).join("");
    return "<h2>改动说明</h2>" + '<div class="pv-summary">' + sum + "</div>" +
      '<label class="pv-filter"><input type="checkbox" id="pv-only"> 只看当前页面涉及的条目 <span id="pv-count"></span></label><ol class="pv-list">' + list + "</ol>";
  }
  function syncNotes() {
    var here = {};
    var html = PV.withVer("after", function () { return PV.views[st.view]() + (PV.extras[st.view] ? PV.extras[st.view]() : ""); });
    html.replace(/data-pm="([^"]+)"/g, function (_, n) { n.split(",").forEach(function (x) { here[x] = true; }); });
    var count = 0;
    document.querySelectorAll(".pv-note").forEach(function (li) { var on = !!here[li.getAttribute("data-n")]; li.classList.toggle("is-off", !on); if (on) count++; });
    $("pv-count").textContent = "（当前页面 " + count + " 条）";
  }
  function flashNote(n) {
    var li = $("pv-note-" + n);
    if (!li) return;
    li.scrollIntoView({ behavior: "smooth", block: "center" });
    li.classList.add("is-flash");
    setTimeout(function () { li.classList.remove("is-flash"); }, 1800);
  }
  function goTo(n) {
    var note = PV.NOTES.filter(function (x) { return x.n === n; })[0];
    if (!note) return;
    var parts = note.go.split("/");
    st.view = parts[0]; st.ver = "after";
    if (parts[1]) st.mode = parts[1];
    render();
    var hit = marks($("pv-stage")).concat(marks($("pv-extras"))).filter(function (mk) { return mk.n === n && mk.el.getBoundingClientRect().width > 0; });
    var el = hit.length ? hit[0].el : $("pv-stage");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("pv-hit"); void el.offsetWidth; el.classList.add("pv-hit");
  }
  var toastTimer = null;
  function toast(text) {
    var el = $("pv-toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2200);
  }
  function onPanelClick(ev) {
    var a = ev.target.closest("a[href='#']");
    if (a) ev.preventDefault();
    var t = ev.target.closest("[data-pv]");
    if (!t || t.disabled) return;
    var kind = t.getAttribute("data-pv"), v = t.getAttribute("data-v");
    if (kind === "tab") st.view = v;
    else if (kind === "mode") st.mode = v;
    else if (kind === "month") {
      var list = PV.data.months, i = list.indexOf(st.month) + Number(v);
      if (i < 0 || i >= list.length) return;
      st.month = list[i];
    } else if (kind === "project") { if (PV.mode() !== "day") return; st.openProject = st.openProject === v ? null : v; }
    else if (kind === "lane") st.lanes[v] = !st.lanes[v];
    else if (kind === "open-session") { ev.stopPropagation(); return toast("这里会关闭面板，打开对话「" + t.textContent.replace(/子对话$/, "") + "」"); }
    else return;
    ev.stopPropagation();
    render();
  }
  function onRingHover(ev) {
    var hole = $("pv-ring");
    if (!hole) return;
    var row = ev.target.closest("[data-ring]");
    if (row) { var p = row.getAttribute("data-ring").split("|"); hole.innerHTML = "<b>" + esc(p[0]) + "</b><span>" + esc(p[1]) + "</span>"; hole.classList.add("is-row"); }
    else if (!ev.target.closest(".dss-tr-mtable")) { hole.innerHTML = hole.getAttribute("data-default"); hole.classList.remove("is-row"); }
  }
  function readHash() {
    var h = {};
    location.hash.replace(/^#/, "").split("&").forEach(function (kv) { var p = kv.split("="); if (p[0]) h[p[0]] = decodeURIComponent(p[1] || ""); });
    if (PV.views[h.view]) st.view = h.view;
    if (h.mode === "day" || h.mode === "month" || h.mode === "all") st.mode = h.mode;
    if (PV.data.months.indexOf(h.month) >= 0) st.month = h.month;
    if (h.ver === "before" || h.ver === "after") st.ver = h.ver;
    if (h.w === "desktop" || h.w === "phone") st.width = h.w;
    if (h.annos) st.annos = h.annos === "1";
  }
  var resizeTimer = null;
  function later() { clearTimeout(resizeTimer); resizeTimer = setTimeout(placeBadges, 80); }

  readHash();
  $("pv-notes").innerHTML = notesHtml();
  document.querySelector(".pv-bar").addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-ctl]");
    if (!b) return;
    var kind = b.getAttribute("data-ctl"), v = b.getAttribute("data-v");
    if (kind === "view") st.view = v;
    else if (kind === "ver") st.ver = v;
    else if (kind === "width") st.width = v;
    render();
  });
  $("pv-anno").addEventListener("change", function (ev) { st.annos = ev.target.checked; render(); });
  $("pv-overlay").addEventListener("click", onPanelClick);
  $("pv-extras").addEventListener("click", function (ev) { var a = ev.target.closest("a[href='#']"); if (a) ev.preventDefault(); });
  $("pv-overlay").addEventListener("mouseover", onRingHover);
  $("pv-overlay").addEventListener("toggle", later, true);
  $("pv-badges").addEventListener("click", function (ev) { var b = ev.target.closest("[data-note]"); if (b) flashNote(b.getAttribute("data-note")); });
  $("pv-notes").addEventListener("click", function (ev) { var b = ev.target.closest("[data-go]"); if (b) goTo(b.getAttribute("data-go")); });
  $("pv-notes").addEventListener("change", function (ev) { if (ev.target.id === "pv-only") $("pv-notes").classList.toggle("only-here", ev.target.checked); });
  window.addEventListener("resize", later);
  window.addEventListener("load", later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
  render();
  PV.render = render;
})();
