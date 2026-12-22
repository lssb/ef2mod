// HalloweenPopup also serves the Christmas tree theme. Use the live visit list and
// the actual deal passed to openHouse, never infer cards from sprite positions.
export function chooseCard(cards, me, config) {
  if (!Array.isArray(cards) || !cards.length || !Array.isArray(me?.board?.cells) ||
      !Array.isArray(me.board.filled)) return -1;
  const { cells, filled } = me.board;
  const needs = new Set(cells.filter((_, i) => !filled.includes(i)));
  const box = me.box ?? {};
  const room = Object.values(box).filter(n => n > 0).length < config.boxSlots;
  let best = -1, score = -Infinity;
  cards.forEach((id, index) => {
    if (!Number.isSafeInteger(id) || id < 0) return;
    const count = box[id] ?? 0;
    const useful = needs.has(id);
    const fits = count < config.boxStack && (count > 0 || room);
    // Prefer a missing wish over another missing cell, then preserve scarce duplicates.
    const value = useful ? (id === me.wish ? 4 : 3) : fits ? 1 + 1 / (1 + count) : 0;
    if (value > score) { best = index; score = value; }
  });
  return best;
}

export function nextHouse(info, seen) {
  const houses = [...info.friends, ...info.neighbors];
  const eligible = h => h.uid != null && !h.visited && !seen.has(h.uid);
  return houses.find(h => eligible(h) && h.dealt) ??
    (info.me.tickets > 0 ? houses.find(eligible) : undefined);
}

export function installVisits(scope, dock, Popup) {
  const proto = Popup?.prototype;
  if (!["render","onVisit","openHouse","onPick","syncCandy","hide"].every(k => typeof proto?.[k] === "function"))
    throw Error("找不到节日拜访界面");
  const { Button } = scope.mineKit();
  const panels = new WeakMap();
  let active;
  dock.registerActivity("节日拜访", () => !!active);

  function mount(p) {
    if (panels.has(p)) return panels.get(p);
    const list = p.visitView;
    const renderList = list.render;
    const button = new Button("一键拜访", 128, 12);
    button.width = 128;
    button.height = 38;
    const ui = { button };
    panels.set(p, ui);
    list.render = function (info, ...args) {
      ui.info = info;
      return renderList.call(this, info, ...args);
    };
    button.onClick = () => {
      if (active) {
        active.stop = true;
        button.text = "停止中";
      } else if (ready(p, ui) && !p.busy && !p.houseView.playing) {
        void run(p, ui);
      }
    };
    p.addChild(button);
    return ui;
  }

  function ready(p, ui) {
    return p.parent && p.visible && p.tab === "visit" && !p.shopOnly && !document.hidden &&
      ui.info?.event && ui.info.me && !p.intro?.parent && !p.historySheet?.parent &&
      !p.wishView?.parent && !p.wishSheet?.parent && !p.decoSheet?.parent;
  }
  function layout(p, ui) {
    ui.button.position.set(p.x0 + 152, p.banner.y + 55);
    ui.button.visible = p.tab === "visit" && !p.shopOnly && !!ui.info?.event &&
      (p.visitView.visible || !!active || (p.house && p.house.card === undefined));
  }

  async function run(p, ui) {
    const player = scope.user.userId;
    if (!player) return;
    const day = ui.info.me.day, event = ui.info.event.id;
    const run = active = { stop:false };
    const seen = new Set();
    const locked = [p.visitView, p.houseView, p.tabs, p.banner].map(node => [node, node.interactiveChildren]);
    const valid = () => ready(p, ui) && player === scope.user.userId && day === ui.info.me.day &&
      event === ui.info.event.id && !run.closed;
    let done = 0, needed = 0, reason = "";
    try {
      for (const [node] of locked) node.interactiveChildren = false;
      ui.button.text = "停止";
      const limit = ui.info.me.tickets + Number(!!p.house ||
        [...ui.info.friends,...ui.info.neighbors].some(h => h.dealt));
      while (!run.stop && valid() && !p.busy && done < limit) {
        const board = ui.info.me.board;
        if (!board?.cells || !board.filled) throw Error("棋盘不可用");
        if (board.filled.length >= board.cells.length) { reason = "请先领取满盘奖励"; break; }
        if (!p.house) {
          const host = nextHouse(ui.info, seen);
          if (!host) break;
          await p.onVisit(host, ui.info.friends.includes(host) || !!host.friend);
        }
        // Finish a dealt hand on manual stop, but never start another visit.
        if (!valid()) break;
        const hand = p.house;
        if (!hand || seen.has(hand.uid) || hand.card !== undefined || ui.deal?.uid !== hand.uid)
          throw Error("拜访未确认");
        const cards = ui.deal.cards;
        const me = ui.info.me;
        const index = chooseCard(cards, me, ui.info.config);
        if (index < 0) throw Error("请手动选卡");
        const hit = me.board.cells.some((id,i) => id === cards[index] && !me.board.filled.includes(i));
        seen.add(hand.uid);
        await p.onPick(index);
        if (!valid()) break;
        if (hand.card !== cards[index] || p.house !== hand) throw Error("选卡未确认");
        done++;
        if (hit) needed++;
        p.houseView.skip();
        p.houseView.close();
        p.house = null;
        p.syncCandy();
        p.render();
        if (run.stop || done >= limit || !nextHouse(ui.info, seen)) break;
        ui.button.text = "停止 " + done;
        await new Promise(resolve => setTimeout(resolve, 450));
      }
    } catch (error) { reason = error.message; }
    finally {
      active = null;
      for (const [node, old] of locked) if (!node.destroyed) node.interactiveChildren = old;
      if (!ui.button.destroyed) {
        ui.button.text = "一键拜访";
        layout(p,ui);
      }
      if (p.parent && !run.closed && player === scope.user.userId)
        p.toast((run.stop ? "已停止，" : "") + "拜访 " + done + " 家，需求卡 " + needed + " 张" +
          (reason ? "。" + reason : !done && !run.stop ? "。没有可拜访的房屋或拜访券" : ""));
    }
  }

  const { render, openHouse, hide } = proto;
  proto.render = function (...args) {
    const ui = mount(this);
    const result = render.apply(this,args);
    layout(this,ui);
    return result;
  };
  proto.openHouse = function (host, friend, deal) {
    mount(this).deal = { uid:host.uid, cards:deal.cards.slice() };
    return openHouse.call(this,host,friend,deal);
  };
  proto.hide = function (...args) {
    if (active && panels.has(this)) active.closed = true;
    return hide.apply(this,args);
  };
  if (Popup.instance?.parent) Popup.instance.render();
}

export async function bootHalloween(scope, dock) {
  const client = await import(new URL("/assets/chunks/HalloweenPopup.js",window.location.origin).href);
  installVisits(scope,dock,client.HalloweenPopup ?? client.a?.HalloweenPopup);
}
