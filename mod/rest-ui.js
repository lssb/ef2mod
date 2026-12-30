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
  // The live client stores fields on the UserInfoManager class; API replies are objects.
  const u = user ?? {};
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
    skipCost: 200 * (skipCount + 1),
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

// Match the game's manual start/claim transitions without replaying either request.
export function installRestUI({ user, hud, layer, battleManager, events }, onError = () => {}) {
  let shownStartAt = 0;

  function reconcile() {
    try {
      const manager = battleManager?.getInstance();
      if (!manager?.isIdleBattleActive()) return;
      const battle = manager.getIdleBattle();
      const view = layer?.getInstance();
      if (!battle || !view?.parent) return;

      const startAt = user?.soulRestStartAt || 0;
      if (!startAt) {
        shownStartAt = 0;
        if (view.visible) view.hide();
        return;
      }
      if (!view.visible) {
        if (shownStartAt !== startAt) battle.onSoulRestStart();
        view.show();
      }
      if (view.visible) shownStartAt = startAt;
    } catch (error) {
      onError(error);
    }
  }

  function snapshot() {
    return { userId: user?.userId, startAt: user?.soulRestStartAt };
  }

  function apply(replyUser, state, { before, action = false } = {}) {
    try {
      // A late read must not undo a manual transition or apply a prior account's state.
      if (!user?.userId || (replyUser.userId && replyUser.userId !== user.userId)) return false;
      if (before && (before.userId !== user.userId || before.startAt !== user.soulRestStartAt)) return false;

      const wasResting = user.soulRestStartAt;
      const oldCooldown = user.soulRestNextStartAt;
      if (action && replyUser.userId) user.setUserData(replyUser);
      else {
        // getState may contain only the rest fields. The native full-user setter resets
        // unrelated fields when they are absent, so a poll only updates what it received.
        if (Object.hasOwn(replyUser, "soulRestStartAt")) user.soulRestStartAt = state.startAt;
        if (Object.hasOwn(replyUser, "soulRestEndAt")) user.soulRestEndAt = state.endAt;
        if (Object.hasOwn(replyUser, "soulRestNextStartAt")) user.soulRestNextStartAt = state.nextStartAt;
        if (Object.hasOwn(replyUser, "soulRestSkipCount")) user.soulRestSkipCount = state.skipCount;
        if (Object.hasOwn(replyUser, "bestMedalPerMin")) user.bestMedalPerMin = state.record;
      }
      reconcile();
      if (action || wasResting !== user.soulRestStartAt || oldCooldown !== user.soulRestNextStartAt) {
        hud?.getInstance().updateAll();
      }
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  const dispatcher = events?.getInstance();
  // Native scene changes finish mounting on their own turn.
  const afterSceneChange = () => queueMicrotask(reconcile);
  dispatcher?.addEventListener("GameReady", afterSceneChange);
  dispatcher?.addEventListener("BattleSwitch", afterSceneChange);
  reconcile();
  return { snapshot, apply };
}
