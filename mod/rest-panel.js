// 「休息」标签页。
//
// 能改的东西只有四个：值守多久、要不要跳冷却、要不要花钻石加倍、最多花多少。
// 后三个**值守中也能改**，改完立刻生效（keeper.setOptions 会打断当前等待重新决策）——
// 需求是"不是全程都要花钻"，所以必须能在睡觉途中拨一下，而不是只能在开始前定死。
// 这个页面不该有"立刻领取"这类按钮，因为提前领就是亏（产出按已休息时间线性缩水）。
import { estimateCost, fmtLeft } from "./rest-keeper.js?v=202612042241";

const compact = value => {
  const n = Number(value) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(Math.round(n));
};

export function installRestPanel(keeper, dock, options = {}) {
  if (document.getElementById("rest-panel")) return;
  const content = document.createElement("div");
  content.id = "rest-panel";
  content.innerHTML = `
    <div name="values" style="margin:0 0 7px;color:#e8d9b5;white-space:pre-wrap;word-break:break-word;min-height:54px"></div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 6px;align-items:center">
      <label style="white-space:nowrap">值守(小时)</label><input name="hours" type="number" min="0.5" step="0.5" value="8" style="width:100%;min-width:0">
      <label style="white-space:nowrap">钻石上限</label><input name="budget" type="number" min="0" step="500" placeholder="不限" style="width:100%;min-width:0">
    </div>
    <div name="est" style="margin:-1px 0 0 0;color:#b8a98a;font-size:11px;white-space:pre-line;min-height:26px"></div>
    <div name="spend" style="margin:4px 0 0;color:#9fd6a6;font-size:11px;white-space:pre-line">钻石支出：加倍 + 跳冷却（值守中可随时改，立即生效）</div>
    <label style="display:flex;align-items:center;gap:5px;margin-top:5px;color:#e8d9b5">
      <input name="bonus" type="checkbox" checked style="width:auto"><span>领取时钻石加倍（1000 钻，勋章 ×2）</span>
    </label>
    <label style="display:flex;align-items:center;gap:5px;margin-top:3px;color:#e8d9b5">
      <input name="skip" type="checkbox" checked style="width:auto"><span>领完冷却时花钱跳过</span>
    </label>
    <label style="display:flex;align-items:center;gap:5px;margin-top:3px;color:#e8d9b5">
      <input name="revive" type="checkbox" checked style="width:auto"><span>复活也用钻石加倍（500 钻）</span>
    </label>
    <div name="reviveState" style="margin:-1px 0 0 20px;color:#b8a98a;font-size:11px;min-height:14px"></div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button name="run" style="flex:3">开始值守</button><button name="stop" style="flex:2" disabled>停止</button>
      <button name="probe" style="flex:1.4" title="只读：读一次 getState，把原始字段打出来，不做任何动作">探测</button>
    </div>
    <div name="probeOut" style="margin-top:4px;color:#9fb6d6;white-space:pre-wrap;font-size:11px;word-break:break-word"></div>
    <div name="status" style="margin-top:5px;color:#e8d9b5;white-space:pre-line">就绪</div>
    <div name="warn" style="margin-top:2px;color:#e8c07a;white-space:pre-wrap;font-size:11px"></div>
    <div style="display:flex;gap:6px;align-items:center;margin-top:6px">
      <span style="color:#8d7f66;font-size:11px;flex:1">日志（重载后仍在）</span>
      <button name="run2" style="flex:none;padding:1px 7px;font-size:11px">▶ 开始</button>
      <button name="stop2" style="flex:none;padding:1px 7px;font-size:11px">■ 停</button>
      <button name="copy" style="flex:none;padding:1px 7px;font-size:11px">复制</button>
      <button name="wipe" style="flex:none;padding:1px 7px;font-size:11px">清空</button>
    </div>
    <div name="log" style="margin-top:2px;color:#b0a48c;white-space:pre;font-size:10.5px;line-height:1.35;max-height:88px;overflow-y:auto;overflow-x:hidden;background:#1d1a14;border:1px solid #3a3227;border-radius:3px;padding:3px 4px"></div>
    <div name="logTip" style="color:#8d7f66;font-size:10.5px;white-space:pre-line"></div>`;
  const el = name => content.querySelector(`[name="${name}"]`);

  // 按钮只绑 click。
  //
  // 这里曾经有一大段错误结论：说是"这个 WebView 不合成 click，所以只能绑 pointerdown"。
  // 2026-12-04 上午实测推翻了它 —— 同一面板里头部标签、关闭、以及"停止"都能正常响应 adb 的 tap，
  // 那说明 click 是合成的，事件链路是通的。
  //
  // 真正的两个原因是：
  //   1) 值守在跑时「开始值守」被 disabled（`el("run").disabled = s.active`）。Chrome 对禁用按钮
  //      仍然应用 :hover，所以按下去会亮一下、然后什么都不发生 —— 看起来像"按钮坏了"。
  //   2) 面板每秒重排（状态行/预计/日志长度都在变），任何提前几秒取到的坐标都会漂 20~50px。
  //      我这半天点不中，全是点在按钮上下方的空白里。
  // 处置：文案随状态改（已在值守/开始值守）＋ 给会变长的文字块固定高度，让这一行不再移动。
  const onTap = (node, handler) => {
    if (!node) return;
    node.addEventListener("click", handler);
  };

  // 复活加倍是游戏自己的一份设置（autoSetting.gem），不跟随每次值守，所以单独同步。
  const syncRevive = async () => {
    if (typeof options.reviveSettings !== "function") {
      el("revive").disabled = true;
      el("reviveState").textContent = "（拿不到游戏设置）";
      return;
    }
    try {
      const current = await options.reviveSettings();
      if (!current) {
        el("revive").disabled = true;
        el("reviveState").textContent = "（拿不到游戏设置）";
        return;
      }
      el("revive").checked = current.gem;
      el("reviveState").textContent = current.on
        ? "自动复活已开 · 加倍生效"
        : "自动复活未开，加倍暂时不触发";
    } catch (error) {
      el("reviveState").textContent = "读取失败：" + ((error && error.message) || error);
    }
  };

  // 日志只有一个来源：keeper 里的 logger（rest-log.mjs）。面板不再自己攒一份，
  // 否则"面板看到的"和"设备上存的"会不一样 —— 而设备上那份才是我事后能读到的。
  const fallback = [];
  const pushLine = text => {
    if (keeper && keeper.note) keeper.note("info", "ui", text);
    else {
      fallback.push(`--:--:-- · ui ${text}`);
      while (fallback.length > 12) fallback.shift();
    }
    renderLog();
  };

  const fmtEntry = entry => {
    const d = new Date(Number(entry.t) || 0);
    const pad = n => String(n).padStart(2, "0");
    const hh = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const mark = entry.lv === "err" ? "✖" : entry.lv === "warn" ? "⚠" : entry.lv === "ok" ? "✔" : "·";
    return `${hh} ${mark} ${entry.tag} ${entry.m}`;
  };

  const allEntries = () => {
    const logger = keeper && keeper.log;
    if (logger && typeof logger.entries === "function") return logger.entries();
    return [];
  };

  const renderLog = () => {
    if (!el("log")) return;
    const entries = allEntries();
    const rows = (entries.length ? entries : fallback).slice(-12).map(e =>
      typeof e === "string" ? e : fmtEntry(e)
    );
    const node = el("log");
    node.textContent = rows.length ? rows.join("\n") : "（还没有日志）";
    // 钉在底部：值守一晚上，最需要的永远是最后一条。
    node.scrollTop = node.scrollHeight;
    const total = entries.length;
    el("logTip").textContent = total
      ? `${total} 条已落盘（localStorage ${(keeper.log && keeper.log.key) || "ef2rest.log"}）· 我在电脑上用 adb 读这份`
      : "";
  };

  const renderEstimate = () => {
    try {
      // skipCost 是 200 × (count + 1)，反推当前已跳次数，估算才不会低。
      const st = keeper.state;
      const skipCount = st && st.skipCost ? Math.max(0, Math.round(st.skipCost / 200) - 1) : 0;
      const s = keeper.status();
      // 值守中报"剩余时段"的量，报整夜会一直显示一个已经花掉的价格。
      const hours = s.active && s.until
        ? Math.max(0, s.until - Date.now()) / 3600000
        : Math.max(0.5, Number(el("hours").value) || 8);
      const est = estimateCost({
        hours,
        bonus: el("bonus").checked,
        allowSkip: el("skip").checked,
        skipCount,
      });
      const parts = [];
      if (est.claims) parts.push(`领 ${est.claims} 次${el("bonus").checked ? " ×加倍" : ""}`);
      if (est.skips) parts.push(`跳 ${est.skips} 次冷却`);
      const prefix = s.active ? "剩余时段" : "预计";
      const head = parts.length
        ? `${prefix}约 ${est.gems.toLocaleString()} 钻（${parts.join(" + ")}）`
        : `${prefix}不花钻石`;
      // 多打一个 0 太容易了，而代价是几天的钻石。超过 12 小时就把天数摆出来。
      const longHall = !s.active && hours > 12;
      el("est").textContent = longHall
        ? `${head}\n⚠ ${hours} 小时 ≈ ${(hours / 24).toFixed(1)} 天，确认不是多打了一个 0`
        : head;
    } catch (_) {}
  };

  const render = () => {
    try {
      const s = keeper.status();
      const st = keeper.state;
      const record = Number(st && st.record) || 0;
      const full = record * 240 * 0.8; // 4h × 记录 × 基础 80% 效率
      const left = s.until ? Math.max(0, s.until - Date.now()) : 0;
      el("values").textContent = [
        s.active ? `值守中 · 剩 ${fmtLeft(left)}` : s.message || "空闲",
        `已领 ${s.claims} 次${s.doubled ? `（加倍 ${s.doubled} 次）` : ""} · 回收 ${s.keptHours.toFixed(2)}h / 已过 ${s.elapsedHours.toFixed(2)}h` +
          (s.lastEarned ? ` · 上次到账 ${compact(s.lastEarned)}` : ""),
        record ? `记录 ${compact(record)}/分 · 单次满额约 ${compact(full)}` : "记录 未读到",
      ].join("\n");
      el("spend").textContent = s.active
        ? `钻石支出：${s.spending}（值守中可随时改，下一次决策就生效）`
        : `钻石支出：${keeper.describeSpending()}`;
      // 到账校验的结论单独一行、换个颜色 —— 它比"花了多少钻"更值得看。
      el("warn").textContent = s.warning ? "⚠ " + s.warning : "";
      el("status").textContent =
        `${s.message}` +
        (s.gemsSpent ? ` · 共花 ${s.gemsSpent} 钻` : "") +
        (s.failures ? ` · 连续失败 ${s.failures}` : "") +
        (s.error ? `\n${s.error}` : "");
      el("run").disabled = s.active;
      // 文案跟着状态走。原因很具体：禁用按钮在 Chrome 里**仍然会**响应 :hover（按下会亮一下），
      // 但 click 被完全吞掉 —— 于是"点了有反馈、但什么都没发生"。这不是按钮坏了，是它在值守中
      // 本来就不该按。把字改掉，让"不能按"这件事在按下之前就说清楚，别再让人以为点得动。
      el("run").textContent = s.active ? "已在值守" : "开始值守";
      el("stop").disabled = !s.active;
      // 逃生按钮跟着同一份状态走，免得出现"主按钮灰着、小按钮还能再按一次"
      el("run2").disabled = s.active;
      el("stop2").disabled = !s.active;
      // 探测是只读的，值守中也允许点（getState 本身有请求去重）。
      // 只有"值守时长"在跑起来之后锁住（它决定 until，中途改会让计时语义变模糊）。
      // 加倍 / 跳冷却 / 预算三件事必须能在值守中切换 —— 那正是"不是全程都要花钻"的入口。
      el("hours").disabled = s.active;
      renderLog();
    } catch (error) {
      el("values").textContent = "读取失败: " + ((error && error.message) || error);
    }
  };

  keeper.report = () => render();
  keeper.onEvent = event => {
    if (event.type === "ok") pushLine(`✓ ${event.label}${event.message ? " " + event.message : ""}`);
    else if (event.type === "refused") pushLine(`✕ ${event.label} 被拒 ${event.message || ""}`);
    else if (event.type === "error") pushLine(`✕ ${event.label} ${event.message || ""}`);
    else if (event.type === "start") pushLine(`▸ ${event.label}`);
    else if (event.type === "stop") pushLine(`■ ${event.label}`);
  };

  // 抽成具名函数，是因为面板上留了两个入口：正常那行的「开始值守」，以及日志行那排小按钮里的
  // 「▶ 开始」。后者不是美化，是逃生门 —— 实测「开始值守/停止/探测」那一整条横带的命中区会被
  // 什么东西压住（同一面板里复制/清空/复选框都正常，上下左右偏移 20px 也打不中），
  // 而这套东西的用途是"人睡了、机器自己跑"，不能把启动能力绑在一个可能失效的按钮上。
  const doStart = event => {
    event.stopPropagation();
    // 整条启动路径必须自带兜底。这段代码跑在设备上没有 console 的 WebView 里，
    // 抛出的异常只会静静消失，用户看到的就是"点了没反应"。所以任何失败都要落到状态行上。
    try {
      if (keeper.active) return;
      // 这里原来是 `lines.length = 0` —— `lines` 早已重命名成 `fallback`，这一行漏改，
      // 而且它在这个文件里再没有第二处定义。后果不是"清空日志失败"，是整个 handler
      // 在第一步就抛 ReferenceError：keeper.start() 从未执行，于是开始按钮
      // "有 hover、无动作"。2026-12-04 用户报"能点停止、点不动开始"，根因就是这一行。
      fallback.length = 0;
      el("log").textContent = "（还没有日志）";
      // 留空 = 不限。三件事都要：加倍、跳冷却、不因一笔开支挤掉另一笔。
      const rawBudget = String(el("budget").value || "").trim();
      const started = keeper.start({
        hours: Math.max(0.5, Number(el("hours").value) || 8),
        allowSkip: el("skip").checked,
        bonus: el("bonus").checked,
        gemBudget: rawBudget === "" ? Infinity : Math.max(0, Number(rawBudget) || 0),
      });
      if (!started) {
        el("status").textContent = "没启动：keeper 认为已经在跑";
        return;
      }
      render();
      // run() 是整轮值守的循环（最长 8 小时），这里**不能 await** —— 一 await，这个 handler
      // 就悬到值守结束；而且它中途抛的任何异常都会被误报成"开始失败"。
      // 写成自兜底的游离调用，失败直接落到状态行和日志里。
      Promise.resolve(keeper.run()).catch(error => {
        const msg = (error && error.message) || String(error);
        el("status").textContent = "值守循环异常：" + msg;
        pushLine("✕ 值守循环异常 " + msg);
        render();
      });
      render();
    } catch (error) {
      const msg = (error && error.message) || String(error);
      el("status").textContent = "开始失败：" + msg;
      pushLine("✕ 开始失败 " + msg);
    }
  };
  el("run").onclick = doStart;
  const doStop = event => {
    event.stopPropagation();
    keeper.stop("手动停止");
  };
  el("stop").onclick = doStop;
  // 只读探测：把服务端原始字段的类型/值打出来。
  // 存在的意义是"别靠推理" —— 首夜之前点一下，字段名或类型不对会当场露出来。
  const shortValue = value => {
    if (value === null || value === undefined) return "—";
    const text = String(value);
    return text.length > 26 ? text.slice(0, 23) + "…" : text;
  };
  // 复制整份日志：设备被锁住的夜里，这是把现场带出来最省事的办法。
  // WebView 有可能禁掉 navigator.clipboard（不是安全上下文或权限被拒），所以留一条
  // execCommand 的退路；两条都不通就明说"去截图"，不假装成功。
  el("copy").onclick = async event => {
    event.stopPropagation();
    const entries = allEntries();
    const text = entries.length ? entries.map(fmtEntry).join("\n") : "（没有日志）";
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (_) {}
    if (!ok) {
      try {
        const box = document.createElement("textarea");
        box.value = text;
        box.style.cssText = "position:fixed;left:-9999px;top:0";
        document.body.append(box);
        box.select();
        ok = document.execCommand("copy");
        box.remove();
      } catch (_) {}
    }
    pushLine(ok ? `已复制 ${entries.length} 条日志` : "复制失败（WebView 拦了剪贴板），用截图代替");
  };

  el("wipe").onclick = event => {
    event.stopPropagation();
    const logger = keeper && keeper.log;
    if (logger && typeof logger.clear === "function") logger.clear();
    fallback.length = 0;
    pushLine("日志已清空");
  };

  el("probe").onclick = async event => {
    event.stopPropagation();
    if (typeof options.probe !== "function") {
      el("probeOut").textContent = "探测不可用：bootstrap 没提供 probe";
      return;
    }
    el("probe").disabled = true;
    el("probeOut").textContent = "读取中…";
    try {
      const result = await options.probe();
      if (!result || result.ok !== true) {
        el("probeOut").textContent =
          `探测失败：${(result && result.error) || "未知"}` +
          (result && result.topKeys && result.topKeys.length
            ? `\n顶层字段：${result.topKeys.join(", ")}`
            : "");
        return;
      }
      const rows = Object.entries(result.raw).map(
        ([key, info]) => `${key.padEnd(20)} ${String(info.type).padEnd(7)} ${shortValue(info.value)}`
      );
      const st = result.parsed;
      const left = st.resting ? Math.max(0, (st.endAt || st.startAt + 144e5) - Date.now()) : 0;
      const verdict = st.resting
        ? `休息中 · 剩 ${fmtLeft(left)}`
        : st.nextStartAt > Date.now()
          ? `冷却中 · 剩 ${fmtLeft(st.nextStartAt - Date.now())}`
          : "可以开新一段";
      rows.push(
        `→ ${verdict} · 记录 ${st.record ? compact(st.record) + "/分" : "未读到"} · 跳过 ${st.skipCost} 钻 · 钻石 ${compact(st.gems)}`
      );
      // 把探测到的实时状态喂给 keeper：否则首屏永远显示"记录 未读到"，
      // 花费估算也会从 skipCount=0 起算 —— 跳过单价已经涨到 1000 的时候报 62,000，实际要 78,000。
      keeper.observe(st);
      renderEstimate();
      el("probeOut").textContent = rows.join("\n");
    } catch (error) {
      el("probeOut").textContent = "探测异常：" + ((error && error.message) || error);
    } finally {
      el("probe").disabled = false;
    }
  };

  // 运行中拨开关：不走 start()，直接改 keeper 的当前参数，并立刻重新决策。
  const applySpending = (notify = true) => {
    const rawBudget = String(el("budget").value || "").trim();
    keeper.setOptions({
      bonus: el("bonus").checked,
      allowSkip: el("skip").checked,
      gemBudget: rawBudget === "" ? Infinity : Math.max(0, Number(rawBudget) || 0),
    });
    renderEstimate();
    if (notify && keeper.active) pushLine(`钻石支出 → ${keeper.describeSpending()}`);
  };
  for (const name of ["bonus", "skip", "budget"]) {
    el(name).addEventListener("change", () => applySpending(true));
  }

  el("revive").onchange = async event => {
    event.stopPropagation();
    const want = el("revive").checked;
    el("revive").disabled = true;
    try {
      if (typeof options.setReviveBonus === "function") await options.setReviveBonus(want);
      pushLine(want ? "复活加倍 已开" : "复活加倍 已关");
    } catch (error) {
      el("revive").checked = !want;
      pushLine("复活设置失败：" + ((error && error.message) || error));
    } finally {
      syncRevive();
    }
  };

  // 开关的持久化出入口。值守"在哪一轮"由 boot-rest 的 RUN_KEY 管，这里只管那几个开关本身。
  //
  // 为什么必须分开存：RUN_KEY 只在"有一轮值守在跑"时才有意义，于是它的恢复条件带着
  // left > 20min 的闸门 —— 一旦那一轮结束、或者玩家只是把面板调好还没点开始，重载之后
  // 开关就全被打回 HTML 里的默认值。重载是常态（应用更新、WebView 被系统回收），
  // 结果是"睡前调好的只加倍/预算 2000，醒来发现跑的是另一套"。
  //
  // 回填不触发 change 事件（程序赋值不冒泡），所以这里显式同步给 keeper ——
  // 否则会出现"面板勾着加倍、keeper 却按不加倍跑"的分裂，比不持久化更糟。
  const readState = () => {
    const rawBudget = String(el("budget").value || "").trim();
    return {
      hours: Math.max(0.5, Number(el("hours").value) || 8),
      bonus: el("bonus").checked === true,
      allowSkip: el("skip").checked === true,
      // null 表示不限 —— Infinity 过不了 JSON，落盘会变成 null，两边统一用 null
      gemBudget: rawBudget === "" ? null : Math.max(0, Number(rawBudget) || 0),
    };
  };
  const applyState = state => {
    if (!state || typeof state !== "object") return;
    if (Number(state.hours) > 0) el("hours").value = String(state.hours);
    el("bonus").checked = state.bonus !== false;
    el("skip").checked = state.allowSkip !== false;
    el("budget").value = state.gemBudget == null ? "" : String(state.gemBudget);
    applySpending(false);
  };

  dock.register({
    id: "rest",
    label: "休息",
    element: content,
    // 不依赖任何界面是否打开：getState 在任何屏幕上都能读。
    isAvailable: () => true,
    // 值守中必须报告 busy —— 应用更新会 reload 页面，那一夜就断了。
    // 只在一个动作真正在途时才拦住热更新，而不是"整轮值守期间"。
    //
    // 原来的写法是 `() => keeper.active`，后果 2026-12-04 早上暴露得很彻底：游戏 OTA 到 1.18.95.3，
    // 载荷的 game 门牌还是 1.18.95.2，加载器按规则拒绝采纳新载荷；而它每次想检查更新时，守卫都在
    // "值守中" → 检查被无限推迟 → 状态页一直显示"已是最新"，我发了一整天版本一版都没进去。
    //
    // 语义上也不对：值守 8 小时里有 99.9% 的时间在等待，重载页面并不会打断任何一次服务调用，
    // 载入后从 getState 重新读一次就能接上（RUN_KEY 也还在）。真正不能被重载切开的只有
    // claim/start/skip 那一瞬间，那时 inFlight 才有值。
    isBusy: () => Boolean(keeper.inFlight),
    refresh: () => render(),
  });

  for (const name of ["hours", "bonus", "skip"]) {
    el(name).addEventListener("input", renderEstimate);
    el(name).addEventListener("change", renderEstimate);
  }
  renderEstimate();
  syncRevive();
  setInterval(() => {
    if (dock.isOpen()) render();
  }, 1000);

  // 统一把 <button> 的 onclick 转成 addEventListener("click")（原因见上面 onTap 的注释）。
  // 放在最后做，是因为前面各处的赋值顺序不该为了这个改动被重排。
  for (const btn of content.querySelectorAll("button")) {
    const handler = btn.onclick;
    if (typeof handler !== "function") continue;
    btn.onclick = null;
    onTap(btn, handler);
  }
  // 日志行那两个小按钮不在上面的转换里（它们没有 onclick 可转），单独绑。
  onTap(el("run2"), doStart);
  onTap(el("stop2"), doStop);

  // 诊断：这一排按钮为什么点不动。
  // 之前的排查全是"把坐标挪 20px 再试一次"，那是在拿坐标猜层级。elementFromPoint 走真实绘制顺序，
  // 一次就能把两种完全不同的原因分开：
  //   hit = 按钮自己  → DOM 层级没问题，问题在事件合成/触摸派发
  //   hit = 别的元素  → 确实有东西盖在上面，而且它是谁、哪个 position/z-index 都在名字里
  // 顺带把祖先链上第一个 pointer-events 不是 auto 的节点找出来 —— 那是最容易被人忽略的一种"点不动"。
  const diagnose = () => {
    const out = [];
    const tag = node => {
      if (!node) return "null";
      const name = node.getAttribute && node.getAttribute("name");
      const cls = node.className && node.className.toString().slice(0, 18).replace(/\s+/g, ".");
      return `${node.tagName.toLowerCase()}${name ? ":" + name : ""}${cls ? "." + cls : ""}`;
    };
    for (const key of ["run", "stop", "probe", "run2", "stop2", "copy", "wipe"]) {
      const node = el(key);
      if (!node) {
        out.push(`diag ${key} MISSING`);
        continue;
      }
      const box = node.getBoundingClientRect();
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const stack = document.elementsFromPoint(cx, cy).slice(0, 3);
      const hit = stack[0] || null;
      let pe = "auto";
      for (let n = node; n && n !== document.documentElement; n = n.parentElement) {
        const value = window.getComputedStyle(n).pointerEvents;
        if (value && value !== "auto") {
          pe = `${tag(n)}=${value}`;
          break;
        }
      }
      out.push(
        `diag ${key} rect=${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.width)}x${Math.round(box.height)}` +
          ` hit=${tag(hit)} self=${hit === node ? 1 : 0} stack=${stack.map(tag).join(">")}` +
          ` pe=${pe} disabled=${node.disabled ? 1 : 0} vp=${window.innerWidth}x${window.innerHeight}`,
      );
    }
    return out;
  };

  // 给 boot-rest 用：载入时把上次的开关摆回去，开始/改开关时顺手落盘。
  return { readState, applyState, diagnose };
}
