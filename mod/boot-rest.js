// 灵魂休息值守：把「4 小时窗口 / 8 小时睡眠」这半边空档补上。
//
// 走的是游戏自己的 service 层，和手点完全同一条路：
//   getState → claim(withGem) → start → （冷却中，可选）skipCooldown
//
// 三条不能让步的：
//   1. 未满 4 小时绝不 claim —— 产出按已休息分钟线性长，加倍那 1000 钻是按次收的，不按时长打折。
//   2. claim 的 withGem 是**加倍**（1000 钻，勋章 ×2），不是"提前领"。
//      常量取自 SoulRestEndConfirmPopup：GEM_COST=1e3、BONUS_MULT=2，按钮文案「훈장 x 2」。
//   3. 冷却跳不跳由面板决定，默认跳、且默认不设预算上限 —— 加倍和跳冷却是两笔并行支出，
//      不是二选一。预算只在你自己填了数字后才开始约束。
//
// 顺带把「复活用钻石加倍」这个游戏自己的设置默认勾上（autoSetting.gem）。
// 那是 LocalDataManager 里的一份本地偏好，autoRebirthChoice 的判定是
// `t.gem && gem>=500 ? "bonus" : "normal"`，所以只要 gem=true，自动复活就会走加倍按钮。
// 这里只补 gem，不擅自打开 on（自动复活总开关）——那属于玩家的意愿，不属于这个面板。
//
// 状态唯一来源是 getState 的回复，不是本地 user 对象：本地字段要等游戏自己刷新，
// 拿它做决策会在一个没刷新的晚上反复空转。读状态和动作成功后都同步原生界面。
export async function bootRest(scope, dock) {
  return Promise.all([
    import("./rest-panel.js?v=202612071837"),
    import("./rest-keeper.js?v=202612071837"),
    import("./rest-log.js?v=202612071837"),
    import("./rest-ui.js?v=202612071837"),
  ]).then(([{ installRestPanel }, { RestKeeper, pickUser, toState }, { createLogger }, { installRestUI }]) => {
      // 日志是这个模块唯一能"走出去"的东西：设备上没有 console（retail WebView），
      // 只能写 localStorage，再用电脑上的 adb 读回来（tools/watch.mjs）。
      // 只写 ASCII，非 ASCII 转 \uXXXX —— 否则中文在 leveldb 里会被交错字节冲成乱码。
      // 名字别叫 store：下面 scope.localData 那份也叫 store，构建后会撞在同一作用域。
      let storage = null;
      try {
        storage = window.localStorage;
      } catch (_) {}
      const logger = createLogger({ store: storage });
      // 载荷自报版本：这是判断"设备到底加载了哪一版"的唯一可靠依据。
      // leveldb 里的版本串会被 snappy 块压缩打断，grep 得到的是旧版，别拿它当证据。
      logger.push("info", "boot", `页面载入 · ${location.pathname || "/"} · build 202612071837`, { boot: 1 });
      const soulRest = () => scope.services.getInstance().soulRest;
      const restUI = installRestUI({
        user: scope.user,
        hud: scope.hud,
        layer: scope.soulRestLayer,
        battleManager: scope.battleManager,
        events: scope.gameEvents,
      }, error => logger.push("warn", "restUI", String(error?.message ?? error)));

      // 日期字段（soulRestStartAt 等）在服务端是 ISO 字符串，必须走 new Date 而不是 Number ——
      // 这条规则写在 rest-keeper.mjs 的 toState 里，单测覆盖得到。这里不要再抄一份。

      const read = async () => {
        const before = restUI.snapshot();
        const reply = await soulRest().getState();
        if (!reply || reply.success !== true) {
          throw new Error((reply && (reply.error || reply.message)) || "getState 失败");
        }
        const user = pickUser(reply);
        if (!user) throw new Error("getState 回复里没有 user");
        const state = toState(user);
        restUI.apply(user, state, { before });
        return state;
      };

      const runAction = async action => {
        const before = restUI.snapshot();
        const reply = await action();
        const user = pickUser(reply);
        if (user) restUI.apply(user, toState(user), { before, action: true });
        return reply;
      };

      // ---- 复活加倍：读写游戏自己的 autoSetting ----------------------------------------
      // 结构来自 parseAutoRebirthSetting：{ on: bool, gem: bool }，存在 KEY_AUTO_REBIRTH 下。
      const store = scope.localData;
      const reviveSettings = async () => {
        if (!store || typeof store.saveData !== "function") return null;
        const raw = await store.getData(store.KEY_AUTO_REBIRTH);
        const value = raw && typeof raw === "object" ? raw : {};
        return { on: value.on === true, gem: value.gem === true };
      };
      const setReviveBonus = async enabled => {
        if (!store || typeof store.saveData !== "function") {
          throw new Error("没拿到 LocalDataManager，无法写复活设置");
        }
        const current = (await reviveSettings()) || { on: false, gem: false };
        // 只动 gem；on 保持不变。写成 autoRebirthChoice 期望的 { on, gem } 两个布尔。
        const next = { on: current.on, gem: enabled === true };
        await store.saveData(store.KEY_AUTO_REBIRTH, next);
        return next;
      };
      // 默认勾上：读一次，如果 gem 还没开就补上。失败只记录，不挡值守。
      reviveSettings()
        .then(current => {
          if (current && !current.gem) return setReviveBonus(true);
          return current;
        })
        .catch(error => console.warn("[rest] 复活加倍设置读取失败", error));

      const keeper = new RestKeeper({
        read,
        // 只有字面 true 才花钻石；false / undefined 一律走普通领取。
        claim: withGem => runAction(() => soulRest().claim(withGem === true)),
        start: () => runAction(() => soulRest().start()),
        skip: () => runAction(() => soulRest().skipCooldown()),
      }, { log: logger });

      const CTL = /*@ctl@*/ {"auto":false,"hours":8,"bonus":true,"allowSkip":true,"gemBudget":null,"stop":false};
      const RUN_KEY = "ef2rest.run";
      const OPTS_KEY = "ef2rest.opts";
      const AUTO_KEY = "ef2rest.auto";
      const load = key => {
        try { return JSON.parse(storage?.getItem(key) ?? "null"); }
        catch (_) { return null; }
      };
      const save = (key, value) => {
        try { storage?.setItem(key, JSON.stringify(value)); } catch (_) {}
      };

      // Snapshot the previous run before mounting the panel or persisting any settings.
      const saved = load(RUN_KEY);
      const savedOptions = load(OPTS_KEY);
      const savedAuto = load(AUTO_KEY);
      const auto = typeof savedAuto === "boolean" ? savedAuto : CTL.auto === true;
      const saveOpts = () => {
        if (panel) save(OPTS_KEY, panel.readState());
      };
      const panel = installRestPanel(keeper, dock, {
        reviveSettings,
        setReviveBonus,
        auto,
        setAuto: enabled => { save(AUTO_KEY, enabled); saveOpts(); },
        saveOptions: saveOpts,
      });
      const initialOptions = auto && savedAuto === null ? CTL : savedOptions ?? CTL;
      panel.applyState(initialOptions);

      const saveRun = () => {
        const s = keeper.status();
        save(RUN_KEY, {
          active: s.active === true,
          until: Number(s.until) || 0,
          bonus: s.bonus === true,
          allowSkip: s.allowSkip === true,
          gemBudget: Number.isFinite(s.gemBudget) ? s.gemBudget : null,
        });
      };
      const rawStart = keeper.start.bind(keeper);
      keeper.start = opts => {
        const ok = rawStart(opts);
        saveRun();
        saveOpts();
        return ok;
      };
      const rawStop = keeper.stop.bind(keeper);
      keeper.stop = reason => {
        const out = rawStop(reason);
        saveRun();
        saveOpts();
        return out;
      };
      const rawOptions = keeper.setOptions.bind(keeper);
      keeper.setOptions = patch => {
        const out = rawOptions(patch);
        saveRun();
        saveOpts();
        return out;
      };

      if (CTL.stop === true) {
        keeper.stop("外部配置要求停止");
        logger.push("info", "ctl", "外部配置要求停止");
        return;
      }
      const run = (state, hours, tag, message) => {
        keeper.start({
          hours,
          allowSkip: state.allowSkip !== false,
          bonus: state.bonus !== false,
          gemBudget: state.gemBudget == null ? Infinity : Number(state.gemBudget),
        });
        logger.push("ok", tag, message, { boot: 1 });
        Promise.resolve()
          .then(() => keeper.run())
          .catch(error => logger.push("err", tag, (error && error.message) || String(error)));
      };
      const left = saved?.active === true ? Number(saved.until) - Date.now() : 0;
      if (left > 20 * 60000) {
        const state = { ...panel.readState(), ...saved };
        panel.applyState(state);
        run(state, left / 3600000, "resume", `页面重载，已接上值守 · 剩 ${(left / 3600000).toFixed(2)}h`);
      } else if (auto) {
        const state = panel.readState();
        run(state, state.hours, "ctl", "游戏载入，自动开始值守");
      }
    },
  );
}
