// "100 连" for the inspected 2026-11-22 client (1.18.68-shell).
//
// C — the refresh → buy-all loop from recruit-automation.mjs, strictly serial: one request in
// flight at a time, and the next one leaves only after the previous reply has arrived, been
// accepted and its effect read back. The request log below shows that hand-off for every request.
//
// B (the client's own batch purchase) is deliberately absent: the server answers massiveSize = 1,
// so unlocking it buys one hero for 10000 gems. Measured against the live server, not guessed.
//
// The frame (corner toggle, tabs, folding) lives in ui-shell.mjs; this file only owns the contents.
import { RecruitAutomation } from "./recruit-automation.js?v=202612051203";
import { openToolScreen } from "./ui-shell.js?v=202612051203";

const ROUNDS_KEY = "ef2recruit.rounds";
const DEFAULT_ROUNDS = 100;

export function installRecruit100(adapter, dock) {
  if (document.getElementById("recruit-100")) return;
  const content = document.createElement("div");
  content.id = "recruit-100";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word"></div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 6px;align-items:center">
      <label style="white-space:nowrap">批量招募轮数</label><input name="rounds" type="number" min="1" step="1" value="${DEFAULT_ROUNDS}" style="width:100%;min-width:0">
      <label style="white-space:nowrap">钻石预算</label><input name="gems" type="number" min="1" step="1" value="50000" style="width:100%;min-width:0">
      <label style="white-space:nowrap">勋章预算</label><input name="medals" type="number" min="1" step="1" value="200000" style="width:100%;min-width:0">
      <label style="white-space:nowrap">请求间隔ms</label><input name="gap" type="number" min="100" step="50" value="400" style="width:100%;min-width:0">
    </div>
    <label style="display:flex;align-items:center;gap:5px;margin-top:6px;color:#cbb98f">
      <input name="medalOnly" type="checkbox">只买勋章商品
    </label>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button name="c" style="flex:3">开始</button><button name="stop" style="flex:2" disabled>停止</button>
    </div>
    <button name="open" style="width:100%;box-sizing:border-box;margin-top:6px">打开招募界面</button>
    <div name="status" style="margin-top:5px;color:#e8d9b5">就绪</div>
    <div name="log" style="margin-top:3px;color:#9fb8d7;white-space:pre;font-size:11px;max-height:62px;overflow:hidden"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);
  const roundsInput = el("rounds");
  try {
    const saved = Number(window.localStorage.getItem(ROUNDS_KEY));
    if (Number.isSafeInteger(saved) && saved > 0) roundsInput.value = String(saved);
  } catch (_) {}
  const saveRounds = () => {
    const rounds = Number(roundsInput.value);
    if (Number.isSafeInteger(rounds) && rounds > 0) {
      try { window.localStorage.setItem(ROUNDS_KEY, String(rounds)); } catch (_) {}
    }
    return rounds;
  };
  roundsInput.addEventListener("change", saveRounds);

  const lines = [];
  const pushLine = text => {
    lines.push(text);
    if (lines.length > 4) lines.shift();
    el("log").textContent = lines.join("\n");
  };

  const render = () => {
    try {
      const s = adapter.state();
      el("values").textContent = `钻石 ${s.gem}   勋章 ${s.medal}\n仓库 ${s.heroes}（${s.kinds} 种）`;
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
    }
  };

  const report = status => {
    const stopping = status.running && automation.stopRequested;
    el("status").textContent = stopping ? "正在停止，等待当前请求同步" :
      `${status.message} · 英雄 ${status.obtained ?? 0} · ${status.completed} 轮 · 请求 ${status.requests ?? 0}` +
      (status.healed ? ` · 自愈 ${status.healed}` : "") +
      ` · 钻石 ${status.gemSpent} · 勋章 ${status.medalSpent}`;
    el("c").disabled = status.running;
    el("stop").disabled = !status.running || stopping;
    // Leaving the screen stops the run (see the watch below), so the button must not offer that
    // mid-run.
    el("open").disabled = status.running;
    for (const field of content.querySelectorAll("input")) field.disabled = status.running;
    updateNative?.(status.running, stopping);
  };

  const onEvent = event => {
    if (event.type === "send") pushLine(`→ ${event.label}  (#${event.index})`);
    else if (event.type === "recv") pushLine(`← ${event.label}  ${event.ms}ms ${event.success ? "ok" : "FAIL"}`);
    else if (event.type === "warn") pushLine(`! ${event.label} 响应异常，准备对账`);
    else if (event.type === "reconcile") pushLine(`⋯ 对账 ${event.label} #${event.attempt}（等 ${event.wait}ms）`);
    else if (event.type === "healed") pushLine(`✓ ${event.label} 其实已到账`);
    else pushLine(`✕ ${event.label}  ${event.ms}ms ${event.message}`);
  };

  const automation = new RecruitAutomation(adapter, report, onEvent);

  let updateNative;
  const start = async (native = false) => {
    if (automation.running) return;
    lines.length = 0;
    el("log").textContent = "";
    try {
      if (!adapter.onScreen()) throw new Error("请先打开招募界面");
      if (adapter.isPending?.()) throw new Error("招募请求尚未完成，请稍后再试");
      const rounds = saveRounds();
      await automation.run({
        rounds,
        gemBudget: Number(el("gems").value),
        medalBudget: Number(el("medals").value),
        gap: Math.max(100, Number(el("gap").value) || 400),
        timeout: 60000,
        maxRequests: Math.min(Number.MAX_SAFE_INTEGER, Math.max(400, 8 * rounds)),
        medalOnly: el("medalOnly").checked,
      });
    } catch (error) {
      el("status").textContent = (error && error.message) || String(error);
    }
    if (native && adapter.onScreen()) {
      try { adapter.showBatchResult?.(el("status").textContent); } catch (_) {}
    }
  };
  el("c").onclick = () => start();
  const stop = () => {
    if (!automation.running || automation.stopRequested) return;
    automation.stop();
    report(automation.status());
  };
  el("stop").onclick = stop;

  // The walk menu → 英雄 → 招募 is the one part of this tool that still needs the player. Handing it
  // to the game's navigation also means the panel is usable from a cold start, where the recruit
  // sub-view has never been built and the tab used to stay hidden.
  el("open").onclick = async () => {
    if (automation.running) return;
    el("open").disabled = true;
    el("status").textContent = "正在打开招募界面…";
    const result = await openToolScreen(adapter);
    el("status").textContent = result.ok
      ? result.already
        ? "已经在招募界面"
        : "已打开招募界面"
      : result.message;
    // The panel covers the left third of the screen, and the player opened the screen to look at
    // it — step aside. Not on the `already` path though: nothing moved, so closing would just hide
    // the "已经在招募界面" answer.
    if (result.ok && !result.already) dock.close();
    el("open").disabled = automation.running;
  };

  dock.register({
    id: "recruit",
    label: "招募",
    element: content,
    isAvailable: () => adapter.available(),
    isBusy: () => automation.running,
    refresh: render,
  });

  try {
    updateNative = adapter.mountBatchButton?.(() => automation.running ? stop() : start(true));
  } catch (error) {
    el("status").textContent = "原生批量招募按钮未加载：" + ((error && error.message) || error);
  }

  // Leaving the recruit screen must stop the loop: the panel is gone, so an error would be silent.
  // Render first, stop second. The early return used to skip the refresh whenever the recruit screen
  // was closed — the common case — so the panel kept whatever it had read at boot, before login had
  // filled the user object: 钻石/勋章 showed 0 until the player happened to open 招募.
  setInterval(() => {
    if (dock.isOpen()) render();
    if (!adapter.onScreen() && automation.running) automation.stop();
  }, 400);
}
