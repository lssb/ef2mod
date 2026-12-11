import { runBatch } from "./batch-operations.js?v=202612102109";

const LIMIT = 50;
const TITLE = "批量召唤×50";

export function summonCount(coins, cost) {
  if (!Number.isSafeInteger(coins) || !Number.isSafeInteger(cost) || coins < 0 || cost <= 0) return 0;
  return Math.min(LIMIT, Math.floor(coins / cost));
}

export function bootHonorSummon(scope, dock) {
  const { honorShop: Shop, honorShopItem: Item, user, services, commonConfirm, hud, heroData, hirePlayer, mineKit } = scope;
  if (!Shop?.getInstance || !Item?.prototype.setData || !Item.prototype.onBuy ||
      !user || !services?.getInstance || !commonConfirm?.getInstance || !hud?.getInstance ||
      !heroData?.getInstance || !hirePlayer?.getInstance || !mineKit) {
    throw new Error("找不到荣誉商店的原生组件");
  }
  const { Button, message } = mineKit();
  const buttons = new WeakMap();
  let active;
  let confirming = false;
  let singlePending = false;
  dock.registerActivity("荣誉商店批量召唤", () => Boolean(active));

  const { setData, onBuy } = Item.prototype;
  const isOpen = row => {
    const shop = Shop.getInstance();
    for (let view = row; view; view = view.parent) {
      if (view === shop) return Boolean(shop.parent && shop.visible);
    }
    return false;
  };

  function paint(row) {
    const button = buttons.get(row);
    if (!button) return;
    button.visible = row.data?.kindNum === 2;
    button.text = active ? active.stopping ? "停止中" : `停止 ${active.done}/${active.limit}` : TITLE;
  }

  async function start(row, player, cost, limit) {
    if (active || singlePending || user.userId !== player || row.data?.cost !== cost || !isOpen(row)) return;
    const state = { done: 0, limit, stopping: false };
    active = state;
    paint(row);
    const sameAccount = () => user.userId === player;
    let reason = "";
    try {
      await runBatch({
        check() {
          if (!state.stopping && state.done < limit &&
              (!sameAccount() || document.hidden || !isOpen(row) || row.data?.kindNum !== 2 || row.data.cost !== cost)) {
            throw new Error("账号或荣誉商店已离开");
          }
        },
        next() {
          if (state.stopping || state.done >= limit) return;
          const balance = Number(user.honorCoin);
          if (!summonCount(balance, cost)) {
            reason = "荣誉币不足或余额无法确认";
            return;
          }
          return balance;
        },
        async perform(balance) {
          const reply = await services.getInstance().hero.buyHeroWithHonorCoin(true);
          if (!sameAccount() || reply?.body?.user?.userId && reply.body.user.userId !== player) {
            throw new Error("账号已切换，停止同步召唤结果");
          }
          const body = reply?.body;
          if (reply?.success !== true || !body?.user) {
            throw new Error("服务器未确认召唤，未继续扣费");
          }
          user.setUserInfo(body);
          hud.getInstance().updateAll();
          Shop.getInstance().updateHonorCoin();
          const remaining = Number(user.honorCoin);
          if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining !== balance - cost ||
              !Number.isSafeInteger(body.addedHeroKindNum) || body.addedHeroKindNum < 1) {
            throw new Error("本次召唤结果或荣誉币扣款未确认");
          }
          if (body.addedHeroId > 0) {
            const hero = heroData.getInstance().getVOWithId(body.addedHeroId);
            if (hero) Promise.resolve(hirePlayer.getInstance().hireHero(hero)).catch(console.warn);
          }
          return 1;
        },
        onProgress(done) {
          state.done = done;
          paint(row);
        },
      });
    } catch (error) {
      reason = error.message;
    } finally {
      active = null;
      paint(row);
      message(`已确认召唤 ${state.done} 次${reason ? `。 ${reason}` : ""}`);
    }
  }

  function click(row) {
    if (active) {
      active.stopping = true;
      paint(row);
      return;
    }
    if (confirming || singlePending || row.requestPending2 || !isOpen(row) || row.data?.kindNum !== 2 || !user.userId) return;
    const cost = Number(row.data.cost);
    const count = summonCount(Number(user.honorCoin), cost);
    if (!count) return message("荣誉币不足");
    const player = user.userId;
    confirming = true;
    try {
      commonConfirm.getInstance().show(
        `召唤 5 星英雄最多 ${count} 次？最多使用 ${count * cost} 荣誉币。`,
        () => {
          confirming = false;
          void start(row, player, cost, count);
        },
        () => { confirming = false; },
      );
    } catch (error) {
      confirming = false;
      message(error.message);
    }
  }

  Item.prototype.onBuy = async function (...args) {
    if (active || confirming || singlePending) return;
    singlePending = true;
    try {
      return await onBuy.apply(this, args);
    } finally {
      singlePending = false;
    }
  };
  Item.prototype.setData = function (...args) {
    const result = setData.apply(this, args);
    if (this.data?.kindNum === 2 && !buttons.has(this)) {
      const button = new Button(TITLE, 155, this.btnBuy.height);
      button.x = this.btnBuy.x - button.width - 8;
      button.y = this.btnBuy.y;
      button.onClick = () => click(this);
      buttons.set(this, button);
      this.addChild(button);
    }
    paint(this);
    return result;
  };
}
