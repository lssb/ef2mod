import { runBatch, spiritStages, spiritSweepPlan } from "./batch-operations.js?v=202612220023";

import { createTicketAction } from "./ticket-batch.js?v=202612220023";

const SHOW_ALL_KEY = "ef2spirit.showAllPets";

export function bootSpirit(scope, dock) {
  const { spiritFavorites: View, spiritFavoriteCell: Cell, spiritData, petData, commonConfirm: Confirm } = scope;
  if (!View?.prototype.setData || !Cell || !spiritData || !petData || !Confirm || !scope.mineKit) {
    throw new Error("找不到精灵高原收藏界面组件");
  }
  const { Button, message } = scope.mineKit();
  const controls = new WeakMap();
  let busy = false;
  let showAll = false;
  try { showAll = window.localStorage.getItem(SHOW_ALL_KEY) === "1"; } catch (_) {}
  dock.registerActivity("精灵高原", () => busy);

  const manager = () => spiritData.getInstance();
  const service = () => scope.services.getInstance().spirit;
  const purchase = createTicketAction(scope, dock, "精灵高原", {
    ready: view => view.parent && rootOf(view) === purchaseRoot && view.visible !== false &&
      !busy && !Cell.isPrompting && !manager().isStale(),
    read() {
      const data = manager();
      const prices = Array.from({length:data.getPurchaseCountMax()}, (_,purchaseCount) =>
        data.getNextPurchaseCost.call({purchaseCount}));
      return { prices, bought:data.purchaseCount, pack:3, gems:scope.user.gem, tickets:data.ticket };
    },
    finish(view) {
      if (view.parent && rootOf(view) === purchaseRoot) view.setData();
    },
    async buy(view, price, player) {
      if (manager().getNextPurchaseCost() !== price || !manager().canPurchase()) throw Error("票价变化");
      const reply = await service().buyTicket();
      if (scope.user.userId !== player || !reply?.success || !reply.body?.spirit) throw Error("门票未确认");
      scope.user.setUserInfo(reply.body);
      manager().setData(reply.body.spirit);
      scope.hud.getInstance().updateAll();
      if (view.parent && rootOf(view) === purchaseRoot) view.setData();
    }
  });
  let purchaseRoot;
  const petOrder = data => {
    const pets = petData.getInstance();
    const rank = id => {
      const grade = pets.getPetVO(id)?.grade ?? 0;
      return grade < 5 ? grade : -1;
    };
    return [...new Set(spiritStages(data, scope.user.maxWave, 1).map(stage => stage.petKindNum))]
      .sort((a, b) => rank(b) - rank(a) || b - a);
  };
  const preferredOrder = data => [...new Set([...data.favoritePets, ...petOrder(data)])];
  const rootOf = view => {
    while (view.parent) view = view.parent;
    return view;
  };
  const setData = View.prototype.setData;
  const layout = view => {
    let buttons = controls.get(view);
    if (!buttons) {
      const all = view.makePromptButton("全宠物", 120, 48);
      const sweep = new Button("全部扫荡", 120, 12);
      const y = view.btn1.y;
      const buy = new Button("一键买票", 120, 12);
      buy.onClick = () => {
        if (!purchase.running && manager().isStale()) return message("请重新进入高原刷新票价");
        if (!purchase.running) purchaseRoot = rootOf(view);
        purchase.click(view, buy);
      };
      const menu = scope.spiritMenu?.getInstance();
      if (menu?.btnSetting) {
        buy.position.set(menu.btnSetting.x - 126, menu.btnSetting.y);
        buy.width = 120;
        buy.height = 45;
        menu.addChild(buy);
      }
      for (const [index, button] of [all, view.btn1, view.btn3, view.btnMax, sweep].entries()) {
        button.position.set(7 + index * 126, y);
        button.width = 120;
        button.height = 48;
      }
      all.onClick = () => {
        if (busy || Cell.isPrompting) return;
        showAll = !showAll;
        try { window.localStorage.setItem(SHOW_ALL_KEY, showAll ? "1" : "0"); } catch (_) {}
        view.setData();
        view.list.showTopItem();
      };
      sweep.onClick = () => confirmSweep(view);
      view.addChild(all, sweep);
      buttons = { all, sweep, buy };
      controls.set(view, buttons);
    }
    const data = manager();
    const ids = showAll ? petOrder(data) : [];
    buttons.all.text = showAll ? `全宠物 ${ids.length}` : "全宠物";
    buttons.all.selected = showAll;
    buttons.all.activated = !busy;
    buttons.sweep.text = busy ? "扫荡中" : "全部扫荡";
    buttons.sweep.width = 120;
    buttons.buy.activated = !busy;
    buttons.sweep.activated = !purchase.running && !busy && data.ticket > 0 && spiritSweepPlan(data, scope.user.maxWave, []).length > 0;
    if (showAll) {
      const rows = [];
      for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2));
      view.list.dataProvider = rows;
    }
  };
  function confirmSweep(view) {
    if (purchase.running || busy || Cell.isPrompting) return;
    const data = manager();
    const plan = spiritSweepPlan(data, scope.user.maxWave, []);
    const tickets = Math.min(data.ticket, plan.reduce((total, stage) => total + stage.remaining, 0));
    if (!Number.isSafeInteger(tickets) || tickets <= 0) return;
    const root = rootOf(view);
    const player = scope.user.userId;
    Confirm.getInstance().show(
      `扫荡所有可扫荡的宠物碎片关卡？\n每个关卡一次使用其剩余次数，优先扫荡已收藏的宠物。\n本轮最多使用 ${tickets} 张现有门票。`,
      () => { void sweepAll(view, root, player, tickets); },
    );
  }
  async function sweepAll(view, root, player, ticketLimit) {
    if (busy || Cell.isPrompting) return;
    const data = manager();
    const processed = new Set();
    const wasInteractive = view.interactiveChildren;
    let sweeps = 0;
    let pieces = 0;
    const check = () => {
      if (document.hidden || rootOf(view) !== root || scope.user.userId !== player) throw new Error("已离开精灵高原收藏页");
    };
    busy = Cell.isPrompting = true;
    view.interactiveChildren = false;
    try {
      layout(view);
      check();
      const fresh = await service().getInfo();
      if (!fresh?.success || !fresh.body?.spirit) throw new Error("未能刷新关卡和门票状态");
      check();
      data.setData(fresh.body.spirit);
      const order = preferredOrder(data);
      await runBatch({
        check,
        next: () => {
          if (!Number.isSafeInteger(data.ticket) || data.ticket < 0) throw new Error("精灵高原门票状态异常");
          const tickets = Math.min(data.ticket, ticketLimit - sweeps);
          if (tickets <= 0) return null;
          const stage = spiritSweepPlan(data, scope.user.maxWave, order).find(item => !processed.has(item.kindNum));
          return stage && { kindNum: stage.kindNum, count: Math.min(stage.remaining, tickets) };
        },
        perform: async ({ kindNum, count }) => {
          const reply = await service().sweep(kindNum, count);
          if (!reply?.success) throw new Error(reply?.errorMessage ?? "服务器拒绝了扫荡");
          const { spirit, pet, reward } = reply.body ?? {};
          if (spirit) data.setData(spirit);
          if (pet) petData.getInstance().setData(pet);
          const confirmed = spirit?.sweepCount;
          if (!Number.isSafeInteger(confirmed) || confirmed <= 0 || confirmed > count) throw new Error("服务器未确认扫荡次数");
          processed.add(kindNum);
          pieces += reward?.totalAmount ?? confirmed * (data.getBookVO(kindNum)?.reward ?? 0);
          return confirmed;
        },
        onProgress: done => { sweeps = done; },
      });
      message(sweeps
        ? `已扫荡 ${processed.size} 个关卡，共 ${sweeps} 次，获得 ${pieces} 个宠物碎片。`
        : "没有可扫荡的关卡或门票不足。");
    } catch (error) {
      message(`扫荡已停止，已完成 ${sweeps} 次。\n${error.message}`);
    } finally {
      busy = Cell.isPrompting = false;
      view.interactiveChildren = wasInteractive;
      if (sweeps) scope.dailyQuests?.getInstance().markDirty();
      if (rootOf(view) === root) view.setData();
    }
  }
  View.prototype.setData = function (...args) {
    const result = setData.apply(this, args);
    try { layout(this); } catch (error) { console.warn("[spirit batch]", error); }
    return result;
  };
  if (View.instance) View.instance.setData();
}
