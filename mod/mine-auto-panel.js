// 矿场页：官方 AUTO 的遥控器。
//
// 这不是把挖矿重写一遍，而是**接管官方那套的开关**。1.18.95.3 起，客户端把矿场功能做成了
// "bundle 预埋钩子 + assets/mine/*.js 随 OTA 下发"（见 docs/mine-auto-anatomy.md）：
//
//   ef2Mine() → import("./mine/index.js") → createMine(kit) → ef2Mine.ctl
//   ctl = { get on, setOn, shown(dig), closed(), rewardShown(popup), rewardLayout(popup) }
//
// `setOn(true)` 就是那颗药丸按钮按下时做的事。所以"我们实现"最省的一条路是：
// 不点按钮，直接调它的开关；再包一层 `shown()`，让矿场一开就自己开挖。
//
// 第二条路（自研逻辑）也留了口子：`ef2MineKit()` 把游戏的 MineMain / MineDataManager
// 打包出来，拿到 board 后调 `board.onPointerDown({ getLocalPosition })` 就等于手指点下去，
// 锤子数、4X、忙碌、越界这些检查全由游戏自己做。「试一锤」就是这条路的最小验证。
//
// 面板只是 DOM，所有游戏接触都在 bootstrap 里（那边才有 @@符号）。
export function installMineAutoPanel(adapter, dock) {
  if (document.getElementById("mine-auto-panel")) return;

  const content = document.createElement("div");
  content.id = "mine-auto-panel";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word"></div>
    <div style="display:flex;gap:6px">
      <button name="open" style="flex:2">打开矿场</button>
      <button name="arm" style="flex:3">进场自动开挖</button>
      <button name="hit" style="flex:2">试一锤</button>
    </div>
    <div style="display:flex;gap:6px;margin-top:4px">
      <button name="load" style="flex:2">连接模块</button>
      <button name="on" style="flex:1">开</button>
      <button name="off" style="flex:1">关</button>
    </div>
    <div name="status" style="margin-top:5px;color:#e8d9b5;white-space:pre-line">就绪</div>
    <div name="log" style="margin-top:2px;color:#b8a98a;white-space:pre;font-size:11px;max-height:46px;overflow:hidden"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);

  // 三行就够：这两行说"现在是什么状态"，第三行说"上一步做了什么"。面板每秒重排，行数一变
  // 按钮就会在手指底下移动（12.5.4 那次 45px 漂移就是这么来的），所以行数固定、留空行。
  const render = () => {
    let s;
    try {
      s = adapter.status();
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
      return;
    }
    const moduleText = s.module === "ready" ? "已连接" : "未连接";
    const autoText = s.auto ? "开" : "关";
    const boardText =
      s.board === "ready" ? "可挖" : s.board === "busy" ? "处理中" : s.board === "live" ? "已开未就绪" : "未打开";
    el("values").textContent = [
      `官方模块 ${moduleText} · AUTO ${autoText}${s.armed ? " · 待命" : ""}`,
      `棋盘 ${boardText}${s.hammers === null ? "" : ` · 锤子 ${s.hammers}`}`,
      s.error ? `⚠ ${String(s.error).slice(0, 40)}` : "",
    ].join("\n");
    el("arm").textContent = s.armed ? "取消自动开挖" : "进场自动开挖";
    el("arm").style.color = s.armed ? "#ffc46b" : "";
  };

  const lines = [];
  const note = text => {
    lines.push(text);
    if (lines.length > 3) lines.shift();
    el("log").textContent = lines.join("\n");
  };

  el("load").onclick = async () => {
    el("status").textContent = "连接中…";
    try {
      const text = await adapter.load();
      el("status").textContent = text;
      note("连接 " + text);
    } catch (error) {
      el("status").textContent = "连接失败：" + ((error && error.message) || error);
      note("连接失败");
    }
    render();
  };

  el("open").onclick = async () => {
    el("status").textContent = "打开矿场…";
    try {
      el("status").textContent = await adapter.open();
      note("打开矿场");
    } catch (error) {
      el("status").textContent = "打不开：" + ((error && error.message) || error);
      note("打开失败");
    }
    render();
  };

  for (const value of [true, false]) {
    el(value ? "on" : "off").onclick = () => {
      try {
        el("status").textContent = adapter.setAuto(value);
        note(value ? "AUTO 开" : "AUTO 关");
      } catch (error) {
        el("status").textContent = "切换失败：" + ((error && error.message) || error);
      }
      render();
    };
  }

  el("arm").onclick = async () => {
    try {
      const next = !adapter.status().armed;
      adapter.arm(next);
      el("status").textContent = next
        ? "已待命：下次打开矿场自动开挖（和点面板那颗 AUTO 是同一个开关）"
        : "已取消：矿场里那颗 AUTO 恢复手动";
      note(next ? "arm ✓ 进场自动开" : "arm ✗ 取消");
    } catch (error) {
      el("status").textContent = "设置失败：" + ((error && error.message) || error);
    }
    render();
  };

  el("hit").onclick = async () => {
    el("status").textContent = "打一锤…";
    try {
      const text = await adapter.oneHit();
      el("status").textContent = text;
      note("试一锤 " + text);
    } catch (error) {
      el("status").textContent = "试锤失败：" + ((error && error.message) || error);
      note("试锤失败");
    }
    render();
  };

  dock.register({
    id: "mine",
    label: "矿场",
    element: content,
    // 常驻可用：这个页要先"待命"，人再去开矿场，所以不能只在矿场弹窗里出现。
    isAvailable: () => true,
    isBusy: () => {
      try {
        const s = adapter.status();
        return s.armed && s.auto;
      } catch (_) {
        return false;
      }
    },
    refresh: render,
  });

  render();
  setInterval(() => {
    if (dock.isOpen()) render();
  }, 800);
}
