// Fossil-mine driver for the inspected 2026-11-22 client (1.18.68-shell).
//
// Wraps the game's own swing path (MineMain.doDamage) instead of calling /mine/doDamage directly,
// so the board, the chest sprites and the hammer counter all keep updating exactly as they do
// when a player taps. The server is still the authority on health and on what a swing reveals —
// the automation only chooses where to swing.
// The dock is a singleton: whichever bootstrap loads first builds it, the other one joins.
export async function bootMine(scope, dock) {
  return import("./mine-panel.js?v=202612040037").then(({ installMinePanel }) => {
    installMinePanel({
    // Permissive for the dock tab, strict for stopping a run — see the recruit bootstrap.
    available() {
      try {
        // The data manager, not the popup: `scope.mine.getInstance()` would build a MinePopup just to answer
        // this poll, and the popup is not what makes the tool usable.
        return !!scope.mineData.getInstance();
      } catch (_) {
        return false;
      }
    },
    // The game's own way in is `Navigation.goMine()` → `MinePopup.show()` (after a maxWave gate we
    // are long past). `show()` is not a display toggle: it fetches /mine/status, loads the books,
    // builds the UI and mounts MineMain, so there is no lighter path that would leave a working
    // screen behind. `scope.mine` is MinePopup in the 1.18.68 bundle.
    async openScreen() {
      await scope.mine.getInstance().show();
      return { ok: true };
    },
    onScreen() {
      try {
        // Presence only — deliberately *not* `!!scope.mineData.getInstance().instance`. Settling a floor nulls
        // the instance for the ~1s the client spends on /mine/end, and treating that as "left the
        // screen" made continuous mode stop itself between floors (it did, on a real device).
        const view = scope.mine.getInstance();
        return !!view && !!view.parent && view.visible !== false;
      } catch (_) {
        return false;
      }
    },
    state() {
      const manager = scope.mineData.getInstance();
      const status = manager.status;
      const instance = manager.instance;
      const revealed = manager.revealedChests || [];
      const dug = revealed.filter(chest => chest.fullyExcavated).length;
      const total = Number(instance?.chestCount) || 0;
      return {
        hammerCount: Number(status.hammerCount) || 0,
        mineLevel: Number(status.mineLevel) || 0,
        mineExp: Number(status.mineExp) || 0,
        total,
        dug,
        loot: Number(instance?.boxCount) || 0,
        // The run is scored by fossils recovered, so it stops the moment the last one is out —
        // not when the grid is empty. `isCompleted` only flips after the player settles.
        finished: !!instance && (!!instance.isCompleted || (total > 0 && dug >= total)),
        // Cells of every revealed fossil that is not fully excavated. A fossil is 1x4, 4x1 or 2x2,
        // and `coordinates` carries all of them, so the planner knows the whole shape, not just
        // the cell that happened to reveal it.
        fossilCells: revealed
          .filter(chest => !chest.fullyExcavated && Array.isArray(chest.coordinates))
          .flatMap(chest => chest.coordinates.map(cell => ({ x: cell.x, y: cell.y }))),
      };
    },
    grid() {
      const instance = scope.mineData.getInstance().instance;
      const xNum = Number(instance?.xNum) || 0;
      const yNum = Number(instance?.yNum) || 0;
      // Server layout is blocks[y][x]; the client keeps the same order in instance.blocks.
      const blocks = instance?.blocks || [];
      return {
        xNum,
        yNum,
        health: (x, y) => Number(blocks?.[y]?.[x]) || 0,
      };
    },
    async hit(x, y, quad) {
      const manager = scope.mineData.getInstance();
      const was = manager.mine4XEnabled;
      manager.mine4XEnabled = !!quad;
      try {
        await scope.mineMain.getInstance().doDamage(x, y);
      } finally {
        manager.mine4XEnabled = was;
      }
      return { success: true };
    },
    // Settle the floor and open the next one.
    //
    // The client already settles by itself: the swing that uncovers the last fossil schedules
    // onComplete -> MineView.handleComplete(), which posts /mine/end and shows the reward popup.
    // Calling /mine/end from here as well raced that request and came back
    // MINE_NO_ACTIVE_INSTANCE (the first end had already closed the instance).
    //
    // So this does exactly what a player does — dismiss the popup — and nothing else. Popup.hide()
    // hands control to the game's own onConfirm (applyCompleteResultAndStartNext), which animates
    // the exp bar, re-applies status and posts /mine/start. Reusing that path is why the exp, the
    // pet/inventory mirrors and the next board all stay consistent.
    async settle() {
      const manager = scope.mineData.getInstance();
      const popup = scope.mineReward.getInstance();
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      // Read before the popup credits anything: the diamond line in the summary is the difference
      // this floor actually added, not the account total.
      let gemsBefore = null;
      try {
        gemsBefore = Number(scope.user.gem);
      } catch (_) {
        /* wallet not reachable from here; the gem line just stays empty */
      }

      // The popup only exists once handleComplete has come back from /mine/end, so this both waits
      // for the settle to finish and confirms it happened.
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        if (popup.parent) break;
        await sleep(100);
      }
      if (!popup.parent) {
        throw new Error("等待结算奖励弹窗超时，本轮结果未确认");
      }
      // The popup credits gem/honorCoin 300ms after show; dismissing sooner would skip the local
      // wallet update (the server already has it, but the dock counter would lag).
      await sleep(600);
      let gems = 0;
      try {
        if (gemsBefore !== null) gems = Math.max(0, (Number(scope.user.gem) || 0) - gemsBefore);
      } catch (_) {
        /* keep 0 */
      }
      popup.hide();

      // applyCompleteResultAndStartNext awaits an exp tween before it resets and starts the next
      // floor, so the new instance is not there immediately.
      const startDeadline = Date.now() + 25000;
      while (Date.now() < startDeadline) {
        const instance = manager.instance;
        if (instance && Array.isArray(instance.blocks) && instance.blocks.length > 0) {
          return {
            gems,
            hammerCount: Number(manager.status && manager.status.hammerCount) || 0,
          };
        }
        await sleep(150);
      }
      // No instance came back: usually no hammers left, so /mine/start was refused.
      if (Number(manager.status && manager.status.hammerCount) <= 0) {
        return { gems, hammerCount: 0, stopped: "锤子已用完" };
      }
      throw new Error("确认后未开出新矿洞");
    },
    // doDamage resolves before the reveal delay elapses, so the caller waits for the board to
    // settle rather than reading stale health.
    async settled(timeout) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (!scope.mineMain.getInstance().pending) return true;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      throw new Error("等待服务端同步超时");
    },
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    lock(locked) {
      let shield = document.getElementById("mine-shield");
      if (locked) {
        if (shield) return;
        shield = document.createElement("div");
        shield.id = "mine-shield";
        shield.style.cssText = "position:fixed;inset:0;z-index:99999;background:transparent;touch-action:none";
        document.body.append(shield);
      } else if (shield) {
        shield.remove();
      }
    },
    }, dock);
  });
}
