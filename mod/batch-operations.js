const EFFECT_POWERS = [
  ["attackPct", "critChancePct", "critDmgPct", "skillDmgPct", "vsBigPct", "executePct"],
  ["hpPct", "defPct", "dmgReducePct", "evadePct", "lifeStealPct"],
  ["attackSpeedPct", "moveSpeedPct", "attackRangePct", "skillChargePct", "startManaPct"],
  ["levelTribe", "tribeSoldiers", "freeReroll", "goldPct"],
];
const DRAW_COUNTS = [10, 1];

export async function runBatch({ next, perform, check, onProgress, gap = 400 }) {
  let done = 0;
  for (;;) {
    check();
    const action = next();
    if (!action) return done;
    const count = await perform(action);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error("服务器未确认本次操作");
    done += count;
    onProgress(done);
    if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap));
  }
}

export function spiritStages(data, maxWave, minimumStars) {
  const level = Math.floor(maxWave / 100);
  return data.bookList.filter(stage =>
    stage.rewardType === "PET" && stage.petKindNum > 0 && level >= stage.reqLevel &&
    (data.getStageVO(stage.kindNum)?.star ?? 0) >= minimumStars
  );
}

export function spiritSweepPlan(data, maxWave, petOrder) {
  const order = new Map(petOrder.map((id, index) => [id, index]));
  return spiritStages(data, maxWave, 3)
    .filter(stage => order.has(stage.petKindNum))
    .map(stage => ({
      kindNum: stage.kindNum,
      petKindNum: stage.petKindNum,
      remaining: Math.max(0, stage.numTry - data.getStageVO(stage.kindNum).dailyCount),
    }))
    .filter(stage => stage.remaining > 0)
    .sort((a, b) => order.get(a.petKindNum) - order.get(b.petKindNum) ||
      a.kindNum - b.kindNum);
}

export function nextUpgrade(meta, kind, isRosterKind, cardState) {
  if (!Array.isArray(meta?.cards) || !Number.isFinite(meta.gold)) throw new Error("军团单位资料未就绪");
  for (const card of meta.cards) {
    const isHero = card.rarity === "legend" || card.rarity === "mythic";
    if (isHero !== (kind === "hero") || !card.owned || !isRosterKind(card.kindNum)) continue;
    if (cardState(meta, card.kindNum).canLevelUp) return card;
  }
  return null;
}

export function nextCrystalMerge(view) {
  if (view?.grouping !== "power" || view.effectScope !== "all-corps") throw new Error("水晶合成资料未就绪");
  if (view.battlePending) throw new Error("战斗中无法批量合成");
  const count = view.mergeCount ?? 4;
  if (!Number.isSafeInteger(count) || count < 2 || !Number.isSafeInteger(view.maxGrade) ||
      ![view.items, view.catalog, view.slots].every(Array.isArray) || !view.slots.every(Array.isArray)) {
    throw new Error("水晶合成规则异常");
  }
  const equipped = new Set(view.slots.flat());
  const definitions = new Map(view.catalog.map(entry => [entry.kind, entry]));
  const groups = new Map();
  for (const item of [...view.items].sort((a, b) => a.grade - b.grade)) {
    if (item.locked || equipped.has(item.id) || item.grade >= view.maxGrade ||
        !Number.isInteger(item.grade) || typeof item.id !== "string") continue;
    const definition = definitions.get(item.kind);
    if (!definition) continue;
    const found = EFFECT_POWERS.findIndex(effects => effects.includes(definition.effect));
    const power = definition.power ?? (found < 0 ? 4 : found);
    if (!Number.isInteger(power) || power < 0 || power > 4) continue;
    const key = `${item.grade}/${power}`;
    if (!groups.has(key)) groups.set(key, new Set());
    const ids = groups.get(key);
    ids.add(item.id);
    if (ids.size === count) return { ids: [...ids], grade: item.grade, power };
  }
  return null;
}

export function crystalTickets(view) {
  if (!view?.tickets || typeof view.tickets !== "object") throw new Error("水晶召唤券库存未就绪");
  const balances = Object.values(view.tickets);
  if (balances.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error("水晶召唤券库存异常");
  return balances.reduce((sum, value) => sum + value, 0);
}

export function nextDraw(tickets, one = 1, ten = 10) {
  if (![tickets, one, ten].every(Number.isSafeInteger) || tickets < 0 || one < 1 || ten < 1) {
    throw new Error("召唤券或兑换规则异常");
  }
  const cost = { 1: one, 10: ten };
  const count = DRAW_COUNTS.find(value => tickets >= cost[value]);
  return count ? { count, cost: cost[count] } : null;
}
