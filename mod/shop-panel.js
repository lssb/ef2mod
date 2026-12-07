// Shop tab for the dock.
//
// Scope is the 礼包 + 限时 tabs (main=0, sub in {0,1}); 普通 is skipped by rule. The list underneath
// is read-only: it shows what the loop is about to buy and how much of each limit is left. Mail is
// its own tab now — collecting is not part of buying, and payment mail needs a different claim path.
import { ShopAutomation } from "./shop-automation.js?v=202612071851";

export function installShopPanel(adapter, dock) {
  if (document.getElementById("shop-panel")) return;
  const content = document.createElement("div");
  content.id = "shop-panel";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word"></div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 6px;align-items:center">
      <label style="white-space:nowrap">轮数</label><input name="rounds" type="number" min="1" step="1" value="30" style="width:100%;min-width:0">
      <label style="white-space:nowrap">粉钻预算</label><input name="budget" type="number" min="0" step="1000" value="1000000" style="width:100%;min-width:0">
      <label style="white-space:nowrap">间隔 ms</label><input name="gap" type="number" min="100" step="50" value="500" style="width:100%;min-width:0">
    </div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button name="peek" style="flex:2">刷新清单</button><button name="run" style="flex:3">买空礼包+限时</button><button name="stop" style="flex:2" disabled>停止</button>
    </div>
    <div name="status" style="margin-top:5px;color:#e8d9b5;white-space:pre-line">就绪</div>
    <div name="list" style="margin-top:3px;color:#9fb8d7;white-space:pre-wrap;word-break:break-all;font-size:11px;max-height:92px;overflow:hidden"></div>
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
      const offers = adapter.offers() || [];
      const red = offers.filter(offer => Number(offer.price) > 0 && Number(offer.left) > 0);
      // maxPurchase is not published for most products (it comes through as 0 = unknown), so a
      // "times remaining" figure would be a guess. The estimate therefore counts one purchase each
      // and says so, instead of multiplying by a made-up limit.
      const total = red.reduce((sum, offer) => sum + Number(offer.price), 0);
      const skipped = Number(s.filtered) || 0;
      // Three short lines instead of one long one. The old single line was 40+ characters of
      // interpolated text with no wrapping, so it ran straight out of a 268px panel and over the
      // game — and the longer the account's gem count, the worse it got. Even split in two the second
      // line landed at 249 of 250 usable pixels, which is not a fix, it is a delay: one more digit
      // and it wraps mid-phrase. Each line below is short by construction; the wrap style is the net.
      el("values").textContent = [
        `粉钻 ${s.redGem} · 礼包+限时 ${red.length} 件`,
        s.error ? `配置 ${s.products} 件 · 查询失败：${s.error}` : `各买一次约 ${total} 粉钻`,
        skipped ? `另 ${skipped} 件普通按规则跳过` : "",
      ].filter(Boolean).join("\n");
      el("list").textContent = red.length
        ? red.slice(0, 5).map(offer => `${String(offer.name).slice(0, 10)} ${offer.price} 购${offer.bought ?? 0}/${offer.limit || "∞"}`).join("\n")
        : s.error ? "" : s.preview || "未查询";
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
    }
  };

  const report = status => {
    el("status").textContent =
      `${status.message}\n已买 ${status.buys} 件 · 花 ${status.spent} 粉钻 · 请求 ${status.requests ?? 0}` +
      (status.healed ? ` · 自愈 ${status.healed}` : "");
    el("run").disabled = status.running;
    el("peek").disabled = status.running;
    el("stop").disabled = !status.running;
    for (const field of content.querySelectorAll("input")) field.disabled = status.running;
    render();
  };

  const onEvent = event => {
    if (event.type === "send") pushLine(`→ ${event.label}  (#${event.index})`);
    else if (event.type === "recv") pushLine(`← ${event.label}  ${event.ms}ms ${event.success ? "ok" : "FAIL"}`);
    else if (event.type === "refused") pushLine(`✕ ${event.label} 被拒绝`);
    else if (event.type === "skip") pushLine(`· ${event.label}`);
    else if (event.type === "warn") pushLine(`! ${event.label} 响应异常，准备对账`);
    else if (event.type === "reconcile") pushLine(`⋯ 对账 ${event.label} #${event.attempt}`);
    else if (event.type === "healed") pushLine(`✓ ${event.label} 其实已买成`);
    else if (event.type === "error") pushLine(`✕ ${event.label}  ${event.message}`);
  };

  const automation = new ShopAutomation(adapter, report, onEvent);

  // The offer list only exists after a refresh — getAvailProducts(1) is what stamps `active` on the
  // red-gem products. Without this the tab would sit at "0 件" until the user started a run, which
  // reads like "the shop is empty" when it means "nobody asked yet".
  let lastQuery = 0;
  let querying = false;
  const peek = async () => {
    if (querying || automation.running) return;
    if (Date.now() - lastQuery < 4000) return;
    querying = true;
    lastQuery = Date.now();
    try {
      await adapter.refresh();
    } catch (_) {
      /* The adapter surfaces the reason in its state. */
    }
    querying = false;
    render();
  };
  el("peek").onclick = event => {
    event.stopPropagation();
    lastQuery = 0;
    peek();
  };

  el("run").onclick = async () => {
    if (querying || automation.running) return;
    lines.length = 0;
    el("log").textContent = "";
    try {
      await automation.run({
        rounds: Math.max(1, Number(el("rounds").value) || 1),
        budget: Math.max(0, Number(el("budget").value) || 0),
        gap: Math.max(100, Number(el("gap").value) || 500),
        timeout: 20000,
        maxRequests: 800,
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
    id: "shop",
    label: "商店",
    element: content,
    isAvailable: () => {
      try {
        return adapter.state().products > 0;
      } catch (_) {
        return false;
      }
    },
    isBusy: () => automation.running,
    refresh: () => {
      render();
      peek();
    },
  });

  setInterval(() => {
    if (dock.isOpen()) render();
  }, 800);
}
