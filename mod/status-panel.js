// Loader status tab — the only place the loader can be inspected, because a retail WebView has no
// console and no remote debugging socket.
//
// It answers four questions that used to cost a rebuild each: which base the config came from, how
// many of the minified symbols resolved, when a source is unreachable — the actual error the request
// threw, and what kind of request can leave the page at all.
//
// Controls sit at the top of the panel on purpose. Everything a panel puts in its lower half was
// found to eat taps in this WebView while the same buttons near the top worked; keeping them high is
// the difference between a diagnostic and a decoration.
const css = `
  <div name="head" style="margin:0 0 6px;color:#e8d9b5;white-space:pre-line"></div>
  <div style="display:flex;gap:6px;margin-top:4px">
    <button name="diag" style="flex:1">链路诊断</button>
    <button name="check" style="flex:1">检查更新</button>
  </div>
  <div style="display:flex;gap:4px;margin-top:4px">
    <input name="base" placeholder="http://192.168.1.5:8138/mod/" style="flex:1;min-width:0">
  </div>
  <div style="display:flex;gap:4px;margin-top:4px">
    <button name="save" style="flex:1">保存源</button>
    <button name="reload" style="flex:1">重载</button>
    <button name="reset" style="flex:1">回快照</button>
  </div>
  <div name="bases" style="margin-top:6px;color:#9fb8d7;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto"></div>
  <div name="log" style="margin-top:4px;color:#b8a98a;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:70px;overflow:hidden"></div>`;

export function installStatusPanel(scope, dock, extra) {
  if (document.getElementById("ef2-status-panel")) return;
  const box = document.createElement("div");
  box.id = "ef2-status-panel";
  box.innerHTML = css;
  const el = name => box.querySelector(`[name="${name}"]`);

  const mod = () => window.__ef2mod || {};
  // Writing the same text every second rebuilds the text node and reflows the panel — which is a
  // reflow under the finger at the moment a tap lands, and that is how a button ends up doing
  // nothing. Only touch the DOM when the text actually changed.
  let lastHead = "";
  const render = () => {
    const state = mod();
    const installed = state.installed || {};
    const config = (extra && extra.config) || {};
    const symbols = Object.keys(scope || {}).filter(key => scope[key] !== undefined);
    const game = state.game || {};
    const update = state.update || {};
    const running = state.version || config.version || "?";
    const fileCount = Object.keys(config.files || {}).length;

    // Two version numbers matter and they answer different questions. The payload version is "which
    // build of our code is running"; the game version is "does that build still speak this bundle's
    // minified names". They are shown apart because only the second one can silently break a tool.
    const gameLine = game.mismatch
      ? `游戏 ${game.running}  ·  ⚠ 载荷按 ${game.manifest} 构建，符号可能失效`
      : `游戏 ${game.running || "?"}  ·  载荷版本匹配`;

    let updateLine;
    if (update.checking) updateLine = "更新 检查中…";
    else if (update.outcome === "updated") updateLine = `更新 已更新到 v${(update.adopted || {}).version || "?"}，重启后生效`;
    else if (update.outcome === "stale") {
      const bad = (update.stale && update.stale.cfg && update.stale.cfg.version) || "?";
      updateLine = `更新 已是最新（忽略 v${bad}：版本号更大但构建更早）`;
    }
    else if (update.outcome === "latest") updateLine = "更新 已是最新";
    else if (!update.at) updateLine = "更新 未检查（启动 5 秒后自动查）";
    else if (update.best && update.best.cfg && update.best.cfg.version !== running) {
      updateLine = `更新 远端 v${update.best.cfg.version}`;
    } else if (update.best) updateLine = "更新 已是最新";
    else updateLine = "更新 没有源回答（不影响工具）";

    const payload = state.payload || {};
    const runningFrom = payload.dir
      ? (payload.dir === "/ef2mod/" ? "快照" : "远端") + (payload.retried ? "（重试）" : "")
      : "加载中";

    const text = [
      `origin ${location.origin}`,
      `${state.status || "?"}  ·  源 ${state.from || "?"}`,
      `载荷 v${running}${state.sha ? " " + state.sha : ""}${fileCount ? " · " + fileCount + " 文件" : ""}  ·  取用 ${runningFrom}`,
      gameLine,
      `符号 ${symbols.length} 个  ·  工具 ${installed.failures ? installed.failures.length + " 个失败" : "全部就绪"}`,
      updateLine,
      symbols.length ? "" : "（符号全空：mod.json 与这个游戏版本对不上）",
      (state.log || []).slice(-4).join("\n"),
    ].filter(Boolean).join("\n");
    if (text !== lastHead) {
      lastHead = text;
      el("head").textContent = text;
    }
  };

  // How far a request gets is not one question but four. A cross-origin fetch must clear CORS, MIME
  // and whatever the shell does to requests; a classic <script> needs neither CORS nor MIME; a
  // stylesheet needs no CORS either; an <img> asks only that the bytes arrive. Running one URL of
  // each shape through the same host separates "the network is shut" from "this one API is".
  const load = (kind, url) => new Promise(resolve => {
    let done = false;
    const finish = text => { if (!done) { done = true; resolve(text); } };
    const timer = setTimeout(() => finish("timeout"), 8000);
    let node;
    if (kind === "script") {
      node = document.createElement("script");
      node.src = url;
    } else if (kind === "img") {
      node = new Image();
      node.src = url;
    } else {
      node = document.createElement("link");
      node.rel = "stylesheet";
      node.href = url;
    }
    node.onload = () => { clearTimeout(timer); finish("ok"); };
    node.onerror = () => { clearTimeout(timer); finish("error"); };
    if (kind === "link" || kind === "script") (document.head || document.documentElement).appendChild(node);
  });

  const viaFetch = async url => {
    const began = Date.now();
    try {
      const response = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + began, { cache: "no-store" });
      const text = await response.text();
      return `${response.status} ${Date.now() - began}ms ${text.slice(0, 30).replace(/\s+/g, " ")}`;
    } catch (error) {
      return `✗ ${(error && error.message) || error}`;
    }
  };

  el("diag").onclick = async event => {
    event.stopPropagation();
    el("bases").textContent = "诊断中…（最多 40 秒）";
    const lan = String(el("base").value || "").trim() ||
      (mod().bases || []).find(base => /^http:\/\//.test(base) && base !== location.origin) || "";
    const rows = [];
    rows.push(["fetch  jsdelivr json ", await viaFetch("https://cdn.jsdelivr.net/npm/jquery@3.7.1/package.json")]);
    rows.push(["script jsdelivr js   ", await load("script", "https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js")]);
    rows.push(["link   jsdelivr css  ", await load("link", "https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css")]);
    rows.push(["img    jsdelivr png  ", await load("img", "https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f600.png")]);
    if (lan) {
      rows.push(["fetch  lan json     ", await viaFetch(lan.replace(/\/?$/, "/") + "mod.json")]);
      rows.push(["script lan js       ", await load("script", lan.replace(/\/?$/, "/") + "ef2mod.js")]);
    }
    try { delete window.$; delete window.jQuery; } catch (_) { /* the probe's own leftovers */ }
    el("bases").textContent = rows.map(([what, got]) => `${what} ${got}`).join("\n");
  };

  // The same question the loader asks on every launch, run on demand. It prints every source with the
  // version it answered, because "no update" and "the mirror is dead" look identical from the outside
  // and only one of them is fine.
  el("check").onclick = async event => {
    event.stopPropagation();
    const api = mod();
    if (typeof api.checkUpdate !== "function") {
      el("bases").textContent = "✗ 这个载荷没有 checkUpdate（运行的是旧版本）";
      return;
    }
    el("bases").textContent = "检查所有源…";
    let found = null;
    try {
      found = await api.checkUpdate({ force: true });
    } catch (error) {
      el("bases").textContent = "✗ " + ((error && error.message) || error);
      return;
    }
    const report = (api.update && api.update.report) || [];
    const lines = report.map(([base, got]) => (String(got).slice(0, 1) === "✗" ? "  " : "✓ ") + base + "\n    " + got);
    const head = found
      ? `↓ v${found.cfg.version} 已写入，正在重载…`
      : report.length
        ? "没有可采纳的新版本（只有更新的才会被采用）"
        : "没有可用的源";
    el("bases").textContent = head + "\n" + lines.join("\n");
  };


  // Saving a source used to write `ef2mod.base` and reload, but the loader only trusts a saved base
  // when `ef2mod.cfg` sits next to it — and that is written by a download, never by hand. So the
  // reload read the snapshot again and the new source was silently ignored. Now the source's own
  // manifest is fetched first and checked the way the loader checks it, and both keys are written
  // together. A source older than what is running is still allowed — picking it is the user's call —
  // but the version it answered is printed first, so a downgrade is a decision and not a surprise.
  el("save").onclick = async event => {
    event.stopPropagation();
    const value = String(el("base").value || "").trim();
    if (!value) return;
    const base = value.replace(/\/?$/, "/");
    el("bases").textContent = "读取 " + base + "mod.json …";
    try {
      const response = await fetch(base + "mod.json?t=" + Date.now(), { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const cfg = await response.json();
      if (!cfg || !cfg.symbols) throw new Error("mod.json 里没有 symbols");
      const state = mod();
      const running = state.version || "";
      const notes = [];
      if (running && cfg.version !== running) notes.push(`当前运行 v${running}`);
      const game = state.game || {};
      if (cfg.game && game.running && cfg.game !== game.running) {
        notes.push(`⚠ 按游戏 ${cfg.game} 构建，这台是 ${game.running}`);
      }
      window.localStorage.setItem("ef2mod.base", base);
      window.localStorage.setItem("ef2mod.cfg", JSON.stringify(cfg));
      window.localStorage.removeItem("ef2mod.cfgAt");
      window.localStorage.removeItem("ef2mod.tried");
      el("bases").textContent =
        `✓ ${base}\nv${cfg.version || "?"}${cfg.sha ? " " + cfg.sha : ""}` +
        (cfg.game ? " · 游戏 " + cfg.game : "") +
        (notes.length ? "\n  " + notes.join("\n  ") : "") +
        "\n重载中…";
      setTimeout(() => location.reload(), 800);
    } catch (error) {
      el("bases").textContent = "✗ " + base + "\n  " + ((error && error.message) || error);
    }
  };

  el("reset").onclick = event => {
    event.stopPropagation();
    try {
      window.localStorage.removeItem("ef2mod.base");
      window.localStorage.removeItem("ef2mod.cfgAt");
      window.localStorage.removeItem("ef2mod.cfg");
      window.localStorage.removeItem("ef2mod.tried");
    } catch (_) { /* ignore */ }
    location.reload();
  };

  el("reload").onclick = event => {
    event.stopPropagation();
    try { window.localStorage.removeItem("ef2mod.cfgAt"); } catch (_) { /* ignore */ }
    location.reload();
  };

  try { el("base").value = window.localStorage.getItem("ef2mod.base") || ""; } catch (_) { /* ignore */ }
  const state = mod();
  el("bases").textContent = [].concat(state.bases || [])
    .map(base => (base === state.dir ? "▶ " : "  ") + base)
    .join("\n") || "（没有可用的源）";
  // Never let a rendering fault keep the tab unregistered: this panel is the only place a failure can
  // be read on a retail phone, so it has to survive its own bugs.
  const safeRender = () => {
    try {
      render();
    } catch (error) {
      try {
        el("head").textContent = "状态页渲染失败：" + ((error && error.message) || error);
      } catch (_) { /* nothing left to report into */ }
    }
  };
  safeRender();
  setInterval(safeRender, 1000);

  dock.register({
    id: "status",
    label: "ef2",
    element: box,
    isAvailable: () => true,
    refresh: render,
  });
}
