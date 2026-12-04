// 灵魂休息夜班值守（soul rest keeper）。
//
// 解决的问题只有一个：休息窗口上限 4 小时，人睡 8 小时，后 4 小时是白丢的。值守在第 4 小时
// 领一次、再开一次，一夜能收到约两段，而不是一段。
//
// 只走游戏自己的 service 层（和手点完全同一条路）：
//   /soulRest/getState   /soulRest/start   /soulRest/claim   /soulRest/skipCooldown
//
// 三条硬规则，全部来自 bundle 1.18.95.2，不是经验值：
//
// 1. 单次产出 = min(已休息分钟, 240) × bestMedalPerMin × 休息效率。
//    `e = Math.max(0, Math.min(144e5, now - soulRestStartAt))`，144e5ms = 240 分钟。
//    → 所以 **早领就是亏**：产出按时间线性缩，冷却/钻石一分不少。step() 里对"未满 4 小时"
//      的领取是硬拒绝，不是靠调用方克制。
//
// 2. `claim(withGem)`：true = 花 1000 钻把这次勋章翻倍（×2），false = 正常领取。
//    常量取自 SoulRestEndConfirmPopup：`GEM_COST = 1e3`、`BONUS_MULT = 2`，
//    按钮文案 `훈장 x 2`，钻石不足时 UI 直接挡下不请求。
//    注意：加倍不改变产出公式，只是把同一份产出再给一遍 —— 所以**只有满 4 小时领才划算**。
//    未满就领，加倍的是那一点点，1000 钻照样付。
//
// 3. `soulRestSkipCost = 200 × (soulRestSkipCount + 1)`，跳的是**领取后的冷却**，不是那 4 小时。
//    所以跳过只在"领完还想再开一段"时才有意义。用户反馈这个计数每天重置，但代码里看不到
//    重置逻辑（字段是服务端下发的），所以这里不假设它会归零：按实时读数算。
//    预算默认不设上限 —— 加倍（1000/次）和跳冷却（200 起递增）是两笔**并行**支出，
//    不是二选一。设了上限才会互相挤占，那时优先保加倍（收益确定、单价固定）。
//
// 状态的唯一来源是 getState 的回复，不是本地 user 对象。本地 user 只在动作成功后用
// setUserData 同步一下（让游戏自己的界面跟着走），决策不读它 —— 否则一个没刷新的本地字段
// 就能让值守整夜空转。
export const CAP_MS = 144e5; // 240 分钟，客户端硬编码
export const SKIP_STEP = 200; // 每次跳过的加价
export const BONUS_COST = 1000; // SoulRestEndConfirmPopup.GEM_COST，一次加倍
export const BONUS_MULT = 2; // SoulRestEndConfirmPopup.BONUS_MULT
export const REVIVE_BONUS_COST = 500; // GameOverPopup.onRebirthBonusClick 的固定扣费

// 领取判定只认 `now >= endAt`，不做"提前几秒也算满"的宽容。
// 客户端并没有"未满不许领"的硬限制（SoulRestEndConfirmPopup 直接按 min(144e5, now-startAt)
// 算待领产出），所以这是一条**策略**选择而不是服务端约束：产出按分钟线性长，越早领越少，
// 而后面的 1000 钻加倍是按次收的，不按时长打折 —— 早领等于用同样的钻买更小的一份。
// 宁可晚几秒（时钟落后时最多几秒），不要早。

/**
 * 服务端时间字段 → 毫秒。**不能写 Number()。**
 *
 * 证据在 `ha` 类的 setUserData（bundle 1.18.95.2）：
 *   this.soulRestStartAt = s.soulRestStartAt ? new Date(s.soulRestStartAt).getTime() : 0
 *   this.bestMedalPerMin = Number(s.bestMedalPerMin) || 0
 * 同一行里日期字段走 new Date、数值字段走 Number —— 说明日期是 ISO 字符串。
 * `Number("2026-12-04T00:00:00.000Z")` 是 NaN，一旦把 NaN 当 0，resting 就永远是 false，
 * 值守会整夜重复 start 并被服务端以 ALREADY_RESTING 拒掉。这是最难从单测里看出来的坑。
 */
export function toMs(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return 0;
}

/**
 * `getState` 回复里的 `body.user` → 决策用的扁平状态。
 * 字段名与 ha 类上的持久字段一一对应（bundle 1.18.95.2）：
 *   soulRestStartAt / soulRestEndAt / soulRestNextStartAt / soulRestSkipCount /
 *   bestMedalPerMin / gem
 */
export function toState(user) {
  const u = user && typeof user === "object" ? user : {};
  const startAt = toMs(u.soulRestStartAt);
  const nextStartAt = toMs(u.soulRestNextStartAt);
  const skipCount = Math.max(0, Number(u.soulRestSkipCount) || 0);
  return {
    // ha.isSoulResting 的判定就是 soulRestStartAt > 0，这里保持一致。
    resting: startAt > 0,
    startAt,
    endAt: toMs(u.soulRestEndAt),
    nextStartAt,
    // 200 × (count + 1)，和 ha.soulRestSkipCost 同一条式子。
    skipCost: SKIP_STEP * (skipCount + 1),
    skipCount,
    // 加倍与复活的判定读的都是 user.gem（UI 上的「보석」），不是 redGem。
    gems: Number(u.gem) || 0,
    record: Number(u.bestMedalPerMin) || 0,
  };
}

/**
 * 从 API 回复里取出 user。
 *
 * 官方代码里两种形状都存在（bundle 1.18.95.2）：
 *   - `reply.body.user`         —— SoulRestEndConfirmPopup.doClaim、assistant.claim 都是这么读
 *   - 直接平铺                   —— BaseService 的 unwrap 就是 `return t.body ?? t`
 * 认错了就等于"读不到状态"，值守会整夜空转，所以两种都要认。
 */
export function pickUser(reply) {
  if (!reply || reply.success !== true) return null;
  if (reply.body && reply.body.user) return reply.body.user;
  if (reply.body && reply.body.soulRestStartAt !== undefined) return reply.body;
  if (reply.user) return reply.user;
  return null;
}

/**
 * 纯决策：不碰网络，方便单测。
 *
 * @param {{resting:boolean,startAt:number,endAt:number,nextStartAt:number,skipCost:number,gems:number}} state
 * @param {{now:number,allowSkip:boolean,gemBudget:number,spent:number,bonus:boolean,gems:number}} opts
 * @returns {{action:'claim'|'start'|'skip'|'wait', delayMs?:number, cost?:number, bonus?:boolean, reason:string}}
 */
export function decide(state, opts = {}) {
  const now = Number(opts.now) || 0;
  const allowSkip = !!opts.allowSkip;
  const gemBudget = Number.isFinite(opts.gemBudget) ? opts.gemBudget : Infinity;
  const spent = Number(opts.spent) || 0;
  const wantBonus = !!opts.bonus;
  // 钻石优先取调用方刚读到的实时值，没给就回落到 state 里那份。
  const gems = Number.isFinite(Number(opts.gems)) ? Number(opts.gems) : Number(state && state.gems);

  if (!state) return { action: "wait", delayMs: 30000, reason: "没有状态" };

  const startAt = Number(state.startAt);
  const hasStart = Number.isFinite(startAt);
  // 同样不能写 `startAt ? ... : 0`：startAt=0 是"从零点开始"，不是"没有开始"。
  const endAt = Number(state.endAt) || (hasStart ? startAt + CAP_MS : 0);
  const nextStartAt = Number(state.nextStartAt) || 0;

  if (state.resting) {
    // 未满就领 = 按比例少拿，钻石和冷却照付。这条是硬拒绝。
    if (endAt && now >= endAt) {
      // 加倍和跳冷却是**两笔独立的开支**，不是二选一：
      // 这一笔付了，下一段冷却照样还会去跳。`gemBudget` 是两笔合起来的保险丝，
      // 默认不设（Infinity），只有你自己填了上限才会开始约束。
      // 闸只看两道：钻石够不够、总额有没有超。不过就退化成普通领取 —— 不是不领。
      const affordable =
        wantBonus &&
        BONUS_COST > 0 &&
        spent + BONUS_COST <= gemBudget &&
        (!Number.isFinite(gems) || gems >= BONUS_COST);
      if (affordable) {
        return { action: "claim", bonus: true, cost: BONUS_COST, reason: `休息已满 · 勋章 ×${BONUS_MULT}` };
      }
      return { action: "claim", bonus: false, cost: 0, reason: "休息已满" };
    }
    const left = endAt ? endAt - now : CAP_MS;
    return { action: "wait", delayMs: left, reason: "休息中", until: endAt };
  }

  if (nextStartAt && now < nextStartAt) {
    const cost = Number(state.skipCost) || 0;
    const affordable =
      cost > 0 && spent + cost <= gemBudget && (!Number.isFinite(gems) || cost <= gems);
    if (allowSkip && affordable) return { action: "skip", cost, reason: `跳冷却 ${cost} 钻` };
    return { action: "wait", delayMs: nextStartAt - now, reason: "冷却中", until: nextStartAt };
  }

  return { action: "start", reason: "可以开下一段" };
}

/**
 * 执行器。adapter 由 bootstrap 提供，四个方法都对应游戏自己的 service：
 *   read()   -> Promise<state>      （soulRest.getState 的 body.user）
 *   claim()  -> Promise<reply>      （soulRest.claim(false)）
 *   start()  -> Promise<reply>      （soulRest.start()）
 *   skip()   -> Promise<reply>      （soulRest.skipCooldown()）
 *
 * step() 只做一个决策，不睡；run() 才按 delayMs 排下一轮。这样测试可以不碰计时器。
 */
export class RestKeeper {
  constructor(adapter, { report = () => {}, onEvent = () => {}, log = null, now = () => Date.now() } = {}) {
    this.adapter = adapter;
    this.report = report;
    this.onEvent = onEvent;
    // 日志是可选依赖：没给就是一个空实现。设备上没有 console（retail WebView），
    // 所以 run 起来之后唯一的痕迹就是这份日志 —— 见 rest-log.mjs 的头注释。
    this.log = log;
    this.now = now;

    this.active = false;
    this.stopRequested = false;
    this.busy = false;
    this.inFlight = "";
    this.failures = 0;
    // 每一轮值守的代号。stop() / start() 都会 +1，run() 记住自己是哪一代。
    // 没有它会出现这种真实竞态：点「停止」后立刻点「开始」，stop() 只把 active 置 false 并
    // wake()，而旧 run() 的 while 要等下一次循环判断才发现 —— 而那一刻 start() 已经把
    // active 又设回 true，旧循环于是继续跑，和新起的 run() 并存：两倍决策、两倍花钻。
    this.runId = 0;
    // run() 的等待句柄：setOptions 改参数时把它摘掉，让循环立刻重新决策，
    // 而不是等满这一轮（最长 10 分钟）才发现"哦，开关变了"。
    this.sleepResolve = null;
    this.sleepTimer = 0;

    this.until = 0;
    this.allowSkip = true;
    this.bonus = true; // 默认勾上：满 4 小时领的时候花 1000 钻把勋章 ×2
    this.gemBudget = Infinity;

    this.claims = 0;
    this.doubled = 0;
    this.starts = 0;
    this.skips = 0;
    this.gemsSpent = 0;
    this.keptMs = 0; // 真正收进兜里的休息时长（按每次领取时的已休息分钟累加）
    this.lastAction = "";
    this.lastError = "";
    this.since = 0;
    this.state = null;
  }

  status(message) {
    return {
      active: this.active,
      message: message || this.lastAction || "就绪",
      claims: this.claims,
      doubled: this.doubled,
      starts: this.starts,
      skips: this.skips,
      gemsSpent: this.gemsSpent,
      keptHours: this.keptMs / 3600000,
      elapsedHours: this.since ? (this.now() - this.since) / 3600000 : 0,
      failures: this.failures,
      error: this.lastError,
      until: this.until,
      lastEarned: this.lastEarned,
      warning: this.warning,
      bonus: this.bonus === true,
      allowSkip: this.allowSkip === true,
      gemBudget: this.gemBudget,
      spending: this.describeSpending(),
    };
  }

  /** 写一条日志。tag 用短英文，避免 ASCII 转义把行撑长；内容用中文，读的人看得懂。 */
  note(lv, tag, message, extra) {
    if (!this.log || typeof this.log.push !== "function") return;
    try {
      this.log.push(lv, tag, message, extra);
    } catch (_) {}
  }

  emit(event) {
    try {
      this.onEvent(event);
    } catch (_) {}
    // 事件同时进日志。level 就按事件类型映射，不再另起一套。
    const lv = event && event.type === "error" ? "err" : event && event.type === "ok" ? "ok" : "info";
    this.note(lv, (event && event.label) || "event", (event && event.message) || (event && event.type) || "");
  }

  // 默认三个"要"：要加倍、要跳冷却、预算不设上限 —— 这三件事互不替代。
  start({ hours = 8, allowSkip = true, bonus = true, gemBudget = Infinity } = {}) {
    if (this.active) return false;
    this.active = true;
    this.stopRequested = false;
    this.runId += 1; // 新一轮：上一代 run() 若有残留，会因代号不符而退出
    this.failures = 0;
    this.claims = 0;
    this.doubled = 0;
    this.starts = 0;
    this.skips = 0;
    this.gemsSpent = 0;
    this.keptMs = 0;
    this.lastEarned = 0;
    this.warning = "";
    this.since = this.now();
    this.until = this.since + Math.max(0.5, Number(hours) || 8) * 3600000;
    this.allowSkip = !!allowSkip;
    this.bonus = !!bonus;
    this.gemBudget = Number.isFinite(Number(gemBudget)) ? Number(gemBudget) : Infinity;
    this.lastAction = "值守开始";
    this.note("info", "start", `值守 ${hours}h · ${this.describeSpending()} · 预算 ${Number.isFinite(this.gemBudget) ? this.gemBudget : "不限"}`);
    this.emit({ type: "start", label: "start", message: `值班 ${hours} 小时` });
    return true;
  }

  /**
   * 只读地喂一份实时状态进来：不开始值守、不发请求、不动任何计数。
   * 面板的「探测」和首屏显示用它 —— 否则开始之前 `status()` 里全是 0，
   * 记录（bestMedalPerMin）会显示"未读到"、花费估算会从 skipCount=0 起算（少报）。
   */
  observe(state) {
    if (!state || typeof state !== "object") return this.state;
    this.state = state;
    this.report(this.status());
    return this.state;
  }

  /** 当前三个花钱开关的快照，面板用来回显。 */
  options() {
    return {
      bonus: this.bonus === true,
      allowSkip: this.allowSkip === true,
      gemBudget: this.gemBudget,
      spending: this.bonus === true || this.allowSkip === true,
    };
  }

  /**
   * 运行中改花钱开关。不是"下次值守才生效"——下一次决策就用新值，并且立刻打断等待。
   * @param {{bonus?:boolean,allowSkip?:boolean,gemBudget?:number}} patch
   */
  setOptions(patch = {}) {
    if (!patch || typeof patch !== "object") return this.options();
    if ("bonus" in patch) this.bonus = patch.bonus === true;
    if ("allowSkip" in patch) this.allowSkip = patch.allowSkip === true;
    if ("gemBudget" in patch) {
      const n = Number(patch.gemBudget);
      this.gemBudget = Number.isFinite(n) ? Math.max(0, n) : Infinity;
    }
    this.lastAction = this.describeSpending();
    this.note("info", "opt", `开关 → ${this.describeSpending()} · 预算 ${Number.isFinite(this.gemBudget) ? this.gemBudget : "不限"}`);
    this.report(this.status());
    this.wake();
    return this.options();
  }

  /** 提前结束这一轮等待。只影响计时，不影响正在飞的动作。 */
  wake() {
    if (!this.sleepResolve) return false;
    const resolve = this.sleepResolve;
    this.sleepResolve = null;
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepTimer = 0;
    resolve();
    return true;
  }

  /** 一行话说清"现在花不花钱"，面板和日志共用。 */
  describeSpending() {
    if (this.bonus && this.allowSkip) return "加倍 + 跳冷却";
    if (this.bonus) return "只加倍，冷却等";
    if (this.allowSkip) return "只跳冷却，不加倍";
    return "不花钻石";
  }

  stop(reason = "手动停止") {
    if (!this.active) return;
    this.stopRequested = true;
    this.active = false;
    // 让还在跑的那一代 run() 立刻失效，不等它转完当前这一步。
    this.runId += 1;
    this.wake();
    this.lastAction = reason;
    this.emit({ type: "stop", label: "stop", message: reason });
    // 战绩放在最后一条：PC 端"看最后一行"就能知道这一夜干了什么，不用回溯整段。
    this.note("info", "stop", `值守结束：${reason} · 领 ${this.claims} 次（加倍 ${this.doubled}）· 花 ${this.gemsSpent} 钻`);
    this.report(this.status(reason));
  }

  async act(action, cost, bonus) {
    this.inFlight = action;
    try {
      let reply;
      // 第二个参数只有 false / true 两种取值：false = 正常领，true = 钻石加倍（1000 钻，×2）。
      // 这里传的是布尔量本身，不是 cost —— 传数字 1000 会被服务端当 withGem 的真值处理。
      if (action === "claim") reply = await this.adapter.claim(bonus === true);
      else if (action === "start") reply = await this.adapter.start();
      else reply = await this.adapter.skip();

      if (!reply || reply.success !== true) {
        const detail = (reply && (reply.error || reply.message)) || "success!=true";
        // 失败不做重试风暴：冷却中重复 start、未满重复 claim，服务端只会一直拒。
        this.failures += 1;
        this.lastError = `${action} 被拒：${detail}`;
        this.emit({ type: "refused", label: action, message: detail });
        this.inFlight = "";
        return { ok: false };
      }

      this.failures = 0;
      this.lastError = "";
      if (action === "claim") {
        this.claims += 1;
        // 真实到账：SoulRestEndConfirmPopup.doClaim 里 `a.body.claim.earnedMedal`
        // 就是"+N 훈장"那个数。拿它跟理论值比，第一夜就能自己发现"记录读错了"。
        const body = (reply && reply.body) || {};
        const earned = Number(body.claim && body.claim.earnedMedal);
        if (Number.isFinite(earned) && earned > 0) this.lastEarned = earned;
        // 加倍的钻石是服务端扣的（客户端只有 UI 层的一道 gem 检查），所以在这里记账，
        // 让面板上的花费和预算判断跟真实扣费对得上。
        if (bonus === true) {
          this.doubled += 1;
          this.gemsSpent += Number(cost) || BONUS_COST;
        }
      } else if (action === "start") this.starts += 1;
      else {
        this.skips += 1;
        this.gemsSpent += Number(cost) || 0;
      }
      const spentNow = bonus === true ? `${cost || BONUS_COST} 钻` : "";
      this.emit({ type: "ok", label: action, message: action === "skip" ? `${cost} 钻` : spentNow });
      this.inFlight = "";
      return { ok: true, body: reply.body };
    } catch (error) {
      this.failures += 1;
      this.lastError = `${action} 异常：${(error && error.message) || error}`;
      this.emit({ type: "error", label: action, message: this.lastError });
      this.inFlight = "";
      return { ok: false };
    }
  }

  /**
   * 用服务端报的真实到账反推"我的模型对不对"。
   * 理论单次产出 = 分钟 × 记录 × 休息效率，效率基础值 0.8、nest 点数还能往上抬，
   * 但客户端拿不到实时的 getNestRestPct，所以这里只用**宽区间**判明显异常：
   *   < 60%  → 记录（bestMedalPerMin）大概不是这条链用的值
   *   > 105% → 产出里还有我没算进来的加成
   * 落在中间就不吭声，免得每夜刷无意义的警告。
   */
  checkPayout(state, keeping, doubled) {
    const earned = Number(this.lastEarned) || 0;
    if (!earned || !keeping) return;
    const record = Number(state && state.record) || 0;
    if (!record) {
      this.warning = "记录未读到（bestMedalPerMin=0），单次满额估不出来；到账本身正常";
      return;
    }
    const upper = (keeping / 60000) * record * (doubled ? BONUS_MULT : 1);
    if (upper <= 0) return;
    const ratio = earned / upper;
    if (ratio < 0.6) {
      this.warning = `到账只有理论值的 ${(ratio * 100).toFixed(0)}%：记录 ${record}/分 可能不是这条链用的值`;
    } else if (ratio > 1.05) {
      this.warning = `到账是理论值的 ${(ratio * 100).toFixed(0)}%：产出里还有别的加成（记录不是唯一乘数）`;
    } else {
      this.warning = "";
    }
    if (this.warning) this.note("warn", "payout", this.warning);
  }

  /** 一次决策 + 一次动作。返回下一次该等多久。 */
  async step() {
    if (this.busy) return { action: "wait", delayMs: 5000, reason: "上一轮未结束" };
    this.busy = true;
    try {
      if (this.stopRequested || !this.active) {
        return { action: "wait", delayMs: Infinity, reason: "已停止" };
      }
      if (this.until && this.now() >= this.until) {
        this.stop("到点了");
        return { action: "wait", delayMs: Infinity, reason: "到点了" };
      }

      let state;
      try {
        state = await this.adapter.read();
      } catch (error) {
        this.failures += 1;
        this.lastError = `读取状态失败：${(error && error.message) || error}`;
        this.emit({ type: "error", label: "getState", message: this.lastError });
        return { action: "wait", delayMs: 60000, reason: "读不到状态" };
      }
      if (!state) {
        this.failures += 1;
        this.lastError = "getState 回复里没有 user";
        return { action: "wait", delayMs: 60000, reason: "读不到状态" };
      }
      this.state = state;
      // 读成功就把上一次读失败清掉。否则面板会一直挂着「读取状态失败：NO_SESSION」，
      // 而下面的记录/轮次其实已经在刷新 —— 2026-12-04 22:12 就是这么误报的：
      // 页面重载后 getState 前 60s 拿不到会话，之后接上了，错误行却再没人清。
      if (this.failures) this.failures = 0;
      if (this.lastError) this.lastError = "";
      this.report(this.status());

      const now = this.now();
      const plan = decide(state, {
        now,
        allowSkip: this.allowSkip,
        bonus: this.bonus,
        gemBudget: this.gemBudget,
        spent: this.gemsSpent,
        gems: state.gems,
      });

      // 每轮一条 plan，既是"为什么这么决定"，也是给 PC 端看的心跳：
      // 一次决策被 run() 的 10 分钟上限切成若干轮，所以这条至少每 10 分钟刷一次。
      // 字段全用短名，240 条的环形缓冲才装得下一整天。
      const endAt = Number(state.endAt) || 0;
      this.note("plan", "plan", `${plan.action} · ${plan.reason}`, {
        hb: 1,
        act: this.active ? 1 : 0,
        rest: state.resting ? 1 : 0,
        left: endAt ? Math.max(0, Math.round((endAt - now) / 60000)) : 0,
        dly: plan.delayMs && Number.isFinite(plan.delayMs) ? Math.round(plan.delayMs / 1000) : 0,
        rec: Math.round(Number(state.record) || 0),
        gem: Math.round(Number(state.gems) || 0),
        skip: Math.round(Number(state.skipCost) || 0),
        sp: this.gemsSpent,
        cl: this.claims,
      });

      if (plan.action === "wait") {
        this.lastAction = `${plan.reason}${plan.until ? `，${fmtLeft(plan.until - now)}后` : ""}`;
        this.report(this.status());
        return plan;
      }

      // 领取前先按真实已休息时长记账，用于面板上的"实际回收"。
      // 注意这里不能用 `state.startAt || now` 兜底：startAt 是合法数字（含极小值），
      // 用真假值判断会把"从 0 点开始"当成"没有开始"。
      const startAt = Number(state.startAt) || 0;
      const keeping = plan.action === "claim" ? Math.min(Math.max(0, now - startAt), CAP_MS) : 0;

      const result = await this.act(plan.action, plan.cost, plan.bonus);
      if (result.ok && plan.action === "claim") {
        this.keptMs += keeping;
        this.checkPayout(state, keeping, plan.bonus === true);
        const hours = (keeping / 3600000).toFixed(2);
        this.lastAction = plan.bonus
          ? `已领取 ${hours}h · 勋章 ×${BONUS_MULT}（${BONUS_COST} 钻）`
          : `已领取 ${hours}h（第 ${this.claims} 次）`;
      } else if (result.ok && plan.action === "start") {
        this.lastAction = "已开新一段";
      } else if (result.ok && plan.action === "skip") {
        this.lastAction = `已跳冷却（${plan.cost} 钻），下一轮开始`;
      } else if (!result.ok) {
        // 被拒时退避：首次 60 秒（多半是时钟偏差、差一点没满），逐次翻倍封顶 10 分钟，
        // 避免整夜空转，也避免"已经领过了"这种真拒绝把节奏拖成 5 分钟一次。
        this.report(this.status());
        const backoff = Math.min(60000 * Math.max(1, this.failures), 600000);
        return { action: "wait", delayMs: backoff, reason: this.lastError };
      }

      this.report(this.status());
      // 动作成功后立刻再走一轮：领完通常要接着 start，跳完冷却也要接着 start。
      // 返回的 action 是"刚做了什么"，不是"下一步"——调用方按 1.5 秒的短间隔重新决策即可。
      return {
        action: plan.action,
        delayMs: 1500,
        reason: this.lastAction,
        cost: plan.cost,
        bonus: plan.bonus === true,
      };
    } finally {
      this.busy = false;
      this.inFlight = "";
    }
  }

  async run() {
    // 记住自己属于哪一轮：stop() 之后 active 会被 start() 重新置 true，
    // 只靠 active 判断会让旧循环复活。代号对不上就退出。
    const myRun = this.runId;
    if (!this.active) return; // 已经被停掉：不要把它重新拉起来（否则"停止"无效）
    this.stopRequested = false;
    while (this.active && !this.stopRequested && this.runId === myRun) {
      const plan = await this.step();
      if (!this.active || this.stopRequested || this.runId !== myRun) break;
      if (!Number.isFinite(plan.delayMs)) break;
      // 上限 10 分钟一轮：本地时钟/服务端时钟漂移时也能自愈，不会一睡到底。
      const wait = Math.min(Math.max(1000, Number(plan.delayMs) || 30000), 600000);
      await new Promise(resolve => {
        this.sleepResolve = resolve;
        this.sleepTimer = setTimeout(() => {
          this.sleepResolve = null;
          this.sleepTimer = 0;
          resolve();
        }, wait);
      });
    }
    // 只有"这一代"才有资格把 active 关掉；中途被 stop/start 换掉的那一代不许动它。
    if (this.runId === myRun) this.active = false;
  }
}

/**
 * 一夜大概要花多少钻。只用来回答"上限该填多少"，不参与任何决策。
 * 满 4 小时才能领，所以领取次数不会超过 floor(hours/4)；每领一次配一次跳冷却。
 */
export function estimateCost({
  hours = 8,
  bonus = true,
  allowSkip = true,
  skipCost = SKIP_STEP,
  skipCount = 0,
  cooldownMin = 30,
} = {}) {
  const h = Math.max(0, Number(hours) || 0);
  const claims = Math.floor(h / 4);
  const skips = allowSkip ? claims : 0;
  // 跳过单价是 200 × (skipCount + 1)，逐次递增，不能简单乘个数。
  // skipCount 从服务端读到的当前值起算；读不到就按 0 算 —— 那样估出来是**下限**。
  let skipGems = 0;
  const baseCount = Math.max(0, Number(skipCount) || 0);
  const step = Number(skipCost) || SKIP_STEP;
  for (let i = 0; i < skips; i += 1) skipGems += step * (baseCount + i + 1);
  return {
    claims,
    skips,
    skipGems,
    gems: claims * (bonus ? BONUS_COST : 0) + skipGems,
    cooldownMin: Number(cooldownMin) || 0,
  };
}

export function fmtLeft(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
