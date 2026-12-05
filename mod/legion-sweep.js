const SWEEP_LIMIT = 10;
const SWEEP_GAP_MS = 400;
const BATCH_LABEL = "ef2-sortie-sweep-batch";

function readEnergy(store) {
  const energy = store.season?.energy;
  if (!Number.isSafeInteger(energy?.current) || energy.current < 0 ||
      !Number.isSafeInteger(energy.perRun) || energy.perRun < 1) {
    throw new Error("未能读取军团战体力");
  }
  return energy;
}

export async function runLegionSweeps({ store, chapter, hard, check, onProgress, gap = SWEEP_GAP_MS }) {
  check();
  await store.fetchState();
  check();
  await store.fetchMeta();
  let done = 0;
  let refreshEnergy = false;
  while (done < SWEEP_LIMIT) {
    check();
    if (refreshEnergy) await store.fetchState();
    check();
    const { current, perRun } = readEnergy(store);
    if (current < perRun) break;

    let result;
    try {
      result = await store.sweep(chapter, hard);
    } catch (error) {
      if (/energy|体力|能量|행동력/i.test([error?.reason, error?.message].join(" "))) break;
      throw error;
    }
    if (Number(result?.chapter) !== chapter || Boolean(result.hard) !== hard) {
      throw new Error("服务器未确认本次扫荡");
    }
    onProgress(++done);
    if (done < SWEEP_LIMIT) {
      // When a sweep reply omits energy, fetch the latest balance before spending again.
      refreshEnergy = store.season?.energy?.current !== current - perRun;
      if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap));
    }
  }
  return done;
}

export function createLegionSweepMount(scope, dock, { Store, addButton, message, isOpen }) {
  if (typeof Store.prototype.sweep !== "function") return () => {};
  const mounted = new WeakSet();
  let running = null;
  dock.registerActivity("军团批量扫荡", () => running !== null);

  function paint(shell, page) {
    const { body } = page;
    const children = body?.children;
    if (!children || children.some(child => child.label === BATCH_LABEL)) return;
    const sweep = children.find(child => child.label === "sortie-sweep");
    const start = children.find(child => child.label === "sortie-start");
    if (!sweep?.opts || !start?.opts || typeof sweep.redraw !== "function" || typeof start.redraw !== "function") return;

    const gap = start.x - sweep.x - sweep.w;
    const right = start.x + start.w;
    const width = Math.floor((right - sweep.x - 2 * gap) * 0.26);
    if (!(gap >= 0 && width > 0 && right > sweep.x + 2 * (width + gap))) return;
    const { onTap: sweepOnce, cost } = sweep.opts;
    const { onTap: startBattle } = start.opts;
    const chapter = page.selected;
    const hard = page.isHard;
    const store = Store.getInstance();
    const energy = store.season?.energy;
    const current = energy?.current;
    const perRun = energy?.perRun;
    const canEstimate = Number.isFinite(current) && Number.isFinite(perRun) && perRun > 0;
    const estimated = canEstimate ? Math.min(SWEEP_LIMIT, Math.max(1, Math.floor(current / perRun))) : 1;
    const ownBatch = running?.page === page;
    const allowed = button => !page.busy && !button.destroyed && page.body === body;
    const batchX = sweep.x + width + gap;

    const batch = addButton(body, batchX, sweep.y, {
      ...sweep.opts,
      label: BATCH_LABEL,
      w: width,
      text: ownBatch ? `扫荡 ${running.done}/${SWEEP_LIMIT}` : "扫荡×10",
      cost: !ownBatch && cost?.[0] && canEstimate ? [{ ...cost[0], value: String(perRun * estimated) }] : undefined,
      enabled: !page.busy && !running,
      onTap: () => {
        if (allowed(batch)) void run(shell, page, store, chapter, hard);
      },
    });
    sweep.opts.w = width;
    sweep.opts.text = "扫荡×1";
    sweep.opts.onTap = () => { if (allowed(sweep)) sweepOnce(); };
    sweep.redraw();
    start.position.set(batchX + width + gap, start.y);
    start.opts.w = right - start.x;
    start.opts.onTap = () => { if (allowed(start)) startBattle(); };
    start.redraw();
  }

  async function run(shell, page, store, chapter, hard) {
    const seasonId = store.season?.seasonId;
    const player = scope.user?.userId;
    if (running || page.busy || !isOpen(shell, page) || !seasonId || store.run) return;
    const state = { page, done: 0 };
    const samePage = () => isOpen(shell, page) && scope.user?.userId === player &&
      store.season?.seasonId === seasonId;
    const check = () => {
      if (document.hidden || !samePage() || page.selected !== chapter || page.isHard !== hard ||
          Store.getInstance() !== store || store.run || !store.eventActive) {
        throw new Error("已离开当前军团战章节");
      }
    };
    running = state;
    try {
      page.setBusy(true);
      const done = await runLegionSweeps({
        store, chapter, hard, check,
        onProgress(value) {
          state.done = value;
          const button = page.body?.children.find(child => child.label === BATCH_LABEL);
          button?.setText(`扫荡 ${value}/${SWEEP_LIMIT}`);
        },
      });
      message(done === SWEEP_LIMIT ? "扫荡完成，共 10 次。" : `体力不足，已扫荡 ${done} 次。`);
    } catch (error) {
      message(`扫荡已停止，已确认 ${state.done} 次。\n${error.message}`);
    } finally {
      running = null;
      page.setBusy(false);
      if (samePage()) shell.refresh();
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
