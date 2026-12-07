
// 100-pull recruit for the inspected client.
//
// @@<key> are game symbols: the bundle is minified and every name in it is reassigned on each build, so
// the names live in game-symbols.json and are substituted here at build time. Nothing in this file
// may hard-code one — if a symbol moves, only the table changes.
//
// The panel only drives the refresh → buy-all loop; it does not touch the game's own batch
// purchase (that path costs 10000 gems per hero, measured against the live server).
// The dock is a singleton: whichever bootstrap loads first builds it, the other one joins.
export async function bootRecruit(scope, dock) {
  return import("./recruit-100.js?v=202612071851").then(({ installRecruit100 }) => {
    const batchButtons = new WeakMap();
    let releaseInput;
    installRecruit100({
    // Two levels on purpose. `available` decides whether the dock shows the tab, and it stays
    // permissive: the panel only reads data that exists everywhere, and a tab that can never be
    // opened is worse than one opened on the wrong screen. `onScreen` is the strict form, used to
    // stop a running loop the moment the recruit screen closes.
    available() {
      try {
        // Gated on the hero data manager, not on the recruit sub-view. The sub-view is only built
        // the first time its screen is opened, so an `scope.hire.instance` test hides the tab — and with
        // it the 打开招募界面 button — on exactly the cold start that button exists for.
        return !!scope.heroData.getInstance();
      } catch (_) {
        return false;
      }
    },
    // Walks to 菜单 → 英雄 → 招募 through the game's own navigation service (the same one the
    // tutorial and the shortcut icons use). It moves the bottom tab's selection, plays the click
    // sound and refreshes the sub-view; setting the content view by hand leaves the tab highlight
    // on the previous menu.
    //
    // The mine is a popup and lives above the menu layer, so switching to 招募 while it is up lands
    // the new screen *underneath* it — the tab moves, the player still sees 化石发掘, and onScreen()
    // reports success because HeroView really is mounted. Dismiss it first, the way its own × does.
    async openScreen() {
      try {
        const mine = scope.mine.getInstance();
        if (mine.parent) mine.hide();
      } catch (_) {
        /* mine never opened — nothing covering the hero screen */
      }
      await scope.nav.getInstance().goHeroHire();
      return { ok: true };
    },
    onScreen() {
      try {
        const view = scope.hire.instance;
        return !!view && !!view.parent;
      } catch (_) {
        return false;
      }
    },
    isPending: () => scope.hireMenu.instance?.requestPending === true,
    mountBatchButton(onPress) {
      const Menu = scope.hireMenu;
      const updateLayout = Menu?.prototype.updateLayout;
      if (typeof updateLayout !== "function") throw new Error("找不到招募菜单布局");
      let running = false;
      const layoutButton = menu => {
        let button = batchButtons.get(menu);
        const refresh = menu.btnRefresh;
        if (!button) {
          button = new refresh.constructor("批量招募", 86, 14);
          button.lbl.textSize = 17;
          button.width = 86;
          button.on("pointertap", () => {
            if (running || !menu.requestPending) onPress();
          });
          menu.addChild(button);
          batchButtons.set(menu, button);
        }
        const leftOfControls = Math.min(
          refresh.x, menu.lblTime.x, menu.lblCost.x,
          ...[menu.btnResetEvent, menu.btnMassiveBuy].filter(item => item.visible).map(item => item.x),
        ) - 6;
        const title = menu.lblTitle;
        const x = leftOfControls - 86;
        const inline = x >= title.x + title.width + 6;
        button.x = inline ? x : title.x;
        button.y = inline ? refresh.y : title.y + title.height + 2;
        button.height = inline ? refresh.height : 27;
        button.visible = button.x + button.width <= leftOfControls && button.y + button.height <= menu.height;
      };
      if (Menu.instance) layoutButton(Menu.instance);
      Menu.prototype.updateLayout = function (...args) {
        const result = updateLayout.apply(this, args);
        try {
          layoutButton(this);
        } catch (error) {
          Menu.prototype.updateLayout = updateLayout;
          console.warn("[recruit] 原生批量招募按钮未加载", error);
        }
        return result;
      };
      return (active, stopping) => {
        running = active;
        const button = batchButtons.get(Menu.instance);
        if (!button) return;
        const label = stopping ? "停止中" : active ? "停止" : "批量招募";
        if (button.text !== label) {
          button.text = label;
          button.width = 86;
        }
      };
    },
    showBatchResult(message) {
      scope.mineKit?.().message(message);
    },
    state() {
      // Owned heroes live in ownedUnitList, aggregated per hero kind with a `count`; `list` is the
      // 10-slot battle team and says nothing about how many heroes were actually recruited.
      const owned = scope.heroData.getInstance().ownedUnitList;
      return {
        gem: Number(scope.user.gem),
        medal: Number(scope.user.medal),
        heroes: owned.reduce((sum, unit) => sum + (Number(unit.count) || 0), 0),
        kinds: owned.length,
      };
    },
    resources: () => ({ gem: Number(scope.user.gem), medal: Number(scope.user.medal) }),
    offers: () => scope.heroData.getInstance().buyableUnitList
      .filter(offer => offer.id !== -1 && offer.kindNum !== -1)
      .map(offer => ({ id: offer.id, payType: offer.payType, gem: Number(offer.gem), medal: Number(offer.medal) })),
    refreshCost() {
      const menu = scope.hireMenu.getInstance();
      menu.udpateRefreshCost();
      menu.updateResetEvent();
      const remaining = menu.duration - 0.001 * (scope.serverTime.time - scope.heroData.getInstance().lastBuyRefreshTime);
      return remaining > 0 ? menu.refreshCost / menu.divide : 0;
    },
    refresh: paid => scope.services.getInstance().hero.refreshBuyableHeroes(paid),
    buyMedals: () => scope.services.getInstance().hero.buyHeroAllByMedal(),
    buyHero: id => scope.services.getInstance().hero.buyHero(id),
    // No side effect, no cost. This is what tells "the purchase landed but its reply was lost" apart
    // from "it never happened": a bought hero leaves the shop, so the shelf is the authoritative
    // answer. The reply is shaped like a normal user-info patch ({hero:{buyable:[...]}...}), and
    // setUserInfo only applies the keys it actually carries, so feeding it one is safe.
    async reload() {
      const response = await scope.services.getInstance().hero.getBuyableHeroes();
      const body = response && response.body;
      if (response && response.success && body) {
        try {
          if (body.hero || body.user) scope.user.setUserInfo(body);
          else if (Array.isArray(body.buyable)) scope.heroData.getInstance().setData(body);
        } catch (_) {
          /* the reconcile check still works off offers(); only the display is stale */
        }
        try {
          scope.hud.getInstance().updateAll();
          scope.hire.getInstance().setData();
        } catch (_) {
          /* same: the dock reads the manager directly */
        }
      }
      return response;
    },
    apply(body) {
      const before = new Set(scope.heroData.getInstance().getTeamIds());
      scope.user.setUserInfo(body);
      for (const id of scope.heroData.getInstance().getTeamIds()) {
        if (!before.has(id)) {
          const hero = scope.heroData.getInstance().getVOWithId(id);
          if (hero) scope.hirePlayer.getInstance().hireHero(hero);
        }
      }
      scope.hud.getInstance().updateAll();
      scope.hire.getInstance().setData();
    },
    lock(locked) {
      if (!locked) {
        releaseInput?.();
        releaseInput = undefined;
        return;
      }
      const button = batchButtons.get(scope.hireMenu.instance);
      const Container = typeof scope.mineKit === "function" ? scope.mineKit().Container : null;
      if (button?.visible && button.parent && button.hitArea && Container) {
        let stage = button.parent;
        while (stage.parent) stage = stage.parent;
        const shield = new Container();
        shield.eventMode = "static";
        shield.zIndex = Number.MAX_SAFE_INTEGER;
        // Use Pixi coordinates so the exception follows the button through resizing and layout.
        shield.hitArea = {
          contains(x, y) {
            if (!button.visible || !button.parent) return true;
            const point = button.toLocal({ x, y }, shield);
            return !button.hitArea.contains(point.x, point.y);
          },
        };
        for (const event of ["pointerdown", "pointerup", "pointertap", "pointermove", "wheel"]) {
          shield.on(event, input => input.stopPropagation());
        }
        stage.addChild(shield);
        releaseInput = () => shield.removeFromParent();
        return;
      }
      // Older clients without the native button can still stop from the dock.
      const shield = document.createElement("div");
      shield.id = "recruit-100-shield";
      shield.style.cssText = "position:fixed;inset:0;z-index:99999;background:transparent;touch-action:none";
      document.body.append(shield);
      releaseInput = () => shield.remove();
    },
    }, dock);
  });
}
