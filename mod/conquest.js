const speeds = [1, 2, 4, 8];
const key = "ef2.labyrinth.battleSpeed";
export function installSpeed(Base, mode) {
  const proto = Base?.prototype;
  if (!mode || !["applyBattleSpeed", "cycleBattleSpeed", "loadSavedBattleSpeed", "saveBattleSpeed"]
    .every(k => typeof proto?.[k] === "function")) throw Error("找不到征服战斗倍速组件");
  const { cycleBattleSpeed, loadSavedBattleSpeed, saveBattleSpeed } = proto;
  const isConquest = battle => battle.constructor.name === "LabyrinthBattleController";
  proto.cycleBattleSpeed = function (...args) {
    if (!isConquest(this)) return cycleBattleSpeed.apply(this, args);
    const speed = speeds[(speeds.indexOf(mode.guildWarSpeed) + 1) % speeds.length];
    this.applyBattleSpeed(speed);
    this.saveBattleSpeed(speed);
  };
  proto.loadSavedBattleSpeed = function (...args) {
    if (!isConquest(this)) return loadSavedBattleSpeed.apply(this, args);
    try { const n = Number(localStorage.getItem(key)); if (speeds.includes(n)) return n; } catch {}
    return 1;
  };
  proto.saveBattleSpeed = function (speed) {
    if (!isConquest(this)) return saveBattleSpeed.call(this, speed);
    try { localStorage.setItem(key, String(speed)); } catch {}
  };
}

// Same weights as the client's ExpeditionMap armyPower, including the eight-level evolution bonus.
export function power({ units, bonus }) {
  const weights = [.3, 1, 1.5, .12, .5, .5];
  return units.reduce((sum, u) => sum + u.count * 1.03 ** (8 * (u.grade - 1) + u.level - 1 + (u.evolved ? 8 : 0)), 0)
    * (1 + bonus.reduce((sum, b, i) => sum + b * weights[i], 0) / 100);
}

// Count deployed hero types, including evolved forms. Extra copies are not new skills.
export function heroCount(army) {
  return army.units.filter(u => u.count > 0 && u.grade >= 5).length;
}

// Replay the game's join/evolution route against the player's actual board.
// Keep the full budget for planning even when only a prefix can be submitted.
export function heroRoute(map, tribe, owned, budget, target) {
  if (!target || !map.plan || !Number.isSafeInteger(budget) || budget < 1) return null;
  const initial = map.army(owned, tribe);
  const before = heroCount(initial);
  if (before >= target) return null;
  const cells = map.board(tribe), spent = map.cost(owned);
  const route = map.plan(tribe, spent + budget);
  if (!Array.isArray(route)) return null;
  const have = new Set([0,...owned]), ids = owned.slice(), path = [];
  let cost = 0, heroes = before;
  for (const id of route) {
    if (have.has(id)) continue;
    const price = cells[id]?.price;
    if (!Number.isSafeInteger(price) || price < 1 || cost + price > budget ||
        map.state(ids,tribe,id,have,spent+cost) !== "open") break;
    have.add(id);
    ids.push(id);
    path.push(id);
    cost += price;
    heroes = heroCount(map.army(ids,tribe));
    if (heroes >= target) break;
  }
  if (heroes <= before) return null;
  return {path, cost, heroes, before, initial:power(initial), score:power(map.army(ids,tribe))};
}

export function planTraits(map, tribe, owned, budget, target = 0) {
  if (!Number.isSafeInteger(budget) || budget < 1) return null;
  const cells = map.board(tribe);
  const initial = power(map.army(owned, tribe));
  const start = { ids: owned, path: [], cost: 0, score: initial };
  let best = start;
  const limit = Math.min(budget, 64);
  const buckets = Array.from({ length: limit + 1 }, () => new Map());
  buckets[0].set("", start);
  // Keep a beam per spent point so a cheap detour can still reach a high-value evolution.
  for (let spent = 0; spent < limit; spent++) {
    const beam = [...buckets[spent].values()].sort((a,b) => b.score - a.score).slice(0, 16);
    buckets[spent].clear();
    for (const node of beam) {
      const have = new Set([0, ...node.ids]);
      const frontier = new Set([...have].flatMap(id => cells[id].neighbors));
      for (const id of frontier) {
        const price = cells[id].price, cost = spent + price;
        if (have.has(id) || !Number.isSafeInteger(price) || price <= 0 || cost > limit ||
            map.state(node.ids, tribe, id, have, map.cost(node.ids)) !== "open") continue;
        const path = node.path.concat(id);
        const signature = path.slice().sort((a,b) => a-b).join(",");
        if (buckets[cost].has(signature)) continue;
        const ids = node.ids.concat(id);
        const next = { ids, path, cost, score: power(map.army(ids, tribe)) };
        buckets[cost].set(signature, next);
        if (next.score > best.score || (next.score === best.score && cost < best.cost)) best = next;
      }
    }
  }
  const route = heroRoute(map,tribe,owned,budget,target);
  if (route && route.heroes > heroCount(map.army(best.ids,tribe))) {
    const path = [];
    let cost = 0;
    for (const id of route.path) {
      if (cost + cells[id].price > limit) break;
      path.push(id);
      cost += cells[id].price;
    }
    if (path.length) {
      const extra = planTraits(map,tribe,owned.concat(path),limit-cost);
      const ids = owned.concat(path,extra?.path || []);
      return { ids, path:path.concat(extra?.path || []), cost:cost+(extra?.cost || 0),
        initial, score:power(map.army(ids,tribe)), route };
    }
  }
  return best.path.length ? { ...best, initial } : null;
}

export function maxSweeps(v) {
  const { state, stage, tier } = v;
  if (!state || v.tab !== 0 || v.view !== "ready" || ![0,1].includes(tier) ||
      !Number.isSafeInteger(stage) || stage < 1 || !v.sweepButton?.visible) return 0;
  const entry = v.map?.stage?.(stage, tier);
  const cleared = tier ? state.hard : state.cleared;
  const daily = tier ? state.dailyHard : state.daily;
  const limit = entry?.kind === "castle" ? state.rules?.castleTry : state.rules?.midTry;
  const used = daily?.[stage] ?? 0;
  if (!entry || ![cleared, limit, used, state.free, state.paid].every(n => Number.isSafeInteger(n) && n >= 0)
      || stage > cleared) return 0;
  return Math.max(0, Math.min(limit - used, state.free + state.paid));
}

export function installConquest(scope, dock, Popup) {
  const { Button, message } = scope.mineKit();
  const proto = Popup?.prototype;
  if (!proto?.renderTab || !proto.perform || !proto.updateControls) throw Error("征服界面不匹配");
  const controls = new WeakMap();
  let investing = false;
  dock.registerActivity("征服加点", () => investing);
  const available = (v, b) => v.parent && v.tab === 2 && b?.parent && !v.busy && !v.starting && !investing;
  function recommend(v) {
    const b = v.board;
    if (!available(v,b)) return;
    const state = v.state, player = scope.user.userId, race = b.race;
    const owned = b.ids().slice(), left = b.left(), tier = v.tier || 0;
    const stage = (tier ? state.hard : state.cleared) + 1;
    let target = 0;
    if (Number.isSafeInteger(stage) && v.map.enemy && v.map.stage?.(stage,tier))
      target = heroCount(v.map.enemy(stage,tier));
    const label = (tier ? "高级 " : "") + Math.ceil(stage/20) + "-" + ((stage-1)%20+1);
    if (left === 0 && target && heroCount(v.map.army(owned,race)) < target) {
      const preview = heroRoute(v.map,race,[],v.map.cost(owned),target);
      const count = heroCount(v.map.army(owned,race));
      if (preview && preview.heroes > count)
        return message(label + " 敌方五星及以上 " + target + " 种，我方 " + count +
          " 种。\n重排预览可达 " + preview.heroes + " 种，未重置、未扣钻。");
    }
    const plan = planTraits(v.map, race, owned, left, target);
    if (!plan) return message("没有可加点的节点");
    const gain = ((plan.score / plan.initial - 1) * 100).toFixed(1);
    scope.commonConfirm.getInstance().show(
      (plan.route ? label + " 补英雄路线，完整路线可达 " + plan.route.heroes + " 种五星及以上。\n" : "") +
      "当前种族投入 " + plan.cost + " 点，解锁 " + plan.path.length + " 个节点？\n预计战力 +" + gain +
      "%，剩余 " + (b.left() - plan.cost) + " 点。\n保留已加点，重置需花钻石。",
      async () => {
        if (!available(v,b) || document.hidden || v.state !== state || b.race !== race ||
            !player || scope.user.userId !== player || b.left()!==left ||
            b.ids().join(",")!==owned.join(",")) return message("状态变化，请重新计算");
        investing = true;
        try {
          const result = await v.perform({type:"invest", tribe:race+1, path:plan.path});
          if (scope.user.userId !== player) return;
          if (!result || !plan.path.every(id => v.state.traits[race].includes(id))) return message("加点未完全确认，请查看当前特性");
          if (b.race === race && b.parent) { b.select(null); b.board.pulse(plan.path); }
          message("已加点 " + plan.cost + " 点");
        } finally { investing = false; }
      });
  }
  let sweeping = false;
  dock.registerActivity("征服扫荡", () => sweeping);
  function layoutSweep(v, ui) {
    const single = v.sweepButton;
    if (!single || !v.formationView || !v.settle) return;
    if (!ui.max && v.tab === 0 && v.view === "ready" && single.visible) {
      const width = single.width;
      const max = new Button("扫荡 Max", 156, 12);
      max.height = single.height;
      max.width = 156;
      max.position.set(single.x + width - 156, single.y);
      max.onClick = async () => {
        if (sweeping || v.busy || v.starting || !v.parent || document.hidden) return;
        const count = maxSweeps(v);
        if (!count) return;
        sweeping = true;
        try {
          await v.settle({type:"sweep", stage:v.stage, tier:v.tier, count}, v.subMenu.lblTitle.text, true);
        } finally { sweeping = false; }
      };
      v.formationView.addChild(max);
      single.width = width - 164;
      ui.max = max;
    }
    if (ui.max) {
      ui.max.visible = v.tab === 0 && v.view === "ready" && single.visible;
      ui.max.activated = !v.busy && !v.starting && maxSweeps(v) > 0;
    }
  }
  const update = proto.updateControls;
  proto.updateControls = function (...args) {
    const result = update.apply(this, args);
    const ui = controls.get(this);
    if (ui) layoutSweep(this, ui);
    return result;
  };
  function mount(v) {
    if (!v.state || !v.map) return;
    let ui = controls.get(v);
    if (!ui) {
      ui = {};
      controls.set(v, ui);
    }
    layoutSweep(v, ui);
    if (v.tab === 2 && v.board && !ui.add) {
      const add = new Button("一键加点", 140, 12);
      add.width = 140; add.height = 60;
      add.position.set(v.board.reset.x - 146, v.board.reset.y);
      add.on("pointerdown", e => e.stopPropagation());
      add.onClick = () => recommend(v);
      v.board.addChild(add);
      ui.add = add;
    }
  }
  const render = proto.renderTab;
  proto.renderTab = function (...args) {
    const result = render.apply(this,args);
    try { mount(this); } catch (err) { console.warn("[conquest]",err); }
    return result;
  };
  if (Popup.instance?.state) mount(Popup.instance);
}

export async function bootConquest(scope,dock) {
  installSpeed(scope.guildBattle, scope.gameSpeedMode);
  const { LabyrinthPopup } = await import(new URL("/assets/chunks/LabyrinthPopup.js", window.location.origin).href);
  installConquest(scope,dock,LabyrinthPopup);
}
