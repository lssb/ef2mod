import { createLegionChain } from "./legion-chain.js?v=202612082325";

const SPEEDS = [1, 2, 4, 8];
const SPEED_KEY = "ef2.legion.run.battleSpeed";
const PICK_DELAY_MS = 1250;
const DEPLOY_DELAY_MS = 750;
const INTERRUPTS = new Set(["ad-revive", "run-confirm", "run-pause"]);

function troopCount(corp) {
  return (corp?.counts ?? []).reduce((total, count) => total + (Number(count) || 0), 0);
}

function promotionGain(unitGrade, currentKind, nextKind, evolved, hero) {
  if (!(currentKind > 0 && nextKind > 0) || currentKind === nextKind) return 0;
  const current = unitGrade(currentKind, evolved);
  const next = unitGrade(nextKind, evolved);
  if (!(current > 0 && next > 0)) return 0;
  const frameTier = grade => hero ? Math.min(8, Math.max(5, grade)) : Math.min(4, Math.max(1, grade));
  return frameTier(next) - frameTier(current);
}

export function chooseLegionCard(
  { cards, corps, corpsOrder, wave, totalWaves },
  unitGrade = () => 0,
  heroIconKind = corp => corp.heroKind,
) {
  if (cards?.length !== 3) return -1;
  corps = corps ?? [];

  const deployed = new Set(corpsOrder?.length ? corpsOrder : corps.map((_, index) => index));
  const lastWaves = totalWaves > 0 && wave / totalWaves >= 0.65;
  const army = [...deployed].map(index => corps[index]).filter(Boolean);
  const strength = army.map(corp => 4 + troopCount(corp));
  const average = (strength.reduce((sum, weight) => sum + weight, 0) / (army.length || 1)) || 4;

  let best = -1;
  let bestScore = -Infinity;
  const offered = [];
  for (const [index, card] of cards.entries()) {
    if (!card) continue;
    offered.push(index);
    const target = corps[card.corp];
    const troops = troopCount(target);
    const fielded = deployed.has(card.corp) && !!target;
    const weight = fielded ? Math.min(1.6, (4 + troops) / average) : 0;
    const partner = deployed.has(card.partner) && corps[card.partner] ? 1 : 0;
    const amount = Number.isFinite(card.amount) ? Math.max(0, card.amount) : undefined;
    const add = lastWaves ? 2.1 : 3.2;
    let score;
    switch (card.type) {
      case "newHero":
        score = card.heroKind > 0 && army.length < 5 ? (lastWaves ? 16 : 26) + (amount ?? 0) * add : 0;
        break;
      case "soldierAdd":
        score = fielded ? (amount ?? 3) * add : 0;
        break;
      case "dualSoldier":
        score = (Number(fielded) + partner) * (amount ?? 0) * add;
        break;
      case "heroLevel":
        score = (amount ?? 6) * weight * 1.35;
        break;
      case "soldierLevel":
        score = (amount ?? 6) * weight * Math.min(troops / 4, 2);
        break;
      case "legionLevel":
        score = (amount ?? 0) * weight * 2.6;
        break;
      case "dualLevel":
        score = (amount ?? 0) * (weight + partner) * 2.25;
        break;
      case "armyLevel":
        score = (amount ?? 0) * army.length * 2.5;
        break;
      case "armyBuff": {
        const stat = { attackPct: 1, hpPct: 0.9, attackSpeedPct: 0.95, attackRangePct: 0.5, moveSpeedPct: 0.3 };
        score = (amount ?? 0) * army.length * (stat[card.buffStat ?? "attackPct"] ?? 0.45) * (lastWaves ? 1.35 : 1);
        break;
      }
      case "heroUp":
        score = 13 * weight;
        break;
      case "soldierUp":
        score = Math.min(troops, 6) * 2.2 * weight;
        break;
      case "soldierAllUp":
        score = Math.min(troops, 16) * 2.9 * weight;
        break;
      case "soldierChange": {
        score = card.element && fielded ? Math.min(troops, 10) * 0.75 : 1.5 * weight;
        if (fielded && troops > 0 && !card.element) {
          const evolved = target.counts.some((count, tier) => tier > 0 && count > 0);
          const gain = promotionGain(unitGrade, target.soldierKind, card.soldierKind, evolved, false);
          score += gain * Math.min(troops, 16) * 2.4 * weight;
        }
        break;
      }
      case "heroChange": {
        score = fielded && !target.heroKind ? 18 : 1.5 * weight;
        if (fielded && target.heroKind) {
          const gain = promotionGain(unitGrade, heroIconKind(target), card.heroKind, target.heroStage >= 1, true);
          const level = Math.min(30, target.heroShownLevel ?? target.heroLevel ?? 1);
          score += gain * (28 + level * 0.35) * (0.75 + 0.25 * weight);
        }
        break;
      }
      case "tactic":
        score = fielded && partner ? (card.tacticMaxPercent ?? 0) * 0.75 : 0;
        break;
      default:
        continue;
    }

    const rarity = card.rarity === "epic" ? 0.2 : card.rarity === "rare" ? 0.1 : 0;
    if (score + rarity > bestScore) {
      best = index;
      bestScore = score + rarity;
    }
  }
  if (best >= 0) return best;
  return offered[Math.floor(Math.random() * offered.length)] ?? -1;
}

export async function bootLegionRun(scope, dock) {
  const url = name => new URL("/assets/chunks/" + name, window.location.origin).href;
  const [client, pixi, runText] = await Promise.all([
    import(url("Legion2Flow.js")), import(url("vendor-pixi.js")), import(url("miniAscentText2.js")),
  ]);
  installLegionRun(client, pixi.z, dock, runText.h, () => scope.user?.userId);
}

export function installLegionRun(client, Text, dock, heroIconKind, getPlayer) {
  const modern = client.a9?.prototype?.sweep && client.aJ?.name === "UILayer";
  const Layer = modern ? client.aJ : client.aE;
  const Store = modern ? client.a9 : client.a3;
  const unitGrade = modern ? client.aD : client.ax;
  const { c: addButton, C: Toast } = client;
  const layer = Layer?.prototype;
  if (!layer?.addChild || !Store?.getInstance || !addButton || !Text) {
    throw new Error("找不到军团战原生闯关界面");
  }

  const { addChild } = layer;
  const views = new WeakSet();
  let current;
  let armed = false;
  let timer;
  let lastWave = 0;

  const message = text => Toast?.getInstance()?.showMessage(text);
  const Shell = client.M;
  const chain = typeof Shell?.prototype?.present === "function" && typeof getPlayer === "function"
    ? createLegionChain({ Store, Shell, addButton, message, dock, getPlayer, disarm: () => stop(undefined, true) })
    : null;
  dock.registerActivity("军团闯关 Auto", () => armed);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
  });

  function stop(reason, keepChain = false) {
    clearTimeout(timer);
    const wasArmed = armed;
    armed = false;
    lastWave = 0;
    const button = current?.button;
    if (button && !button.destroyed) button.setText("Auto");
    if (!keepChain && chain?.stop(reason)) return;
    if (wasArmed && reason) message(reason);
  }

  function live(state) {
    const { view } = state;
    return current === state && view.parent && !view.destroyed && !document.hidden;
  }

  function schedule(state) {
    clearTimeout(timer);
    if (!armed || !live(state) || state.kind === "hud") return;

    const { view, kind } = state;
    timer = setTimeout(() => {
      if (!armed || !live(state)) return;
      if (chain?.active() && !chain.acceptRun()) return;
      if (view.busy || view.children.some(child => INTERRUPTS.has(child.label))) {
        stop("Auto 已停止，请处理当前界面");
        return;
      }
      if (state.attempted) return;

      if (kind === "deploy") {
        const wave = view.input.wave;
        if (wave <= lastWave) {
          stop("本波需要重试，Auto 已停止");
          return;
        }
        if (!view.input.formation?.some(slot => slot >= 0)) {
          stop("请先布阵，Auto 已停止");
          return;
        }
        state.attempted = true;
        lastWave = wave;
        view.onStart();
        return;
      }

      const offer = Store.getInstance().run?.cardRewards?.current;
      if (offer?.cards !== view.input.cards || offer.id !== state.offerId || view.selected >= 0) {
        stop("选卡界面状态已变化，Auto 已停止");
        return;
      }
      const index = chooseLegionCard(view.input, unitGrade, heroIconKind);
      if (index < 0) {
        stop("卡组数据不完整，Auto 已停止");
        return;
      }
      state.attempted = true;
      view.tap(index);
      if (!armed || !live(state) || view.busy || view.selected !== index) {
        stop("选卡状态已变化，Auto 已停止");
        return;
      }
      state.pendingPick = index;
      view.confirm();
    }, kind === "pick" ? PICK_DELAY_MS : DEPLOY_DELAY_MS);
  }

  function paint(state) {
    const { view } = state;
    if (!view.parent || view.destroyed) return;
    if (state.button && !state.button.destroyed) {
      state.button.setText(armed ? "停止" : "Auto");
      return;
    }
    state.button = addButton(view, 534, (view.input.safeTop ?? 0) + 85, {
      label: "ef2-legion-auto", size: "S", tone: "navy", w: 86,
      text: armed ? "停止" : "Auto",
      onTap() {
        if (!live(state)) return;
        if (armed) return stop();
        if (state.attempted || view.busy) return;
        armed = true;
        lastWave = state.kind === "hud" ? view.input.wave : 0;
        paint(state);
        schedule(state);
      },
    });
  }

  function mount(view, kind, offerId) {
    const state = { view, kind, offerId };
    views.add(view);
    current = state;
    if (chain?.acceptRun()) armed = true;
    view.once("destroyed", () => queueMicrotask(() => {
      if (current !== state) return;
      current = undefined;
      stop();
    }));
    view.on("childAdded", child => {
      if (current === state && INTERRUPTS.has(child.label)) stop();
    });

    if (kind === "hud") {
      enhanceSpeed(view, Text);
    } else {
      const { redraw, setBusy } = view;
      if (kind === "pick") {
        const { onPick } = view;
        view.onPick = function (index) {
          if (state.pendingPick === index) {
            state.pendingPick = undefined;
            if (!armed || !live(state)) {
              state.attempted = false;
              this.selected = -1;
              this.setBusy(false);
              return;
            }
          }
          return onPick.call(this, index);
        };
      }
      view.redraw = function (...args) {
        const result = redraw.apply(this, args);
        paint(state);
        return result;
      };
      view.setBusy = function (busy) {
        const result = setBusy.call(this, busy);
        if (!busy && current === state && state.attempted) {
          state.attempted = false;
          stop("操作未完成，Auto 已停止");
        }
        return result;
      };
    }
    paint(state);
    schedule(state);
  }

  layer.addChild = function (...children) {
    const result = addChild.apply(this, children);
    for (const view of children) {
      if (!view?.input || views.has(view)) continue;
      const kind = view.constructor.name;
      try {
        if (kind === "RunMerchantView" || kind === "RunResultView") {
          current = undefined;
          const handled = kind === "RunMerchantView" ? chain?.merchant(view) : chain?.result(view);
          if (!handled) stop(kind === "RunMerchantView" ? "已到商人页面，Auto 已停止" : undefined);
        } else if (kind === "RunBattleHud" && typeof view.onSpeed === "function") {
          mount(view, "hud");
        } else if (kind === "RunDeployView" && view.input.plate !== false && typeof view.onStart === "function") {
          mount(view, "deploy");
        } else if (kind === "RunCardPick" && typeof view.onReroll === "function" && typeof view.onPick === "function") {
          const offer = Store.getInstance().run?.cardRewards?.current;
          if (offer && offer.cards === view.input.cards) mount(view, "pick", offer.id);
        }
      } catch (error) {
        stop();
        console.warn("[ef2mod] legion run UI", error);
      }
    }
    return result;
  };
}

function enhanceSpeed(view, Text) {
  const { drawSpeed, onPause, onSpeed } = view;
  const speedButton = findSpeedButton(view);
  if (!speedButton || typeof drawSpeed !== "function") return;

  const apply = speed => {
    view.setSpeed(speed);
    onSpeed.call(view, speed);
    try { window.localStorage.setItem(SPEED_KEY, String(speed)); } catch (_) {}
  };
  view.drawSpeed = function (speed) {
    if (speed <= 2) return drawSpeed.call(this, speed);
    for (const child of this.speedGlyph.removeChildren()) child.destroy();
    const label = new Text({
      text: speed + "×",
      style: { fill: 0xffd84d, fontFamily: "Arial", fontSize: 24, fontWeight: "bold" },
      resolution: 2,
    });
    label.anchor.set(0.5);
    label.position.set(19, 19);
    label.eventMode = "none";
    this.speedGlyph.addChild(label);
  };
  speedButton.opts.onTap = () => {
    const current = SPEEDS.indexOf(view.input.speed);
    apply(SPEEDS[(current + 1) % SPEEDS.length]);
  };
  view.onPause = function () {
    onPause?.call(this);
    const popup = this.children.find(child => child.label === "run-pause" && !child.destroyed);
    if (popup) enhancePause(popup, this.input.speed, apply);
  };

  let saved;
  try { saved = Number(window.localStorage.getItem(SPEED_KEY)); } catch (_) {}
  if (SPEEDS.includes(saved)) apply(saved);
}

function findSpeedButton(view) {
  for (let node = view.speedGlyph; node && node !== view; node = node.parent) {
    if (typeof node.opts?.onTap === "function") return node;
  }
}

function enhancePause(popup, speed, apply) {
  const group = popup.children.find(child => child.children?.some(node => node.label === "run-speed"));
  const original = group?.children.find(node => node.label === "run-speed");
  if (!original?.opts || original.items?.length !== 2 || typeof popup.resume !== "function") return;
  let chosen = speed;
  const segment = new original.constructor(
    SPEEDS.map(value => value + "×"), original.opts, Math.max(0, SPEEDS.indexOf(speed)),
    index => { chosen = SPEEDS[index]; },
  );
  segment.position.set(original.x, original.y);
  group.addChildAt(segment, group.getChildIndex(original));
  original.destroy({ children: true });
  const { resume } = popup;
  popup.resume = function () {
    resume.call(this);
    apply(chosen);
  };
}
