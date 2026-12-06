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
      if (!user?.userId || (replyUser.userId && replyUser.userId !== user.userId)) return;
      if (before && (before.userId !== user.userId || before.startAt !== user.soulRestStartAt)) return;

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
    } catch (error) {
      onError(error);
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
