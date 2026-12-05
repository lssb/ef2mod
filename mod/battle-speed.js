const SPEEDS = [1, 2, 4, 8];
const SUPPORTED_BATTLES = new Set([
  "ef2.sprite.battleSpeed",
  "ef2.tower.battleSpeed",
  "ef2.dungeon.battleSpeed",
]);

export function bootBattleSpeed({ battleSpeedHelper, gameSpeedMode, battleCountdown, gsap }) {
  const helper = battleSpeedHelper?.prototype;
  if (!gameSpeedMode || !helper || !["loadSavedSpeed", "attachButton", "detachButton", "apply", "saveSpeed"]
    .every(name => typeof helper[name] === "function")) {
    throw new Error("找不到原生副本倍速组件");
  }
  const { loadSavedSpeed, attachButton } = helper;
  const configured = new WeakSet();

  const countdown = battleCountdown?.prototype;
  if (typeof countdown?.showNumber === "function" && typeof gsap?.getTweensOf === "function") {
    let activeHelper;
    const { apply } = helper;
    const { showNumber } = countdown;
    helper.apply = function (speed) {
      const result = apply.call(this, speed);
      activeHelper = this;
      return result;
    };
    countdown.showNumber = function (...args) {
      const result = showNumber.apply(this, args);
      const speed = gameSpeedMode.subBattleSpeed;
      if (SUPPORTED_BATTLES.has(activeHelper?.lsKey) && SPEEDS.includes(speed) && speed > 1) {
        for (const tween of gsap.getTweensOf([this.countText, this.countText.scale])) {
          tween.timeScale(speed);
        }
      }
      return result;
    };
  }

  helper.loadSavedSpeed = function () {
    if (SUPPORTED_BATTLES.has(this.lsKey)) {
      try {
        const saved = Number(window.localStorage.getItem(this.lsKey));
        if (SPEEDS.includes(saved)) return saved;
      } catch (_) {}
    }
    return loadSavedSpeed.call(this);
  };

  helper.attachButton = function (...args) {
    if (SUPPORTED_BATTLES.has(this.lsKey) && !configured.has(this)) {
      this.detachButton();
      this.cycle = () => {
        const current = SPEEDS.indexOf(gameSpeedMode.subBattleSpeed);
        const next = SPEEDS[(current + 1) % SPEEDS.length];
        this.apply(next);
        this.saveSpeed(next);
      };
      configured.add(this);
    }
    return attachButton.apply(this, args);
  };
}
