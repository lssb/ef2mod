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
  return Promise.all([import("./rest-panel.js?v=202612040045"), import("./rest-keeper.js?v=202612040045")]).then(
    ([{ installRestPanel }, { RestKeeper, pickUser, toState }]) => {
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
      });

      installRestPanel(keeper, dock, {
        reviveSettings,
        setReviveBonus,
        probe,
      });
    },
  );
}
