// Fossil-mine panel for the inspected 2026-11-22 client (1.18.68-shell).
//
// Deliberately small: hammer count, fossil progress, a hammer budget, a gap, and the 4X switch.
// The one extra line is the planner's next swing — it is the only way to see that the run is
// aiming at untouched blocks instead of wandering over cleared ones.
//
// The frame lives in ui-shell.mjs; this file only owns the contents.
import { MineAutomation, chooseWithMode } from "./mine-automation.js?v=202612040946";
import { openToolScreen } from "./ui-shell.js?v=202612040946";

export function installMinePanel(adapter, dock) {
  if (document.getElementById("mine-panel")) return;
  const content = document.createElement("div");
  content.id = "mine-panel";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word"></div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 6px;align-items:center">
      <label style="white-space:nowrap">锤数上限</label><input name="swings" type="number" min="0" step="1" value="20" style="width:100%;min-width:0">
      <label style="white-space:nowrap">连挖轮数</label><input name="rounds" type="number" min="0" step="1" value="1" style="width:100%;min-width:0">
      <label style="white-space:nowrap">间隔 ms</label><input name="gap" type="number" min="100" step="50" value="350" style="width:100%;min-width:0">
    </div>
    <label style="display:flex;align-items:center;gap:5px;margin-top:6px;color:#cbb98f">
      <input name="quad" type="checkbox">允许 4X（1 次 = 4 锤）
    </label>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button name="run" style="flex:2">开始</button><button name="loop" style="flex:2">连续挖空</button><button name="stop" style="flex:1" disabled>停止</button>
    </div>
    <button name="open" style="width:100%;box-sizing:border-box;margin-top:6px">打开矿场界面</button>
    <div name="status" style="margin-top:5px;color:#e8d9b5;white-space:pre-line">就绪</div>
    <div name="next" style="margin-top:2px;color:#8fae8a;white-space:nowrap"></div>
    <div name="log" style="margin-top:3px;color:#9fb8d7;white-space:pre;font-size:11px;max-height:58px;overflow:hidden"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);

  const lines = [];
  const pushLine = text => {
    lines.push(text);
    if (lines.length > 4) lines.shift();
    el("log").textContent = lines.join("\n");
  };

  const render = () => {
    try {
      const s = adapter.state();
      el("values").textContent = `锤 ${s.hammerCount}   Lv.${s.mineLevel}  经验 ${s.mineExp}\n化石 ${s.dug}/${s.total}   箱 ${s.loot}`;
      if (!automation.running) {
        const move = chooseWithMode({ grid: adapter.grid(), fossilCells: s.fossilCells, use4x: el("quad").checked && s.hammerCount >= 4 });
        el("next").textContent = move
          ? `下一锤 (${move.x},${move.y}) ${move.mode} ${move.fossilDamage > 0 ? "挖化石" : "探索"} ${move.effective}`
          : s.total > 0 && s.dug >= s.total ? "化石已挖完" : "没有可挖的格子";
      } else {
        el("next").textContent = "";
      }
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
    }
  };

  function report(status) {
    const perHammer = status.hammersSpent > 0 ? (status.cleared / status.hammersSpent).toFixed(2) : "0.00";
    const rounds = status.settledRounds > 0
      ? `第 ${status.round || 1} 轮 · 已结算 ${status.settledRounds} 轮 · 宝石 +${status.gems || 0}\n`
      : "";
    el("status").textContent =
      `${status.message}\n${rounds}${status.hammersSpent} 锤 · 请求 ${status.requests ?? 0} · 有效 ${status.cleared}（${perHammer}/锤）`;
    el("run").disabled = status.running;
    el("loop").disabled = status.running;
    el("stop").disabled = !status.running;
    // Leaving the screen stops the run, so this button must not offer that mid-run.
    el("open").disabled = status.running;
    for (const field of content.querySelectorAll("input")) field.disabled = status.running;
    render();
  }

  function onEvent(event) {
    if (event.type === "send") pushLine(`→ ${event.label}  (#${event.index})`);
    else if (event.type === "recv") pushLine(`← ${event.label}  ${event.ms}ms ${event.success ? "ok" : "FAIL"}`);
    else if (event.type === "round") pushLine(`★ 第 ${event.round} 轮结算 宝石+${event.gems} 余锤${event.hammerCount}`);
    else pushLine(`✕ ${event.label}  ${event.ms}ms ${event.message}`);
  }

  const automation = new MineAutomation(adapter, report, onEvent);

  const start = async (hammers, rounds) => {
    if (automation.running) return;
    lines.length = 0;
    el("log").textContent = "";
    try {
      await automation.run({
        hammers,
        rounds,
        use4x: el("quad").checked,
        gap: Math.max(100, Number(el("gap").value) || 350),
        timeout: 15000,
        maxRequests: 2400,
      });
    } catch (error) {
      el("status").textContent = (error && error.message) || String(error);
    }
  };
  el("run").onclick = () => start(Number(el("swings").value) || 0, Number(el("rounds").value) || 0);
  // No budget and no round cap: clear floors until the hammers run out. This is the mode the
  // reward popup's 确认 button would otherwise require a tap for, once per floor.
  el("loop").onclick = () => start(0, 0);
  el("stop").onclick = () => {
    automation.stop();
    el("status").textContent = "正在停止，等待当前挥击同步";
  };

  // The fossil mine has no bottom-menu tab: it is opened from a shortcut icon, and the game's own
  // `goMine()` only calls `MinePopup.show()` after a maxWave check. That `show()` is the whole
  // opening sequence — it fetches /mine/status, builds the board and mounts MineMain — so it is the
  // only way in, not an optional convenience.
  el("open").onclick = async () => {
    if (automation.running) return;
    el("open").disabled = true;
    el("status").textContent = "正在打开矿场界面…";
    const result = await openToolScreen(adapter);
    el("status").textContent = result.ok
      ? result.already
        ? "已经在矿场界面"
        : "已打开矿场界面"
      : result.message;
    // Make way for the board — but not when nothing moved, or the "已经在矿场界面" answer would be
    // hidden by the very act of asking.
    if (result.ok && !result.already) dock.close();
    el("open").disabled = automation.running;
  };

  dock.register({
    id: "mine",
    label: "矿场",
    element: content,
    isAvailable: () => adapter.available(),
    isBusy: () => automation.running,
    refresh: render,
  });

  // Render first, stop second — see the same comment in recruit-100.mjs: the early return left the
  // panel showing the numbers it read at boot, when the user object was still empty.
  setInterval(() => {
    if (dock.isOpen()) render();
    if (!adapter.onScreen() && automation.running) automation.stop();
  }, 400);
}
