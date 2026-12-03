// Fossil mine automation for the inspected 2026-11-22 client (1.18.68-shell).
//
// The mine is a grid of blocks, each carrying server-owned health. One swing is one
// POST /mine/doDamage {xId, yId, mine4X} and the pattern it hits is fixed by the client:
//
//   normal : centre 2, orthographic neighbours 1 each          (5 cells, 6 damage, 1 hammer)
//   4X     : 3x3, centre 4, edges 3, corners 2                 (9 cells, 24 damage, 4 hammers)
//
// Damage is capped by the remaining health of each cell, so any damage aimed at a cell that is
// already cleared is thrown away — and so is any part of the pattern that falls outside the
// grid. That is the only inefficiency a client can control. Sweeping row by row wastes a lot of
// it: every swing lands on a cell whose neighbours are already at zero. This module instead
// scores every candidate cell by *effective* damage (the sum of min(damage, health) it would
// actually remove) and always swings where that number is highest.
//
// Revealed chests that are not fully excavated are hard priorities: those are known fossils, and
// exploring for new ones while a located one still sits under rubble is pure waste.

export const PATTERN_NORMAL = Object.freeze([
  { dx: 0, dy: 0, damage: 2 },
  { dx: -1, dy: 0, damage: 1 },
  { dx: 1, dy: 0, damage: 1 },
  { dx: 0, dy: -1, damage: 1 },
  { dx: 0, dy: 1, damage: 1 },
]);

export const PATTERN_4X = Object.freeze([
  { dx: 0, dy: 0, damage: 4 },
  { dx: -1, dy: 0, damage: 3 },
  { dx: 1, dy: 0, damage: 3 },
  { dx: 0, dy: -1, damage: 3 },
  { dx: 0, dy: 1, damage: 3 },
  { dx: -1, dy: -1, damage: 2 },
  { dx: -1, dy: 1, damage: 2 },
  { dx: 1, dy: -1, damage: 2 },
  { dx: 1, dy: 1, damage: 2 },
]);

export const COST_NORMAL = 1;
export const COST_4X = 4;

// Cells the pattern would touch, clipped to the grid. Anything outside is lost damage and is not
// returned, so callers can compare `cells.length` against `pattern.length` to see the loss.
export function cellsFor(pattern, x, y, xNum, yNum) {
  const cells = [];
  for (const part of pattern) {
    const cx = x + part.dx;
    const cy = y + part.dy;
    if (cx < 0 || cy < 0 || cx >= xNum || cy >= yNum) continue;
    cells.push({ x: cx, y: cy, damage: part.damage });
  }
  return cells;
}

// `health` is a function (x, y) -> remaining health. Missing/zero cells contribute nothing.
//
// `fossilSet` marks cells that belong to a revealed-but-unexcavated fossil (1x4 / 4x1 / 2x2).
// Damage landing on those is worth far more than damage on plain rock, because the run is scored
// by fossils recovered, not by grid cleared. It is counted separately so the two swing modes can
// be compared on damage-to-the-fossil per hammer rather than on raw coverage.
export function evaluate(pattern, x, y, grid, fossilSet) {
  const cells = cellsFor(pattern, x, y, grid.xNum, grid.yNum);
  let effective = 0;
  let wasted = 0;
  let hits = 0;
  let fossilDamage = 0;
  for (const cell of cells) {
    const health = Math.max(0, grid.health(cell.x, cell.y) || 0);
    const applied = Math.min(cell.damage, health);
    effective += applied;
    wasted += cell.damage - applied;
    if (health > 0) hits++;
    if (fossilSet && fossilSet.has(`${cell.x},${cell.y}`) && health > 0) fossilDamage += applied;
  }
  return { x, y, cells, effective, wasted, hits, fossilDamage };
}

export const FOSSIL_WEIGHT = 99;

// Picks the swing that does the most damage to a located fossil, then the most damage overall.
// Ties prefer less wasted damage, then more cells touched, then the upper-left corner so runs are
// reproducible.
export function chooseMove({ grid, pattern, fossilCells }) {
  const fossilSet = fossilCells && fossilCells.length
    ? new Set(fossilCells.map(cell => `${cell.x},${cell.y}`))
    : null;
  let best = null;
  for (let x = 0; x < grid.xNum; x++) {
    for (let y = 0; y < grid.yNum; y++) {
      const score = evaluate(pattern, x, y, grid, fossilSet);
      if (score.effective <= 0) continue;
      // A single point of damage on a located fossil outweighs clearing rock, but not by so much
      // that the planner ignores a swing that would finish the fossil *and* clear around it.
      score.value = score.effective + FOSSIL_WEIGHT * score.fossilDamage;
      if (!best || better(score, best)) best = score;
    }
  }
  return best;
}

function better(a, b) {
  if (a.value !== b.value) return a.value > b.value;
  if (a.wasted !== b.wasted) return a.wasted < b.wasted;
  if (a.hits !== b.hits) return a.hits > b.hits;
  if (a.y !== b.y) return a.y < b.y;
  return a.x < b.x;
}

// Decides between a normal swing and a 4X swing on *value per hammer spent*. The 4X pattern spreads
// its damage over nine cells, so it loses to a normal swing whenever the target is one tight
// fossil (1x4 / 2x2) — which is exactly the case the earlier coverage-based scoring got wrong.
// 4X still wins on open, untouched ground where both patterns reach the same rate, and there it
// also cuts the request count by four.
export function chooseWithMode({ grid, fossilCells, use4x }) {
  const normal = chooseMove({ grid, pattern: PATTERN_NORMAL, fossilCells });
  const quad = use4x ? chooseMove({ grid, pattern: PATTERN_4X, fossilCells }) : null;
  if (!normal && !quad) return null;
  if (!quad) return { ...normal, mode: "normal", cost: COST_NORMAL };
  if (!normal) return { ...quad, mode: "4x", cost: COST_4X };
  const perNormal = normal.value / COST_NORMAL;
  const perQuad = quad.value / COST_4X;
  if (perQuad >= perNormal) return { ...quad, mode: "4x", cost: COST_4X };
  return { ...normal, mode: "normal", cost: COST_NORMAL };
}

export class MineAutomation {
  constructor(adapter, report = () => {}, onEvent = () => {}) {
    this.adapter = adapter;
    this.report = report;
    this.onEvent = onEvent;
    this.running = false;
    this.stopRequested = false;
    this.inFlight = false;
    this.requests = 0;
    this.swings = 0;
    this.hammersSpent = 0;
    this.cleared = 0;
    this.blockedUntil = 0;
    this.maxRequests = 200;
    this.round = 0;
    this.settledRounds = 0;
    this.gems = 0;
  }

  stop() {
    this.stopRequested = true;
  }

  status(message) {
    return {
      message,
      running: this.running,
      swings: this.swings,
      requests: this.requests,
      hammersSpent: this.hammersSpent,
      cleared: this.cleared,
      round: this.round,
      settledRounds: this.settledRounds,
      gems: this.gems,
    };
  }

  // Strictly serial: one request in flight, the next leaves only after the reply has been read
  // back and the hammer count confirmed to have dropped.
  async send(label, action, timeout) {
    if (this.inFlight) throw new Error(`${label} 串行校验失败：上一个请求尚未返回`);
    if (Date.now() < this.blockedUntil) {
      throw new Error(`冷却中，还剩 ${Math.ceil((this.blockedUntil - Date.now()) / 1000)}s`);
    }
    if (this.requests >= this.maxRequests) throw new Error(`已达请求上限 ${this.maxRequests}`);

    this.inFlight = true;
    this.requests++;
    const index = this.requests;
    const startedAt = Date.now();
    this.onEvent({ type: "send", label, index });

    let timer = null;
    try {
      const result = await Promise.race([
        action(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error(`${label} 超过 ${timeout}ms 未返回，已停止并冷却 30 秒`);
            error.timedOut = true;
            reject(error);
          }, timeout);
        }),
      ]);
      const ms = Date.now() - startedAt;
      this.onEvent({ type: "recv", label, index, ms, success: result !== false });
      return { result, ms };
    } catch (error) {
      const ms = Date.now() - startedAt;
      this.onEvent({ type: "error", label, index, ms, message: (error && error.message) || String(error) });
      if (error && error.timedOut) this.blockedUntil = Date.now() + 30000;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      this.inFlight = false;
    }
  }

  // One mine floor, from the first swing to the last fossil. Returns whether the floor was
  // actually cleared — only a cleared floor can be settled into the next one.
  async digRound({ hammers, use4x, gap, timeout }) {
    while (true) {
      if (this.stopRequested) return { cleared: false, message: "已停止" };
      if (hammers > 0 && this.hammersSpent >= hammers) return { cleared: false, message: "已到锤数上限" };

      const state = this.adapter.state();
      if (state.finished) return { cleared: true, message: `第 ${this.round} 轮化石已全部挖出` };
      if (state.hammerCount <= 0) return { cleared: false, message: "锤子不足" };

      const budgetLeft = hammers > 0 ? hammers - this.hammersSpent : Infinity;
      const allowQuad = use4x && state.hammerCount >= COST_4X && budgetLeft >= COST_4X;
      const grid = this.adapter.grid();
      let move = chooseWithMode({ grid, fossilCells: state.fossilCells, use4x: allowQuad });
      if (!move) return { cleared: false, message: "没有可挖的格子了" };
      if (move.cost > state.hammerCount || move.cost > budgetLeft) {
        const fallback = chooseWithMode({ grid, fossilCells: state.fossilCells, use4x: false });
        if (!fallback) return { cleared: false, message: "没有可挖的格子了" };
        move = { ...fallback, mode: "normal", cost: COST_NORMAL };
      }

      const label = `第${this.round}轮 锤 (${move.x},${move.y}) ${move.mode} +${move.effective}`;
      const before = state.hammerCount;
      await this.send(label, () => this.adapter.hit(move.x, move.y, move.mode === "4x"), timeout);
      await this.adapter.settled(timeout);

      const after = this.adapter.state();
      const spent = before - after.hammerCount;
      if (spent <= 0) throw new Error(`${label} 未扣除锤子，服务端可能拒绝了这次挥击`);
      this.swings++;
      this.hammersSpent += spent;
      this.cleared += move.effective;
      this.report(this.status(`第 ${this.round} 轮进行中`));
      await this.adapter.wait(gap);
    }
  }

  // `hammers` is a budget in hammers actually consumed, not in swings: a 4X swing costs four, so
  // the loop must never overshoot the budget by choosing one when only one hammer is left.
  //
  // `rounds` is the number of mine floors to clear: the game itself starts the next floor the
  // moment the reward popup is confirmed (MineView.applyCompleteResultAndStartNext), so the only
  // thing "continuous" needs is to press that confirm without a human in the loop. 0 = no limit.
  // The budget is cumulative across floors, which is the useful reading: hammers are what a run
  // actually spends, floors are just how that spend is packaged.
  async run({ hammers = 20, rounds = 1, use4x = false, gap = 350, timeout = 15000, maxRequests = 200 } = {}) {
    if (this.running) return;
    this.running = true;
    this.stopRequested = false;
    this.requests = 0;
    this.swings = 0;
    this.hammersSpent = 0;
    this.cleared = 0;
    this.round = 0;
    this.settledRounds = 0;
    this.gems = 0;
    this.maxRequests = maxRequests;
    let message = "已完成";

    try {
      this.adapter.lock(true);
      this.report(this.status("进行中"));
      const target = rounds > 0 ? rounds : Infinity;
      while (true) {
        if (this.stopRequested) { message = "已停止"; break; }
        if (this.round >= target) {
          message = target === Infinity ? `已连挖 ${this.round} 轮` : `已完成 ${this.round} 轮`;
          break;
        }

        this.round++;
        this.report(this.status(`第 ${this.round} 轮开始`));
        const outcome = await this.digRound({ hammers, use4x, gap, timeout });
        message = outcome.message;

        // Anything other than a cleared floor ends the run: a hammer shortfall or a refused swing
        // leaves progress on the server, and settling then would throw that floor away.
        if (!outcome.cleared) break;
        if (this.round >= target) break;
        if (this.stopRequested) { message = "已停止"; break; }
        if (hammers > 0 && this.hammersSpent >= hammers) { message = "已到锤数上限"; break; }

        try {
          this.report(this.status(`第 ${this.round} 轮结算中`));
          // Two requests (end, then start), so it gets double the per-swing timeout.
          const settled = await this.send("结算并开下一轮", () => this.adapter.settle(), timeout * 2);
          const result = settled.result || {};
          // The adapter reads the gem delta straight off the popup's wallet credit; the reward
          // totals are the fallback for adapters that hand them over instead.
          const gems = Number(result.gems) || summarizeGems(result.rewards);
          this.settledRounds++;
          this.gems += gems;
          this.onEvent({ type: "round", round: this.round, gems, hammerCount: result.hammerCount });
          if (result.stopped) { message = result.stopped; break; }
          if (Number(result.hammerCount) <= 0) { message = "锤子已用完，停在结算后"; break; }
        } catch (error) {
          message = (error && error.message) || String(error);
          break;
        }
        await this.adapter.wait(gap);
      }
    } catch (error) {
      message = (error && error.message) || String(error);
    } finally {
      this.running = false;
      this.message = message;
      this.adapter.lock(false);
      this.report(this.status(message));
    }
  }
}

// The mine reward popup sums `rewards.totals` by `type` (see MineRewardPopup.sumReward), so the
// same field is what a log line should read rather than inventing a currency count.
export function summarizeGems(rewards) {
  const totals = rewards && Array.isArray(rewards.totals) ? rewards.totals : [];
  return totals
    .filter(entry => entry && entry.type === "gem")
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.num) || 0), 0);
}
