// Refresh → buy-all recruit loop, strictly serial: one request in flight at a time, and the next
// request leaves only after the previous response has arrived, been accepted (success + body) and
// its effect has been read back from the client model. A request that never answers stops the run
// and puts the automation on cooldown, so a hung socket can never turn into a second send.
// `Unexpected token '<', "<!DOCTYPE "... is not valid JSON` is the gateway answering with HTML, not
// the shop refusing the purchase — see api-guard.mjs for why that distinction matters here.
// Re-exported because this module was its first home.
import { isAmbiguousReply } from "./api-guard.js?v=202612051734";
export { AMBIGUOUS_REPLY, isAmbiguousReply } from "./api-guard.js?v=202612051734";

export class RecruitAutomation {
  constructor(adapter, report = () => {}, onEvent = () => {}) {
    this.adapter = adapter;
    this.report = report;
    this.onEvent = onEvent;
    this.running = false;
    this.stopRequested = false;
    this.wakePause = null;
    this.inFlight = false;
    this.inFlightLabel = "";
    this.requests = 0;
    this.blockedUntil = 0;
    this.obtained = 0;
    this.medalOnly = false;
    this.healed = 0;
  }

  stop() {
    this.stopRequested = true;
    this.wakePause?.();
  }

  emit(event) {
    try {
      this.onEvent(event);
    } catch (_) {}
  }

  async run({
    rounds,
    gemBudget,
    medalBudget,
    gap = 400,
    timeout = 15000,
    maxRequests = 400,
    medalOnly = false,
    maxRetries = 2,
    retryDelays = [800, 1600, 3200],
  } = {}) {
    if (this.running) return;
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) {
      throw new Error(`上一个请求超时且未确认结果，冷却 ${Math.ceil(wait / 1000)} 秒后再启动`);
    }
    for (const value of [rounds, gemBudget, medalBudget]) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error("轮数和预算必须是正整数");
      }
    }
    this.running = true;
    this.stopRequested = false;
    this.completed = 0;
    this.gemSpent = 0;
    this.medalSpent = 0;
    this.requests = 0;
    this.obtained = 0;
    this.medalOnly = medalOnly;
    this.healed = 0;
    let message = "已完成";
    let initialHeroes = null;

    const check = () => {
      if (this.stopRequested) throw new Error("已停止，当前请求的结果已同步");
      // onScreen is the strict "is the recruit screen open" check; available is the permissive one
      // the dock uses for tab visibility, so it cannot gate a run.
      if (!(this.adapter.onScreen ? this.adapter.onScreen() : this.adapter.available())) {
        throw new Error("离开招募界面，已停止");
      }
    };
    const pause = ms => {
      if (this.stopRequested || ms <= 0) return;
      return new Promise(resolve => {
        const wake = () => {
          clearTimeout(timer);
          this.wakePause = null;
          resolve();
        };
        const timer = setTimeout(wake, ms);
        this.wakePause = wake;
      });
    };

    // The only place a request is issued from. Refuses to overlap, refuses to exceed the cap,
    // and arms a cooldown when a request times out without an answer.
    const send = async (label, operation) => {
      if (this.inFlight) {
        throw new Error(`串行校验失败：上一个请求（${this.inFlightLabel}）尚未返回，已停止`);
      }
      if (this.requests >= maxRequests) {
        throw new Error(`请求数达到上限 ${maxRequests}，已停止`);
      }
      this.requests++;
      this.inFlight = true;
      this.inFlightLabel = label;
      const started = Date.now();
      this.emit({ type: "send", label, index: this.requests, at: started });
      let timer;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error(`${label} 超过 ${timeout}ms 未返回，已停止并冷却 60 秒`);
            error.timedOut = true;
            reject(error);
          }, timeout);
        });
        const response = await Promise.race([operation(), timeoutPromise]);
        this.emit({ type: "recv", label, index: this.requests, ms: Date.now() - started, success: !!(response && response.success) });
        return response;
      } catch (error) {
        if (error && error.timedOut) this.blockedUntil = Date.now() + 60000;
        this.emit({ type: "error", label, ms: Date.now() - started, message: (error && error.message) || String(error) });
        throw error;
      } finally {
        clearTimeout(timer);
        this.inFlight = false;
        this.inFlightLabel = "";
      }
    };

    // Ask the shop what is actually on the shelf instead of guessing. getBuyableHeroes has no side
    // effect and costs nothing, and it is the ground truth for "did that purchase land": a bought
    // hero leaves the shelf, so an offer that is gone means the request was applied even though its
    // reply was unreadable. The wait grows between attempts because the usual cause is the gateway
    // in front of the API, and that is exactly the kind of thing that clears on its own.
    const reconcile = async (label, verify) => {
      for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        const wait = retryDelays[attempt] ?? 3200;
        this.emit({ type: "reconcile", label, attempt: attempt + 1, wait });
        await pause(wait);
        check();
        try {
          const response = await send(`${label}·对账`, () => this.adapter.reload());
          if (!response || response.success !== true) return "unknown";
          return verify && verify() ? "bought" : "intact";
        } catch (_) {
          // The gateway is still handing back garbage; wait longer and ask once more.
        }
      }
      return "unknown";
    };

    const purchase = async (label, operation, gems, medals, verify) => {
      check();
      if (!Number.isSafeInteger(gems) || gems < 0 || !Number.isSafeInteger(medals) || medals < 0) {
        throw new Error("商品价格异常，已停止");
      }
      // Booked only once the purchase is known to have happened — either the server said so, or the
      // shelf no longer carries the offer.
      const settle = () => {
        this.gemSpent += gems;
        this.medalSpent += medals;
        this.report(this.status("进行中"));
      };

      for (let attempt = 0; ; attempt++) {
        check();
        // Re-checked per attempt: a retry can be the one that runs into the budget.
        const resources = this.adapter.resources();
        if (![resources.gem, resources.medal].every(value => Number.isFinite(value) && value >= 0)) {
          throw new Error("资源状态异常，已停止");
        }
        if (resources.gem < gems) throw new Error(`钻石不足，已停止（需要 ${gems}，剩余 ${resources.gem}）`);
        if (resources.medal < medals) throw new Error(`勋章不足，已停止（需要 ${medals}，剩余 ${resources.medal}）`);
        if (this.gemSpent + gems > gemBudget) throw new Error("达到钻石预算，已停止");
        if (this.medalSpent + medals > medalBudget) throw new Error("达到勋章预算，已停止");

        try {
          const response = await send(attempt ? `${label}·重试${attempt}` : label, operation);
          if (!response || response.success !== true || !response.body) {
            throw new Error(`${label} 失败或结果不明确，已停止；请核对列表后重新开始`);
          }
          this.adapter.apply(response.body);
          if (verify && !verify()) {
            throw new Error(`${label} 返回成功但列表未按预期变化，已停止；核对后再决定是否继续`);
          }
          settle();
          // Confirmed and applied; only now does the next request become possible.
          await pause(gap);
          return;
        } catch (error) {
          // Anything the client could read (a refusal, a price that did not apply) is a definitive
          // answer: stop, never retry. Only an unreadable reply is worth reconciling.
          if (!isAmbiguousReply(error)) throw error;
          const why = (error && error.message) || String(error);
          if (attempt >= maxRetries) {
            throw new Error(`${label} 连续 ${attempt + 1} 次响应异常（${why}），已停止`);
          }
          this.emit({ type: "warn", label, message: why });
          const verdict = await reconcile(label, verify);
          if (verdict === "unknown") {
            throw new Error(`${label} 响应异常且对账失败（${why}），已停止；请核对后再决定是否继续`);
          }
          if (verdict === "bought") {
            // The request landed; only its reply was lost. Charge it and carry on.
            this.healed++;
            this.emit({ type: "healed", label });
            settle();
            await pause(gap);
            return;
          }
          // verdict === "intact": the offer is still on the shelf, so nothing happened and the only
          // thing lost was the reply. Loop round and send it again.
        }
      }
    };

    // Heroes actually recruited, read back from the client model rather than inferred from the
    // number of rounds: a refresh can offer nothing worth buying, and a purchase can be refused.
    const heroCount = () => {
      try {
        const value = this.adapter.state().heroes;
        return Number.isFinite(value) ? value : null;
      } catch (_) {
        return null;
      }
    };
    const updateObtained = () => {
      if (initialHeroes === null) return;
      const current = heroCount();
      if (current !== null) this.obtained = Math.max(0, current - initialHeroes);
    };

    try {
      check();
      this.adapter.lock(true);
      initialHeroes = heroCount();
      let idleRounds = 0;
      this.report(this.status("进行中"));
      for (let round = 0; round < rounds; round++) {
        check();
        const spentBefore = this.gemSpent + this.medalSpent;
        const cost = this.adapter.refreshCost();
        await purchase(`刷新#${round + 1}`, () => this.adapter.refresh(cost > 0), cost, 0);
        check();
        const medals = this.adapter.offers().filter(offer => offer.payType === "medal");
        if (medals.length) {
          await purchase(
            `勋章全购#${round + 1}`,
            () => this.adapter.buyMedals(),
            0,
            medals.reduce((total, offer) => total + offer.medal, 0),
            () => !this.adapter.offers().some(offer => offer.payType === "medal"),
          );
        }
        if (!medalOnly) {
          const gems = this.adapter.offers().filter(offer => offer.payType === "gem");
          for (const offer of gems) {
            await purchase(
              `买#${offer.id}`,
              () => this.adapter.buyHero(offer.id),
              offer.gem,
              0,
              () => !this.adapter.offers().some(current => current.id === offer.id),
            );
          }
        }
        // In medal-only mode the gem offers are meant to survive the round; anything else left
        // over means the batch purchase did not take effect.
        const leftover = this.adapter.offers().filter(offer => !medalOnly || offer.payType === "medal");
        if (leftover.length) throw new Error("存在未处理商品，已停止");
        this.completed++;
        updateObtained();
        this.report(this.status("进行中"));
        check();
        // A round that bought nothing also spent nothing; looping forever on that only hammers the
        // server, so five in a row ends the run.
        idleRounds = this.gemSpent + this.medalSpent === spentBefore ? idleRounds + 1 : 0;
        if (idleRounds >= 5) throw new Error("连续 5 轮没买到任何英雄（预算或价格限制），已停止");
      }
    } catch (error) {
      message = error.message || "发生错误，已停止";
    } finally {
      updateObtained();
      this.running = false;
      this.adapter.lock(false);
      this.report(this.status(message));
    }
  }

  status(message) {
    return {
      message,
      completed: this.completed,
      obtained: this.obtained,
      medalOnly: this.medalOnly,
      gemSpent: this.gemSpent,
      medalSpent: this.medalSpent,
      requests: this.requests,
      healed: this.healed || 0,
      running: this.running,
    };
  }
}

export function installRecruitAutomation(adapter) {
  if (document.getElementById("recruit-automation")) return;
  const panel = document.createElement("div");
  panel.id = "recruit-automation";
  panel.style.cssText = "position:fixed;top:40px;right:8px;z-index:100000;max-width:280px;background:#241d16;color:#fff3d4;border:1px solid #bba16c;border-radius:8px;padding:10px;font:14px sans-serif;box-shadow:0 3px 12px #0008";
  panel.innerHTML = `<details><summary>循环招募</summary>
    <div style="display:grid;gap:7px;margin-top:8px">
      <label>轮数 <input name="rounds" type="number" min="1" step="1" value="10"></label>
      <label>钻石总预算 <input name="gems" type="number" min="1" step="1" value="21000"></label>
      <label>勋章总预算 <input name="medals" type="number" min="1" step="1" value="100000"></label>
      <span>每轮刷新 → 勋章全购 → 钻石英雄全购</span>
      <div><button name="start">开始</button> <button name="stop" disabled>停止</button></div>
      <span name="status">请设置轮数和本次消费预算</span>
    </div></details>`;
  const input = name => panel.querySelector(`[name="${name}"]`);
  const report = status => {
    input("status").textContent = `${status.message} · 完成 ${status.completed} 轮 · 钻石 ${status.gemSpent} · 勋章 ${status.medalSpent}`;
    input("start").disabled = status.running;
    input("stop").disabled = !status.running;
    for (const field of panel.querySelectorAll("input")) field.disabled = status.running;
  };
  const automation = new RecruitAutomation(adapter, report);
  input("start").onclick = async () => {
    if (automation.running) return;
    try {
      await automation.run({
        rounds: Number(input("rounds").value),
        gemBudget: Number(input("gems").value),
        medalBudget: Number(input("medals").value),
      });
    } catch (error) {
      input("status").textContent = error.message;
    }
  };
  input("stop").onclick = () => {
    automation.stop();
    input("status").textContent = "正在停止，等待当前请求同步";
  };
  document.body.append(panel);
  setInterval(() => {
    const visible = adapter.available();
    panel.hidden = !visible;
    if (!visible || document.hidden) automation.stop();
  }, 250);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) automation.stop();
  });
}
