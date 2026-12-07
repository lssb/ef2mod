const LABEL = "ef2-sortie-claim-all";
const CLAIM_GAP_MS = 400;

function chaptersFor(season, hard) {
  return (hard ? season?.hard?.chapters : season?.chapters) ?? [];
}

function findReward(season, { hard, chapter, floor }) {
  return chaptersFor(season, hard).find(item => item.main === chapter)?.rewards?.find(item => item.floor === floor);
}

export function availableFirstClears(season) {
  return [false, true].flatMap(hard => chaptersFor(season, hard).flatMap(chapter => {
    if (!chapter.unlocked || !Number.isSafeInteger(chapter.main) || chapter.main < 1) return [];
    return (chapter.rewards ?? [])
      .filter(reward => reward.claimable && !reward.claimed && Number.isSafeInteger(reward.floor) && reward.floor > 0)
      .map(reward => ({ hard, chapter: chapter.main, floor: reward.floor }));
  }));
}

export async function claimFirstClears({ store, check, onProgress, gap = CLAIM_GAP_MS }) {
  check();
  await store.fetchState();
  check();
  let done = 0;
  for (const target of availableFirstClears(store.season)) {
    check();
    const reward = findReward(store.season, target);
    if (!reward?.claimable || reward.claimed) continue;
    let error;
    try {
      await store.claimChapterReward(target.chapter, target.floor, target.hard || undefined);
    } catch (cause) {
      error = cause;
    }
    check();
    if (!findReward(store.season, target)?.claimed) {
      await store.fetchState();
      check();
    }
    if (!findReward(store.season, target)?.claimed) {
      throw error ?? new Error(`第 ${target.chapter} 章第 ${target.floor} 波奖励未确认`);
    }
    onProgress(++done);
    if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap));
  }
  return done;
}

export function createLegionRewardsMount(scope, dock, { Store, addButton, message, isOpen }) {
  if (typeof Store.prototype.claimChapterReward !== "function") return () => {};
  const mounted = new WeakSet();
  let running = null;
  dock.registerActivity("军团首通奖励", () => running !== null);

  const paint = (shell, page) => {
    const group = page.body?.children.find(child => child.label === "sortie-rewards");
    const store = Store.getInstance();
    if (!group || !store.eventActive || !store.season || group.children.some(child => child.label === LABEL)) return;
    const total = availableFirstClears(store.season).length;
    const width = 196;
    const button = addButton(group, Math.round((group.width - width) / 2), -8, {
      size: "S", tone: "gold", w: width, label: LABEL,
      text: running ? `领取中 ${running.done}` : total ? `领取全部首通（${total}）` : "领取全部首通",
      enabled: !page.busy && !running && total > 0,
      onTap() { if (!button.destroyed && group.parent === page.body) void run(shell, page, store); },
    });
  };

  async function run(shell, page, store) {
    const seasonId = store.season?.seasonId;
    const player = scope.user?.userId;
    if (running || page.busy || !isOpen(shell, page) || !seasonId) return;
    const state = { done: 0 };
    const sameSeason = () => Store.getInstance() === store && scope.user?.userId === player &&
      store.season?.seasonId === seasonId;
    const check = () => {
      if (document.hidden || !sameSeason() || !isOpen(shell, page) || !store.eventActive) {
        throw new Error("已离开当前军团战赛季或页面");
      }
    };
    running = state;
    try {
      page.setBusy(true);
      await claimFirstClears({
        store, check,
        onProgress(count) {
          state.done = count;
          page.body?.children.find(child => child.label === "sortie-rewards")
            ?.children.find(child => child.label === LABEL)?.setText(`领取中 ${count}`);
        },
      });
      message(state.done ? `已领取 ${state.done} 个首通奖励。` : "没有待领取的首通奖励。");
    } catch (error) {
      message(`首通领取已停止，已确认 ${state.done} 个。\n${error.message}`);
    } finally {
      if (state.done && sameSeason()) await store.fetchMeta().catch(() => {});
      running = null;
      page.setBusy(false);
      if (isOpen(shell, page)) shell.refresh();
    }
  }

  return (shell, page) => {
    if (page?.constructor.name !== "LegionSortiePage" || typeof page.render !== "function") return;
    if (!mounted.has(page)) {
      const { render } = page;
      page.render = function (...args) {
        const result = render.apply(this, args);
        paint(shell, this);
        return result;
      };
      mounted.add(page);
    }
    paint(shell, page);
  };
}
