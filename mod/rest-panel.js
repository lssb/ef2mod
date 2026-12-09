import { installRestUI, pickUser, toState } from "./rest-ui.js?v=202612091954";

const HOUR = 3600000;
const PRICE_STEP = 200;

function remaining(state, now) {
  return Math.max(0, state.nextStartAt - now);
}

export function quoteRestStart(state, now) {
  const count = Math.ceil(remaining(state, now) / HOUR);
  const total = count * state.skipCost + PRICE_STEP * count * (count - 1) / 2;
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("无法确认冷却费用");
  return { count, total };
}

export async function shortenAndStart({ read, skip, start, now, check, progress }, accepted) {
  let state = await read();
  let spent = 0;
  let count = 0;
  for (;;) {
    check();
    if (state.resting) throw new Error("已经在休息");
    if (!(state.record > 0)) throw new Error("暂无每分钟勋章记录，无法开始休息");
    const quote = quoteRestStart(state, now());
    if (!quote.count) {
      const started = await start();
      if (!started.resting) throw new Error("未确认休息已开始");
      return spent;
    }
    if (count + quote.count > accepted.count || spent + quote.total > accepted.total) {
      throw new Error("冷却或费用已变化，请重新确认");
    }
    if (quote.total > state.gems) throw new Error("钻石不足");
    const updated = await skip();
    if (updated.resting || updated.nextStartAt >= state.nextStartAt) {
      throw new Error("未确认冷却已缩短");
    }
    spent += state.skipCost;
    count++;
    progress(spent, count);
    state = updated;
  }
}

export function bootRest(scope, dock) {
  const { user, services, serverTime, commonConfirm, battleManager, gameEvents, soulRestLayer, hud } = scope;
  if (!user || !services?.getInstance || !serverTime || !commonConfirm?.getInstance ||
      !battleManager?.getInstance || !soulRestLayer?.getInstance) {
    throw new Error("找不到灵魂休息的原生组件");
  }
  if (document.getElementById("rest-panel")) return;
  const content = document.createElement("div");
  content.id = "rest-panel";
  content.innerHTML = `
    <div name="state" style="margin:0 0 6px"></div>
    <div style="display:grid;gap:6px">
      <button name="start">一键缩短冷却并开始休息</button>
      <button name="end">结束灵魂休息</button>
    </div>
    <div name="status" role="status" style="margin-top:6px"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);
  const label = el("state");
  const status = el("status");
  const startButton = el("start");
  const endButton = el("end");
  const restUI = installRestUI({
    user, hud, layer: soulRestLayer, battleManager, events: gameEvents,
  });
  let busy = false;
  const now = () => Number(serverTime.time);
  const service = () => services.getInstance().soulRest;
  const idle = () => battleManager.getInstance().isIdleBattleActive();

  function paint() {
    const state = toState(user);
    const left = remaining(state, now());
    label.textContent = state.resting ? "灵魂休息中" : left > 0
      ? `冷却剩余 ${Math.ceil(left / 60000)} 分钟` : "可以开始灵魂休息";
    startButton.disabled = busy || !user.userId || !idle() || state.resting;
    endButton.disabled = busy || !user.userId || !idle() || !state.resting;
  }

  function checkPlayer(player) {
    if (!player || user.userId !== player || document.hidden || !idle()) {
      throw new Error("账号或游戏界面已变化");
    }
    if (!(now() > 0)) throw new Error("未同步服务器时间");
  }

  async function sync(player, action, mutate = false) {
    checkPlayer(player);
    const before = restUI.snapshot();
    const reply = await action();
    const data = pickUser(reply);
    if (!data) throw new Error(reply?.error?.message || reply?.message || (typeof reply?.error === "string" ? reply.error : "服务器未返回休息状态"));
    const state = toState(data);
    checkPlayer(player);
    if (!Object.hasOwn(data, "soulRestStartAt") || !Object.hasOwn(data, "soulRestNextStartAt") ||
        !restUI.apply(data, state, { before, action: mutate })) {
      throw new Error("未确认最新休息状态");
    }
    return state;
  }

  async function perform(action, revealError = false) {
    if (busy) return;
    busy = true;
    status.textContent = "";
    paint();
    try {
      await action();
    } catch (error) {
      status.textContent = String(error?.message || error);
      if (revealError) dock.focus("rest");
    } finally {
      busy = false;
      paint();
    }
  }

  startButton.onclick = () => perform(async () => {
    const player = user.userId;
    const read = () => sync(player, () => service().getState());
    const state = await read();
    if (state.resting || !(state.record > 0)) {
      throw new Error(state.resting ? "已经在休息" : "暂无每分钟勋章记录，无法开始休息");
    }
    const quote = quoteRestStart(state, now());
    if (quote.count && quote.total > state.gems) throw new Error(`钻石不足，需 ${quote.total} 钻石`);
    const run = async () => {
      let spent = 0;
      try {
        await shortenAndStart({
          read, now, check: () => checkPlayer(player),
          skip: () => sync(player, () => service().skipCooldown(), true),
          start: () => sync(player, () => service().start(), true),
          progress: amount => { spent = amount; status.textContent = `已花 ${amount} 钻石，正在处理冷却`; },
        }, quote);
      } catch (error) {
        throw new Error(spent ? `已确认花费 ${spent} 钻石。 ${error.message}` : error.message);
      }
      status.textContent = spent ? `已花 ${spent} 钻石并开始休息` : "已开始休息";
      dock.close();
    };
    if (!quote.count) return run();
    dock.close();
    commonConfirm.getInstance().show(
      `最多缩短冷却 ${quote.count} 次，共花 ${quote.total} 钻石。冷却结束后立即开始灵魂休息？`,
      () => { void perform(run, true); },
      () => dock.focus("rest"),
    );
  });

  endButton.onclick = () => perform(async () => {
    const player = user.userId;
    const state = await sync(player, () => service().getState());
    if (!state.resting) throw new Error("当前没有进行中的灵魂休息");
    const url = new URL("/assets/chunks/SoulRestEndConfirmPopup.js", window.location.origin);
    const { SoulRestEndConfirmPopup } = await import(url.href);
    checkPlayer(player);
    if (user.soulRestStartAt !== state.startAt) throw new Error("休息状态已变化");
    dock.close();
    SoulRestEndConfirmPopup.getInstance().show();
  });

  dock.register({ id: "rest", label: "休息", element: content, isAvailable: () => true, isBusy: () => busy, refresh: paint });
  setInterval(() => { if (content.isConnected) paint(); }, 1000);
}
