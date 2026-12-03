// Mailbox tab for the dock.
//
// Split out of the shop tab on purpose: collecting is not part of buying. The box fills from every
// source in the game (shop purchases, roulette, ranking rewards, events), so it needs to be
// collectable on its own without arming a purchase loop.
//
// The list underneath is read-only. It exists to answer "what is stuck in there", because the
// interesting case is not the spam — it is the one payment mail the server refuses, which blocks
// nothing but silently keeps the reward.
import { MailAutomation } from "./mail-automation.js?v=202612040054";

export function installMailPanel(adapter, dock) {
  if (document.getElementById("mail-panel")) return;
  const content = document.createElement("div");
  content.id = "mail-panel";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word"></div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 6px;align-items:center">
      <label style="white-space:nowrap">轮数</label><input name="rounds" type="number" min="1" step="1" value="4" style="width:100%;min-width:0">
      <label style="white-space:nowrap">间隔 ms</label><input name="gap" type="number" min="100" step="50" value="400" style="width:100%;min-width:0">
    </div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button name="peek" style="flex:2">刷新</button><button name="run" style="flex:3">循环收件</button><button name="stop" style="flex:2" disabled>停止</button>
    </div>
    <div style="display:flex;gap:6px;margin-top:4px">
      <button name="claim" style="flex:1">收全部普通邮件</button>
    </div>
    <div name="status" style="margin-top:5px;color:#e8d9b5;white-space:pre-line">就绪</div>
    <div name="list" style="margin-top:3px;color:#9fb8d7;white-space:pre-wrap;word-break:break-all;font-size:11px;max-height:80px;overflow:hidden"></div>
    <div name="log" style="margin-top:2px;color:#b8a98a;white-space:pre;font-size:11px;max-height:46px;overflow:hidden"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);

  const lines = [];
  const pushLine = text => {
    lines.push(text);
    if (lines.length > 3) lines.shift();
    el("log").textContent = lines.join("\n");
  };

  const render = () => {
    try {
      const s = adapter.state();
      el("values").textContent =
        `普通 ${s.gameTotal}（待领 ${s.gamePending}）   支付 ${s.paymentTotal}（待领 ${s.paymentPending}）\n` +
        (s.error ? `查询失败：${s.error}` : s.note || `待领合计 ${s.pending} 封`);
      el("list").textContent = s.head.length
        ? s.head.map(line => String(line).slice(0, 34)).join("\n")
        : `（无待领邮件）${s.preview || ""}`;
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
    }
  };

  const report = status => {
    el("status").textContent =
      `${status.message}\n已领 ${status.claimed} 封 · 剩 ${status.remaining} 封 · 请求 ${status.requests ?? 0}`;
    el("run").disabled = status.running;
    el("peek").disabled = status.running;
    el("claim").disabled = status.running;
    el("stop").disabled = !status.running;
    for (const field of content.querySelectorAll("input")) field.disabled = status.running;
    render();
  };

  const onEvent = event => {
    if (event.type === "send") pushLine(`→ ${event.label}  (#${event.index})`);
    else if (event.type === "recv") pushLine(`← ${event.label}  ${event.ms}ms ${event.success ? "ok" : "FAIL"}`);
    else if (event.type === "refused") pushLine(`✕ ${event.label} 被拒绝`);
    else if (event.type === "error") pushLine(`✕ ${event.label}  ${event.message}`);
  };

  const automation = new MailAutomation(adapter, report, onEvent);

  let lastQuery = 0;
  let querying = false;
  const peek = async () => {
    if (querying || automation.running) return;
    if (Date.now() - lastQuery < 3000) return;
    querying = true;
    lastQuery = Date.now();
    try {
      await adapter.refresh();
    } catch (_) {
      /* the panel keeps the previous counts; the run will surface the real error */
    }
    querying = false;
    render();
  };
  el("peek").onclick = event => {
    event.stopPropagation();
    lastQuery = 0;
    peek();
  };

  el("claim").onclick = async event => {
    event.stopPropagation();
    if (automation.running) return;
    el("claim").disabled = true;
    el("status").textContent = "正在领取普通邮件…";
    try {
      const response = await adapter.claimAll();
      el("status").textContent = response && response.success ? "普通邮件已领取" : "领取失败，见日志";
      pushLine(response && response.success ? "✉ 已领取普通邮件" : "✕ 领取被拒绝");
      lastQuery = 0;
      await peek();
    } catch (error) {
      el("status").textContent = (error && error.message) || String(error);
    }
    el("claim").disabled = false;
  };

  el("run").onclick = async () => {
    if (automation.running) return;
    lines.length = 0;
    el("log").textContent = "";
    try {
      await automation.run({
        rounds: Math.max(1, Number(el("rounds").value) || 1),
        gap: Math.max(100, Number(el("gap").value) || 400),
        timeout: 20000,
        maxRequests: 400,
      });
    } catch (error) {
      el("status").textContent = (error && error.message) || String(error);
    }
  };
  el("stop").onclick = () => {
    automation.stop();
    el("status").textContent = "正在停止，等待当前请求同步";
  };

  dock.register({
    id: "mail",
    label: "邮件",
    element: content,
    // Mail is global: the service answers on any screen, so unlike the shop tab this one does not
    // need a particular view to be open.
    isAvailable: () => adapter.available(),
    isBusy: () => automation.running,
    refresh: () => {
      render();
      peek();
    },
  });

  setInterval(() => {
    if (dock.isOpen()) render();
  }, 900);
}
