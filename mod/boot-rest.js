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
// 拿它做决策会在一个没刷新的晚上反复空转。setUserData 只在动作成功后同步一下，
// 让游戏自己的界面跟着走。
export async function bootRest(scope, dock) {
  return Promise.all([
    import("./rest-panel.js?v=202612042217"),
    import("./rest-keeper.js?v=202612042217"),
    import("./rest-log.js?v=202612042217"),
  ]).then(([{ installRestPanel }, { RestKeeper, pickUser, toState }, { createLogger }]) => {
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
      logger.push("info", "boot", `页面载入 · ${location.pathname || "/"} · build 202612042217`, { boot: 1 });
      const soulRest = () => scope.services.getInstance().soulRest;

      // 日期字段（soulRestStartAt 等）在服务端是 ISO 字符串，必须走 new Date 而不是 Number ——
      // 这条规则写在 rest-keeper.mjs 的 toState 里，单测覆盖得到。这里不要再抄一份。

      // 最后一次读到的原始 user，只给"探测"用。决策永远走 toState 的结果。
      let lastUser = null;

      const read = async () => {
        const reply = await soulRest().getState();
        if (!reply || reply.success !== true) {
          throw new Error((reply && (reply.error || reply.message)) || "getState 失败");
        }
        const user = pickUser(reply);
        if (!user) throw new Error("getState 回复里没有 user");
        lastUser = user;
        // 让游戏自己的界面/红点跟上；失败无妨，决策不依赖它。
        try {
          scope.user.setUserData(user);
        } catch (_) {}
        return toState(user);
      };

      // 只读探测：跑一次 getState，把原始字段的类型和值原样报给面板。
      // 不做任何动作、不花钻石 —— 首夜之前用它确认字段名和类型，而不是靠推理。
      const probe = async () => {
        const reply = await soulRest().getState();
        const user = pickUser(reply) || lastUser;
        if (!user) {
          return {
            ok: false,
            error: (reply && (reply.error || reply.message)) || "回复里没有 user",
            topKeys: reply ? Object.keys(reply) : [],
          };
        }
        const wanted = [
          "soulRestStartAt",
          "soulRestEndAt",
          "soulRestNextStartAt",
          "soulRestSkipCount",
          "bestMedalPerMin",
          "gem",
        ];
        const raw = {};
        for (const key of wanted) {
          const value = user[key];
          raw[key] = {
            type: value === null ? "null" : typeof value,
            value: typeof value === "string" ? value : value,
          };
        }
        return { ok: true, raw, parsed: toState(user), hasBody: !!(reply && reply.body) };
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
        claim: withGem => soulRest().claim(withGem === true),
        start: () => soulRest().start(),
        skip: () => soulRest().skipCooldown(),
      }, { log: logger });

      // ---- 重载后自动接上 ------------------------------------------------------------
      // 这是整夜值守最容易被忽略的一种死法：游戏自己重载页面（OTA 更新、WebView 被杀、
      // 系统回收内存）之后，模块重新实例化，keeper 是空闲的 —— 日志里只剩一条 boot，
      // 看上去什么都没坏，实际上后面 4 小时一段都不会再开。
      // 所以把"值守意图"落盘，载入时如果窗口还没过就接上；手动停止会把它清掉，不会自己复活。
      const RUN_KEY = "ef2rest.run";
      // 开关单独存一份，不跟"这一轮值守"绑在一起 —— 理由见 rest-panel.mjs 里 readState 的注释：
      // 一轮结束、或只是调好还没点开始，重载之后 RUN_KEY 不恢复，开关就会被打回默认值。
      const OPTS_KEY = "ef2rest.opts";
      let panel = null;
      const saveOpts = () => {
        if (!storage || !panel || typeof panel.readState !== "function") return;
        try {
          storage.setItem(OPTS_KEY, JSON.stringify(panel.readState()));
        } catch (_) {}
      };
      const saveRun = () => {
        if (!storage || !keeper) return;
        try {
          const s = keeper.status();
          storage.setItem(
            RUN_KEY,
            JSON.stringify({
              active: s.active === true,
              until: Number(s.until) || 0,
              bonus: s.bonus === true,
              allowSkip: s.allowSkip === true,
              gemBudget: Number.isFinite(s.gemBudget) ? s.gemBudget : null,
            }),
          );
        } catch (_) {}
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

      panel = installRestPanel(keeper, dock, {
        reviveSettings,
        setReviveBonus,
        probe,
      });

      // 先把开关摆回上次的样子，再决定要不要接上值守。顺序不能反：接上值守走的是 rawStart，
      // 它用 RUN_KEY 里的参数覆盖 keeper，而面板此刻还停在 HTML 默认值上 ——
      // 之后面板里任何一次拨动（哪怕只是改小时数）都会把 keeper 拽回默认，恢复等于白做。
      try {
        const savedOpts = JSON.parse((storage && storage.getItem(OPTS_KEY)) || "null");
        if (savedOpts && panel && typeof panel.applyState === "function") {
          panel.applyState(savedOpts);
          logger.push("info", "opts", `已恢复开关 → ${keeper.describeSpending()}`);
        }
      } catch (_) {}

      try {
        const saved = JSON.parse((storage && storage.getItem(RUN_KEY)) || "null");
        const left = saved && saved.active === true ? Number(saved.until) - Date.now() : 0;
        if (saved && saved.active === true) {
          if (left > 20 * 60000) {
            rawStart({
              hours: left / 3600000,
              allowSkip: saved.allowSkip !== false,
              bonus: saved.bonus !== false,
              gemBudget: saved.gemBudget == null ? Infinity : Number(saved.gemBudget),
            });
            // 用 ok 不用 warn：这是"修好了"，不是"出事了"。用 warn 会让 PC 端的巡检
            // 把它当成故障报出来（watch.mjs 把 90 分钟内的 warn 都浮到结论里）。
            logger.push("ok", "resume", `页面重载，已接上值守 · 剩 ${(left / 3600000).toFixed(2)}h`, { boot: 1 });
            // start() 只摆状态，真正跑循环的是 run()。这里漏过一次：重载后日志写着"已接上值守"，
            // 实际没有任何循环在推进，整夜空转 —— 比不接上更坏，因为它看起来是好的。
            Promise.resolve()
              .then(() => keeper.run())
              .catch(error => logger.push("err", "resume", (error && error.message) || String(error)));
          } else {
            logger.push("info", "resume", "上次值守已过期，不接上");
          }
        }
      } catch (_) {}

      // ---- 外部控制：ctl.json ---------------------------------------------------------
      // 为什么需要这条：面板上「开始值守」「停止」「探测」这一横排在 adb 注入和手指触摸下
      // 都出现过"有 hover、无动作"，而这个模块的用途恰恰是人睡了以后自己跑。启动能力不能
      // 绑在一个点得动点不动全看运气的按钮上。
      //
      // 做法是把控制参数编进载荷本身（build 时从仓库根的 rest-ctl.json 内联进来）。
      // 改 control = 改 json + 重新发布 + 重开页面，全程不需要碰屏幕。
      //   auto:false      不自动开始（只在页面载入时判一次）
      //   stop:true       主动停掉正在跑的一轮（下一版发布后重开页面即生效）
      //   hours/bonus/allowSkip/gemBudget  同面板那四个开关，会把面板一起摆正
      const CTL = /*@ctl@*/ {"auto":false,"hours":8,"bonus":true,"allowSkip":true,"gemBudget":null,"stop":false,"diagnose":false};
      const applyCtl = () => {
        const ctl = {
          auto: CTL.auto === true,
          stop: CTL.stop === true,
          hours: Math.max(0.5, Number(CTL.hours) || 8),
          bonus: CTL.bonus !== false,
          allowSkip: CTL.allowSkip !== false,
          gemBudget:
            CTL.gemBudget == null || CTL.gemBudget === ""
              ? Infinity
              : Math.max(0, Number(CTL.gemBudget) || 0),
        };
        try {
          if (panel && typeof panel.applyState === "function") {
            panel.applyState({
              hours: ctl.hours,
              bonus: ctl.bonus,
              allowSkip: ctl.allowSkip,
              gemBudget: Number.isFinite(ctl.gemBudget) ? ctl.gemBudget : null,
            });
          }
        } catch (_) {}

        const label = `auto=${ctl.auto ? 1 : 0} ${ctl.hours}h ${ctl.bonus ? "+加倍" : "不加倍"} ${ctl.allowSkip ? "+跳冷却" : "不跳冷却"} 预算=${Number.isFinite(ctl.gemBudget) ? ctl.gemBudget : "不限"}`;

        if (ctl.stop) {
          logger.push("info", "ctl", `外部配置要求停止 · ${label}`);
          if (keeper.active) keeper.stop("外部配置要求停止");
          return;
        }
        if (!ctl.auto) {
          logger.push("info", "ctl", `外部配置：不自动开始 · ${label}`);
          return;
        }
        if (keeper.active) {
          // 已在跑：只同步开关，不重启这一轮（重开会把已经攒的计时丢掉）。
          keeper.setOptions({ bonus: ctl.bonus, allowSkip: ctl.allowSkip, gemBudget: ctl.gemBudget });
          logger.push("info", "ctl", `外部配置：已在值守，仅同步开关 · ${label}`);
          return;
        }
        rawStart({
          hours: ctl.hours,
          allowSkip: ctl.allowSkip,
          bonus: ctl.bonus,
          gemBudget: ctl.gemBudget,
        });
        logger.push("ok", "ctl", `外部配置：自动开始值守 · ${label}`, { boot: 1 });
        Promise.resolve()
          .then(() => keeper.run())
          .catch(error => logger.push("err", "ctl", (error && error.message) || String(error)));
      };
      applyCtl();

      // 诊断模式：自己把面板打开、量一遍、写日志、再关掉 —— 不需要任何人碰屏幕。
      // 只在 CTL.diagnose 为真时跑一次，因为面板一闪而过对玩家是打扰。
      if (CTL.diagnose === true) {
        try {
          dock.focus("rest");
          setTimeout(() => {
            try {
              const rows =
                panel && typeof panel.diagnose === "function" ? panel.diagnose() : ["diag unavailable"];
              for (const row of rows) logger.push("info", "diag", row);
            } catch (error) {
              logger.push("err", "diag", (error && error.message) || String(error));
            }
          }, 1800);
        } catch (error) {
          logger.push("err", "diag", (error && error.message) || String(error));
        }
      }
    },
  );
}
