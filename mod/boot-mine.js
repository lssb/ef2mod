// 矿场：把官方那套 AUTO 接出来，用我们的面板控制（来龙去脉见 mine-auto-panel.mjs 与
// docs/mine-auto-anatomy.md）。
//
// 三个名字都是 bundle 里的**字面量锚点**：官方自己的补丁工具在源码里写死了
// `ef2Mine.ctl && ef2Mine.ctl.xxx()`，所以 `ef2Mine` / `ef2MineKit` 打包后不会被压缩
// （tools/resolve-symbols.py 的 BY_LITERAL 负责取到它们）。
//
// 这里只做两件事：
//   1. 包一层 ctl.shown()，让"进场即开挖"成为我们的策略，而不是靠人去点那颗药丸；
//   2. 用 ef2MineKit() 拿到 board，验证我们自己的逻辑能不能驱动同一个棋盘（试一锤）。
export async function bootMine(scope, dock) {
  return import("./mine-auto-panel.js?v=202612042241").then(({ installMineAutoPanel }) => {
    const loadModule = scope.mineLoader;
    const kitOf = scope.mineKit;

    let ctl = null;      // 官方控制器（createMine 的返回值）
    let dig = null;      // 官方矿场弹窗，shown() 时拿到
    let armed = false;   // 我们的策略：下次开矿场就自动开挖
    let hooked = false;
    let error = "";

    const kit = () => {
      if (typeof kitOf !== "function") throw new Error("bundle 里没有 ef2MineKit 锚点");
      return kitOf();
    };

    const hook = () => {
      if (hooked || !ctl) return;
      hooked = true;
      // 只包这两个：shown 是"弹窗建好且 startGame 走完"，closed 是"人把弹窗关了"。
      // 其余钩子（rewardShown / rewardLayout / activePets）留原样 —— 我们要的是开关，
      // 不是替它做奖励页的布局。
      const shown = ctl.shown;
      ctl.shown = function (popup) {
        dig = popup;
        const out = shown.call(ctl, popup);
        if (armed) {
          try {
            ctl.setOn(true);
          } catch (e) {
            error = (e && e.message) || String(e);
          }
        }
        return out;
      };
      const closed = ctl.closed;
      ctl.closed = function () {
        dig = null;
        return closed.call(ctl);
      };
    };

    const load = async () => {
      if (ctl) return "已连接";
      if (typeof loadModule !== "function") throw new Error("这份 bundle 没有 ef2Mine 锚点");
      // ef2Mine() 返回的是那条 import 的 promise，解析成 ctl（失败时是 null）。
      // 游戏自己在 MinePopup.show() 里也调它，所以先由我们拉起来只是把懒加载提前了。
      const next = await loadModule();
      if (!next) throw new Error("矿场模块没拉到（assets/mine 不可达）");
      ctl = next;
      hook();
      error = "";
      return "已连接 · 与游戏里那颗 AUTO 同一个开关";
    };

    const boardState = () => {
      if (!dig || !dig.parent) return "closed";
      try {
        const board = kit().main();
        if (!board) return "live";
        if (!board.gameStarted || board.gameEnded) return "live";
        return board.pending ? "busy" : "ready";
      } catch (_) {
        return "live";
      }
    };

    const hammerCount = () => {
      try {
        const data = kit().data();
        const count = Number(data && data.status && data.status.hammerCount);
        return Number.isFinite(count) ? count : null;
      } catch (_) {
        return null;
      }
    };

    const status = () => {
      let auto = false;
      try {
        auto = Boolean(ctl && ctl.on);
      } catch (_) {
        auto = false;
      }
      return { module: ctl ? "ready" : "none", auto, armed, board: boardState(), hammers: hammerCount(), error };
    };

    const arm = value => {
      armed = Boolean(value);
      // 已经开着的时候立刻生效，没开就等到 shown() —— 弹窗不在时 setOn(true) 会起一个
      // 立刻被 tick 自己关掉的循环，白白刷一次状态。
      if (armed && ctl && dig && dig.parent) {
        try {
          ctl.setOn(true);
        } catch (e) {
          error = (e && e.message) || String(e);
        }
      }
    };

    const setAuto = value => {
      if (!ctl) throw new Error("先连接模块");
      if (!dig || !dig.parent) throw new Error("矿场没开");
      ctl.setOn(Boolean(value));
      return value ? "AUTO 已开（官方求解器在挖）" : "AUTO 已关";
    };

    // 游戏自己的入口是 Navigation.goMine() → MinePopup.show()（中间有 maxWave 门禁，早就过了）。
    // show() 不是"显示开关"：它会拉 /mine/status、建界面、startGame —— 和点那个图标一样。
    const open = async () => {
      const Popup = scope.mine;
      if (!Popup || typeof Popup.getInstance !== "function") throw new Error("没有 MinePopup 锚点");
      const popup = Popup.getInstance();
      if (!popup) throw new Error("拿不到 MinePopup 实例");
      await popup.show();
      return "已打开，等这一局的棋盘";
    };

    // 自研逻辑的最小验证：不看血量表、不算收益，只挑第一个还站着的格子打一锤。
    // 意义在于证明"我们的代码能驱动同一个棋盘"—— 用的是游戏自己的 onPointerDown，
    // 锤子数、4X、忙碌、越界、格子已空这些检查一个都不用我们复制。
    const oneHit = async () => {
      if (!ctl) await load();
      const board = kit().main();
      const data = kit().data();
      const instance = data && data.instance;
      if (!board || !instance) throw new Error("拿不到棋盘");
      if (!board.gameStarted || board.gameEnded) throw new Error("矿场没在挖（先打开矿场）");
      if (board.pending) throw new Error("棋盘忙，等这一锤同步完");
      const width = Number(instance.xNum);
      const height = Number(instance.yNum);
      if (!(width > 0 && height > 0)) throw new Error("棋盘尺寸异常");
      const blocks = instance.blocks || [];
      let cell = -1;
      for (let y = 0; y < height && cell < 0; y += 1) {
        for (let x = 0; x < width && cell < 0; x += 1) {
          if (Number(blocks[y] && blocks[y][x]) > 0) cell = y * width + x;
        }
      }
      if (cell < 0) throw new Error("没有站着的格子");
      const col = cell % width;
      const row = Math.floor(cell / width);
      const point = { x: (col + 0.5) * board.xSpace, y: (row + 0.5) * board.ySpace };
      const before = instance;
      await board.onPointerDown({ getLocalPosition: () => point });
      const changed = kit().data().instance !== before;
      return `(${col},${row}) ${changed ? "生效" : "无变化"}`;
    };

    // 留在 window 上：以后 adb 里没法 eval，但控制台/面板都够用，也方便再写脚本时先探一下。
    window.__ef2mine = { load, status, arm, setAuto, open, oneHit };

    installMineAutoPanel({ status, load, arm, setAuto, open, oneHit }, dock);
  });
}
