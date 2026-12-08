import { crystalTickets, nextCrystalMerge, nextDraw, nextUpgrade, runBatch } from "./batch-operations.js?v=202612082325";
import { createLegionSweepMount } from "./legion-sweep.js?v=202612082325";
import { createLegionRewardsMount } from "./legion-rewards.js?v=202612082325";

const ACTIONS = {
  corps: ["upgrade"],
  crystals: ["merge"],
  shop: ["heroes", "crystals"],
};
const LABELS = {
  merge: "全色批量合成",
  heroes: "用完英雄券",
  crystals: "用完水晶券",
};
const CONFIRMATION = {
  merge: "批量合成所有颜色的水晶？\n按原生配方消耗同色同星级的水晶，合成结果也会参与下一轮。已装备、已锁定和满星水晶不会被选中。",
  heroes: "用完现有英雄召唤券？\n优先使用原生 10 连，再用单抽消耗余券。",
  crystals: "用完水晶召唤券？\n优先使用原生 10 连，再用单抽消耗余券。途中获得的召唤券也会继续使用。",
};

export async function bootLegion(scope, dock) {
  const url = new URL("/assets/chunks/Legion2Flow.js", window.location.origin);
  const client = await import(url.href);
  installLegion(scope, dock, client);
}

export function installLegion(scope, dock, client) {
  if (!scope.commonConfirm) throw new Error("找不到游戏的原生确认弹窗");
  const modern = client.a9?.prototype?.sweep && client.aJ?.name === "UILayer";
  const {
    M: Shell, c: addButton, C: Toast,
  } = client;
  // The lobby's top inset moved to another export in 1.19.8.
  const top = modern ? client.a5 : client.$;
  const Store = modern ? client.a9 : client.a3;
  const isRosterKind = modern ? client.ab : client.a5;
  const cardState = modern ? client.bg : client.ba;
  const Flow = (modern ? client.cf : client.c6)?.Legion2Flow;
  if (!Shell?.prototype.present || !Store?.prototype.metaLevelUp || !Store.prototype.buyGacha ||
      !Store.prototype.crystalAction || !Flow?.mainPopup || ![isRosterKind, cardState, addButton].every(fn => typeof fn === "function") ||
      !Toast || !Number.isFinite(top)) {
    throw new Error("军团战原生界面或批量接口版本不匹配");
  }

  const states = new WeakMap();
  const message = text => Toast.getInstance().showMessage(text);
  const getStore = () => Store.getInstance();
  let busy = false;
  let confirming = false;
  dock.registerActivity("军团战", () => busy);

  const label = (page, action) => action === "upgrade"
    ? page.tab === "hero" ? "英雄批量升星" : "士兵批量升星"
    : LABELS[action];
  const nativeBusy = page => typeof page.busy === "function" ? page.busy() : page.busy;
  const isOpen = (shell, page) => Boolean(shell.parent && shell.activePage === page && !shell.inRun);
  const mountSweep = createLegionSweepMount(scope, dock, { Store, addButton, message, isOpen });
  const mountRewards = createLegionRewardsMount(scope, dock, { Store, addButton, message, isOpen });
  const seasonReady = () => {
    const { season, run } = getStore();
    return Boolean(season?.seasonId && !run);
  };
  const paint = (page, state) => {
    for (const [action, button] of state.buttons) {
      button.visible = page.tabId !== "shop" || page.section === "summon";
      const active = state.running === action;
      button.setText(active ? `进行中 ${state.done}` : label(page, action));
      button.enabled = !busy && !nativeBusy(page) && seasonReady() &&
        (action !== "merge" || Boolean(page.view && !page.store?.preview)) &&
        (action !== "crystals" || !page.view()?.crystal?.locked);
    }
  };

  const modal = (shell, page, state, action) => {
    if (confirming || busy || nativeBusy(page) || !isOpen(shell, page) || !seasonReady()) return;
    const unitKind = page.tab === "hero" ? "hero" : "soldier";
    const player = scope.user.userId;
    const seasonId = getStore().season.seasonId;
    const text = action === "upgrade"
      ? `批量升星当前标签的${unitKind === "hero" ? "英雄" : "士兵"}？\n会依次使用军团金币和对应碎片，直到没有可升星的单位。`
      : CONFIRMATION[action];
    confirming = true;
    let accepted = false;
    Promise.resolve()
      .then(() => Flow.mainPopup(() => scope.commonConfirm.getInstance().show(text, () => { accepted = true; })))
      .then(() => { if (accepted) return run(shell, page, state, action, unitKind, player, seasonId); })
      .catch(error => message(error.message))
      .finally(() => { confirming = false; });
  };

  async function run(shell, page, state, action, unitKind, player, seasonId) {
    if (busy || nativeBusy(page) || !isOpen(shell, page) || !seasonReady()) return;
    const store = getStore();
    const originalClose = page.canCloseShell;
    const originalInteraction = page.interactiveChildren;
    const caption = label(page, action);
    const check = () => {
      if (document.hidden || !isOpen(shell, page) || scope.user.userId !== player ||
          store.season?.seasonId !== seasonId || store.run) throw new Error("军团战页面或赛季已离开");
    };
    busy = true;
    state.running = action;
    state.done = 0;
    page.canCloseShell = () => false;
    page.interactiveChildren = false;
    try {
      paint(page, state);
      check();
      const steps = await operation(action, unitKind, page, store, check);
      const done = await runBatch({
        ...steps, check,
        onProgress: value => { state.done = value; paint(page, state); },
      });
      message(done ? `${caption}完成，共 ${done} ${steps.unit}。` : steps.empty);
    } catch (error) {
      message(`${caption}已停止，已确认 ${state.done}。\n${error.message}`);
    } finally {
      state.running = null;
      busy = false;
      page.canCloseShell = originalClose;
      page.interactiveChildren = originalInteraction;
      if (isOpen(shell, page)) {
        if (page.tabId === "crystals" && store.season?.seasonId === seasonId && store.crystals) {
          page.view = store.crystals;
        }
        const redraw = page.tabId === "shop" ? page.refresh : page.render;
        redraw?.call(page);
        shell.refresh();
      }
    }
  }

  async function operation(action, unitKind, page, store, check) {
    if (action === "upgrade") {
      await store.fetchMeta();
      return {
        unit: "次升星",
        empty: "当前没有可升星的单位。",
        next: () => nextUpgrade(store.meta, unitKind, isRosterKind, cardState),
        perform: async ({ kindNum, level }) => {
          const after = await store.metaLevelUp(kindNum);
          if (!(after?.cards?.find(card => card.kindNum === kindNum)?.level > level)) {
            throw new Error("服务器未确认单位升星");
          }
          return 1;
        },
      };
    }
    if (action === "heroes") {
      await store.fetchMeta();
      let unchanged = false;
      return {
        unit: "次英雄召唤",
        empty: "英雄召唤券不足。",
        next: () => {
          if (unchanged) throw new Error("召唤券余额未更新");
          const hero = heroGacha(store);
          return hero && nextDraw(hero.tickets, hero.price.one, hero.price.ten);
        },
        perform: async ({ count }) => {
          const { kind, tickets: before } = heroGacha(store);
          const result = await store.buyGacha(kind, count);
          const pulls = result?.pulls?.length;
          unchanged = (heroGacha(store)?.tickets ?? before) >= before;
          if (pulls !== count) throw new Error("服务器返回的英雄召唤数量与本批不符");
          return pulls;
        },
      };
    }

    let view = (await store.fetchCrystals(true))?.crystals;
    check();
    if (!view) throw new Error("未能刷新水晶库存");
    if (action === "merge") {
      if (page.store?.preview) throw new Error("当前水晶页面处于预览模式");
      return {
        unit: "次合成",
        empty: "各颜色都没有可合成的一组水晶。",
        next: () => nextCrystalMerge(view),
        perform: async ({ ids, grade }) => {
          const before = view.revision;
          const reply = await store.crystalAction(before, "merge", { ids });
          view = reply?.crystals;
          if (!(view?.revision > before) || view.items?.some(item => ids.includes(item.id)) ||
              !view.lastAction?.items?.some(item => item.grade === grade + 1)) {
            throw new Error("服务器未确认水晶合成结果");
          }
          return 1;
        },
      };
    }
    if (page.view()?.crystal?.locked) throw new Error("水晶召唤尚未开放");
    return {
      unit: "次水晶召唤",
      empty: "水晶召唤券不足。",
      next: () => nextDraw(crystalTickets(view)),
      perform: async ({ count }) => {
        const before = view.revision;
        const reply = await store.crystalAction(before, "draw", { count });
        view = reply?.crystals;
        if (!(view?.revision > before) || view.lastAction?.items?.length !== count) {
          throw new Error("服务器未确认水晶召唤结果");
        }
        return count;
      },
    };
  }

  function heroGacha(store) {
    const pools = store.meta?.gachas ?? [];
    const hero = pools.find(entry => entry.kind === "hero") ??
      (pools.length === 1 && pools[0].kind !== "soldier" ? pools[0] : null);
    if (hero && (!hero.price || !Number.isSafeInteger(hero.price.one) || !Number.isSafeInteger(hero.price.ten))) {
      throw new Error("英雄召唤兑换规则未就绪");
    }
    return hero;
  }

  const mount = (shell, page) => {
    mountSweep(shell, page);
    mountRewards(shell, page);
    const actions = ACTIONS[page?.tabId];
    if (!actions || !page.contentContainer) return;
    let state = states.get(page);
    if (!state) {
      state = { buttons: new Map(), done: 0, running: null };
      const y = page.tabId === "crystals" ? top + 15 : top + 52;
      const width = actions.length === 2 ? 130 : 150;
      const right = page.tabId === "crystals" ? 80 : 24;
      actions.forEach((action, index) => {
        const x = page.width - right - (actions.length - index) * (width + 8);
        const button = addButton(page.contentContainer, x, y, {
          size: "S", tone: "gold", w: width, text: label(page, action),
          label: `ef2-batch-${action}`, onTap: () => modal(shell, page, state, action),
        });
        state.buttons.set(action, button);
      });
      states.set(page, state);
      const redraw = page.tabId === "shop" ? "refresh" : "render";
      const original = page[redraw];
      page[redraw] = function (...args) {
        const result = original.apply(this, args);
        paint(this, state);
        return result;
      };
    }
    paint(page, state);
  };
  const present = Shell.prototype.present;
  Shell.prototype.present = function (page, ...args) {
    const result = present.call(this, page, ...args);
    try { mount(this, page); } catch (error) { console.warn("[legion batch]", error); }
    return result;
  };
  const shell = Shell.instance;
  if (shell?.activePage) mount(shell, shell.activePage);
}
