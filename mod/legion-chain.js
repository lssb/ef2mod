const LABEL = "ef2-legion-chain";
const DEFAULT_LIMIT = 5;

function chapters(season, hard) {
  return (hard ? season?.hard?.chapters : season?.chapters) ?? [];
}

export function nextFirstClear(season, hard, after = 0) {
  return chapters(season, hard)
    .filter(chapter => chapter.unlocked && !chapter.cleared && Number.isSafeInteger(chapter.main) && chapter.main > after)
    .reduce((next, chapter) => !next || chapter.main < next.main ? chapter : next, null);
}

function findChild(view, label) {
  for (const child of view?.children ?? []) {
    if (child.label === label && !child.destroyed) return child;
    const found = findChild(child, label);
    if (found) return found;
  }
}

export function createLegionChain({ Store, Shell, addButton, message, dock, getPlayer, disarm }) {
  const mounted = new WeakSet();
  let active = null;
  let timer;
  let watchdog;
  let dialog;
  let home;

  const isOpen = (shell, page) => shell.parent && shell.activePage === page && !shell.inRun && page.parent;
  const getStore = () => Store.getInstance();
  const same = plan => active === plan && !document.hidden && getPlayer() === plan.player &&
    getStore().season?.seasonId === plan.season;
  dock.registerActivity("军团连续首通", () => active !== null);

  function stop(reason = "已手动停止") {
    const plan = active;
    if (!plan) return false;
    active = null;
    clearTimeout(timer);
    clearTimeout(watchdog);
    disarm();
    if (home?.parent) home.render();
    message(`连续首通：通关 ${plan.cleared} 章，已确认消耗 ${plan.spent} 体力。\n${reason}`);
    return true;
  }

  function prompt(shell, page) {
    if (dialog || active || !isOpen(shell, page) || page.busy) return;
    const store = getStore();
    const player = getPlayer();
    const season = store.season?.seasonId;
    const hard = page.isHard;
    const target = nextFirstClear(store.season, hard);
    const cost = store.season?.energy?.perRun;
    if (store.run) return message("请先完成当前挑战");
    if (!player || !season) return message("军团战账号或赛季未就绪");
    if (!target) return message("当前难度没有已解锁的未通关章节");
    if (!(cost > 0)) return message("未能读取每章体力");
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#0009";
    const box = document.createElement("form");
    box.style.cssText = "width:min(320px,90vw);box-sizing:border-box;padding:16px;border-radius:12px;background:#292017;color:#ffe9b8;font:15px/1.5 sans-serif";
    box.innerHTML = `<strong>连续首通</strong><p>${hard ? "困难" : "普通"}第 ${target.main} 章起，每章 ${cost} 体力。</p>
      <label>最多挑战章数 <input type="number" min="1" max="50" value="${DEFAULT_LIMIT}" required style="width:62px"></label>
      <p style="display:flex;gap:8px;margin-bottom:0"><button type="button" style="flex:1">取消</button><button type="submit" style="flex:1">开始挑战</button></p>`;
    dialog = overlay;
    const close = () => { overlay.remove(); dialog = null; };
    box.querySelector('button[type="button"]').onclick = close;
    box.onsubmit = event => {
      event.preventDefault();
      const limit = Number(box.querySelector("input").value);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return;
      close();
      if (!isOpen(shell, page) || page.busy || page.isHard !== hard || getStore().run ||
          getPlayer() !== player || getStore().season?.seasonId !== season) return;
      active = { hard, season, player, limit, after: 0, cleared: 0, spent: 0, phase: "ready" };
      advance(shell, page, active);
    };
    for (const event of ["pointerdown", "pointerup", "click"]) {
      overlay.addEventListener(event, value => value.stopPropagation());
    }
    overlay.append(box);
    document.body.append(overlay);
  }

  async function advance(shell, page, plan) {
    if (active !== plan || plan.phase !== "ready") return;
    let held = false;
    try {
      if (!same(plan) || !isOpen(shell, page) || page.isHard !== plan.hard || page.busy) {
        return stop("章节界面已离开");
      }
      plan.phase = "checking";
      page.setBusy(true);
      held = true;
      const store = getStore();
      await store.fetchState();
      if (active !== plan) return;
      if (!same(plan) || !isOpen(shell, page) || page.isHard !== plan.hard || !store.eventActive || store.run) {
        return stop("赛季、难度或挑战状态已变化");
      }
      if (plan.after && !chapters(store.season, plan.hard).some(chapter => chapter.main === plan.after && chapter.cleared)) {
        return stop(`第 ${plan.after} 章的首通状态未确认`);
      }
      const target = nextFirstClear(store.season, plan.hard, plan.after);
      if (!target) return stop("没有下一章可挑战");
      const { current, perRun } = store.season?.energy ?? {};
      if (!Number.isSafeInteger(current) || !Number.isSafeInteger(perRun) || perRun < 1) return stop("未能确认体力");
      if (current < perRun) return stop(`体力不足，停在第 ${target.main} 章前`);
      plan.chapter = target.main;
      plan.cost = perRun;
      plan.phase = "opening";
      page.setBusy(false);
      held = false;
      watchdog = setTimeout(() => { if (active === plan && plan.phase === "opening") stop("开章未确认"); }, 30000);
      await page.onStart(target.main, plan.hard);
    } catch (error) {
      if (active === plan) stop(error.message || "开章失败");
    } finally {
      if (held) page.setBusy(false);
    }
  }

  function paint(shell, page) {
    const body = page.body;
    const title = body?.children.find(child => child.label === "sortie-chapter-title");
    if (!title || body.children.some(child => child.label === LABEL)) return;
    const mode = body.children.find(child => child.label === "sortie-mode");
    const button = addButton(body, 183, (mode?.y ?? title.y - 94) - 2, {
      label: LABEL, size: "S", tone: "navy", w: 156,
      text: active ? `停止首通 ${active.cleared}/${active.limit}` : "连续首通",
      enabled: !!active || !page.busy && !getStore().run && !!getStore().season,
      onTap() {
        if (button.destroyed || page.body !== body) return;
        if (active) stop();
        else prompt(shell, page);
      },
    });
  }

  const { present } = Shell.prototype;
  Shell.prototype.present = function (page, ...args) {
    const result = present.call(this, page, ...args);
    if (page?.constructor.name !== "LegionSortiePage" || typeof page.onStart !== "function") return result;
    home = page;
    if (!mounted.has(page)) {
      const { render } = page;
      page.render = (...args) => {
        const output = render.apply(page, args);
        paint(this, page);
        return output;
      };
      mounted.add(page);
    }
    paint(this, page);
    if (active?.phase === "returning") {
      const plan = active;
      clearTimeout(watchdog);
      plan.phase = "ready";
      timer = setTimeout(() => advance(this, page, plan), 950);
    }
    return result;
  };

  function acceptRun() {
    const plan = active;
    if (!plan || !["opening", "battle", "merchant"].includes(plan.phase)) return false;
    const run = getStore().run;
    if (!same(plan) || run?.chapter !== plan.chapter || Boolean(run.hard) !== plan.hard) {
      stop("当前挑战与连续首通计划不一致");
      return false;
    }
    if (plan.phase === "opening") {
      clearTimeout(watchdog);
      plan.spent += plan.cost;
    }
    plan.phase = "battle";
    return true;
  }

  function addStop(view) {
    addButton(view, 525, (view.input.safeTop ?? 0) + 85, {
      label: LABEL, size: "S", tone: "navy", w: 98, text: "停止首通",
      onTap: () => stop(),
    });
  }

  function result(view) {
    const plan = active;
    if (!plan) return false;
    if (!same(plan) || plan.phase !== "battle" || view.input.view?.kind !== "clear" ||
        view.input.view.chapter !== plan.chapter || typeof view.onLobby !== "function") {
      return stop("本章未确认通关，已停止");
    }
    plan.cleared++;
    plan.after = plan.chapter;
    if (plan.cleared >= plan.limit) return stop("已达到设定章数");
    plan.phase = "settling";
    disarm();
    addStop(view);
    timer = setTimeout(() => {
      if (active !== plan) return;
      try {
        if (!same(plan) || view.destroyed || !view.parent) return stop("结算界面已离开");
        if (view.input.loot?.items?.length) {
          view.openLoot?.();
          const confirm = findChild(view.lootLayer, "run-loot-ok");
          if (!confirm?.opts?.onTap) return stop("请手动处理本章奖励");
          confirm.opts.onTap();
        }
        if (!same(plan) || view.destroyed) return;
        plan.phase = "returning";
        watchdog = setTimeout(() => { if (active === plan && plan.phase === "returning") stop("返回大厅未确认"); }, 15000);
        view.onLobby();
      } catch (error) {
        stop(error.message || "结算操作失败");
      }
    }, 1000);
    return true;
  }

  function merchant(view) {
    if (!active) return false;
    active.phase = "merchant";
    disarm();
    addStop(view);
    message("连续首通已暂停，处理商人后会继续。");
    return true;
  }

  return { stop, acceptRun, result, merchant, active: () => active !== null };
}
