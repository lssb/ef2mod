// Drain the mailbox — strictly serial, nothing else.
//
// Mail used to be a checkbox inside the shop tab, which hid two facts:
//
// 1. The list reply is NOT `body.list`. MailService.list posts {mailType, page, pageSize} and the
//    answer carries `mailList` (game mail), `paymentMailList` (purchase receipts), `mailTotal`,
//    `mailTotalPages`, `paymentTotal`, `paymentTotalPages`. Reading `body.list` yields undefined,
//    which is why the counter always showed 0 and nothing was ever collected.
// 2. `receiveAll` skips payment mail. The client says so verbatim before confirming:
//    "결제 메일은 모두받기에서 제외됩니다" — payment mail must be claimed one by one with
//    mail.receive(mailId, "PAYMENT"). Items bought with pink diamonds arrive as payment mail, so a
//    receiveAll-only loop leaves every purchase sitting in the box.
//
// A mail is pending when `receivedAt` is empty; already-claimed-but-kept mail stays in the list and
// must not be counted, or the loop would never see the box as empty.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const GAME = "GAME";
export const PAYMENT = "PAYMENT";

export function isPendingMail(mail) {
  return !!mail && !mail.receivedAt;
}

// Reads one list reply into the counts the loop and the panel both need.
export function readMailbox(body) {
  const game = Array.isArray(body?.mailList) ? body.mailList : [];
  const payment = Array.isArray(body?.paymentMailList) ? body.paymentMailList : [];
  const gamePending = game.filter(isPendingMail);
  const paymentPending = payment.filter(isPendingMail);
  return {
    game: game.length,
    payment: payment.length,
    gamePending: gamePending.length,
    paymentPending: paymentPending.length,
    // Total in the box across pages — how close the box is to whatever cap the server enforces.
    gameTotal: Number(body?.mailTotal) || game.length,
    paymentTotal: Number(body?.paymentTotal) || payment.length,
    pending: gamePending.length + paymentPending.length,
    gameMails: gamePending,
    paymentMails: paymentPending,
  };
}

export class MailAutomation {
  constructor(adapter, report = () => {}, onEvent = () => {}) {
    this.adapter = adapter;
    this.report = report;
    this.onEvent = onEvent;
    this.running = false;
    this.stopRequested = false;
    this.inFlight = false;
    this.inFlightLabel = "";
    this.requests = 0;
    this.claimed = 0;
    this.blockedUntil = 0;
    this.message = "就绪";
    // Payment mail the server refused. Legitimately happens for a mail that was already claimed on
    // another device; retrying it every round is one wasted request per round.
    this.refused = new Set();
  }

  stop() {
    this.stopRequested = true;
  }

  emit(event) {
    try {
      this.onEvent(event);
    } catch (_) {}
  }

  status(text) {
    return {
      running: this.running,
      message: text || this.message,
      rounds: this.round,
      claimed: this.claimed,
      remaining: this.remaining ?? 0,
      requests: this.requests,
    };
  }

  async run({ rounds = 4, gap = 400, timeout = 20000, maxRequests = 400, paymentPerRound = 60 } = {}) {
    if (this.running) return;
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) {
      throw new Error(`上一个请求超时且未确认结果，冷却 ${Math.ceil(wait / 1000)} 秒后再启动`);
    }
    if (!Number.isSafeInteger(rounds) || rounds <= 0) throw new Error("轮数必须是正整数");

    this.running = true;
    this.stopRequested = false;
    this.round = 0;
    this.claimed = 0;
    this.remaining = 0;
    this.requests = 0;
    this.refused = new Set();
    let message = "已完成";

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

    const check = () => {
      if (this.stopRequested) throw new Error("已停止");
    };

    try {
      for (this.round = 1; this.round <= rounds; this.round++) {
        check();
        this.message = `第 ${this.round} 轮 · 查邮箱`;
        this.report(this.status());

        await send("查邮箱", () => this.adapter.refresh());
        const before = this.adapter.stats();
        this.remaining = before.pending;
        if (before.pending === 0) {
          message = "邮箱已清空";
          break;
        }

        // Game mail: one receiveAll claims the lot, so this is a single request regardless of count.
        if (before.gamePending > 0) {
          this.message = `第 ${this.round} 轮 · 领取普通邮件 ${before.gamePending} 封`;
          this.report(this.status());
          const response = await send("领取普通邮件", () => this.adapter.claimAll());
          if (!response || response.success !== true) this.emit({ type: "refused", label: `普通邮件 ${before.gamePending} 封` });
          await sleep(gap);
        }

        // Payment mail is excluded from receiveAll, so it is claimed one id at a time.
        const payments = (this.adapter.paymentPending() || []).filter(mail => !this.refused.has(mail.id)).slice(0, paymentPerRound);
        for (const mail of payments) {
          check();
          this.message = `第 ${this.round} 轮 · 领取支付邮件 #${mail.id}`;
          this.report(this.status());
          const response = await send(`支付邮件 #${mail.id}`, () => this.adapter.claimPayment(mail.id));
          if (!response || response.success !== true) {
            this.refused.add(mail.id);
            this.emit({ type: "refused", label: `支付邮件 #${mail.id}` });
          }
          await sleep(gap);
        }

        // Re-read instead of trusting "the call returned success" — the server decides what is
        // actually claimable, and the difference is what the panel reports.
        await send("复查邮箱", () => this.adapter.refresh());
        const after = this.adapter.stats();
        this.remaining = after.pending;
        this.claimed += Math.max(0, before.pending - after.pending);

        if (after.pending === 0) {
          message = `邮箱已清空，共领取 ${this.claimed} 封`;
          break;
        }
        // No progress means the rest is unclaimable (already claimed elsewhere, or a notice with no
        // reward). Looping again would just re-send the same requests.
        if (after.pending >= before.pending) {
          message = `还有 ${after.pending} 封无法自动领取`;
          break;
        }
        message = `已领取 ${this.claimed} 封，剩 ${after.pending} 封`;
      }
    } finally {
      this.running = false;
      this.message = message;
      this.report(this.status(message));
    }
  }
}
