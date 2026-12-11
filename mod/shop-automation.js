// Buy out every red-gem offer in the 礼包 and 限时 tabs — strictly serial.
//
// The shop is driven through the game's own payment path (confirmRedGemPayment), so the server
// prices, decrements the purchase counter and mails the rewards exactly as it does for a tap. This
// module never invents a price and never retries a failed purchase: a refusal usually means the
// limit is reached or the currency does not apply, and hammering it would be both pointless and
// rude to the server.
//
// Scope is 礼包 + 限时, NOT 普通. ShopDataManager.setData sorts products by `main`/`sub`:
//   main=0 sub=0 -> 礼包,  main=0 sub=1 -> 限时,  main=0 sub=2 -> 普通
// 普通 is excluded deliberately: its offers carry no published purchase cap, so "buy until sold
// out" cannot terminate, and the per-diamond yield is worse.
//
// One round = refresh the offer list (getAvailProducts(1), which marks only red-gem products as
// purchasable), buy each still-available offer once. Repeating rounds is what empties a product
// whose limit is above one; the loop stops on the first round that buys nothing, which is the
// definition of "sold out" here. Mail collection is a separate module (mail-automation.mjs).
import { isAmbiguousReply } from "./api-guard.js?v=202612102109";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// `main`/`sub` are the game's own category keys — ShopDataManager.setData switches on exactly this
// pair before pushing into packageList (sub 0) / periodList (sub 1) / normalList (sub 2).
// Anything with `targeting` never reaches those lists; those are triggered grants, not offers.
export const TARGET_SUBS = [0, 1]; // 0 = 礼包, 1 = 限时

export function isShopTarget(product) {
  return !!product && Number(product.main) === 0 && TARGET_SUBS.includes(Number(product.sub));
}

// Mirror the native red-gem purchase UI updates using only the confirmed response.
export function applyShopPurchase(scope, productId, body) {
  const shop = scope.shopData.getInstance();
  const productVo = shop.getByProductId(productId);
  if (body) {
    scope.user.setUserInfo(body, false);
    if (Array.isArray(body.products)) shop.setAvailProducts(body.products);
    scope.hud?.getInstance().updateAll();
  }
  if (productVo?.rewards?.some(reward => reward.type === "instant" && reward.subType === "petTicket")) {
    if (scope.spiritData) scope.spiritData.getInstance().isDataLoaded = false;
  }
  scope.gameEvents?.getInstance().dispatchCustomEvent("PaymentSuccess", { productId, productVo });
}

export class ShopAutomation {
  constructor(adapter, report = () => {}, onEvent = () => {}) {
    this.adapter = adapter;
    this.report = report;
    this.onEvent = onEvent;
    this.running = false;
    this.stopRequested = false;
    this.inFlight = false;
    this.inFlightLabel = "";
    this.requests = 0;
    this.blockedUntil = 0;
    this.message = "就绪";
    // Products the server refused during this run. A refusal means the limit is reached or the item
    // is not purchasable; retrying it every round would be a wasted request per round.
    this.refused = new Set();
    // Purchases that were applied even though their reply was unreadable, and were recovered by
    // re-reading the availability list instead of being counted as failures.
    this.healed = 0;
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
      buys: this.buys,
      spent: this.spent,
      requests: this.requests,
      skipped: this.skipped,
      healed: this.healed || 0,
    };
  }

  async run({
    rounds = 50,
    budget = 20000000,
    gap = 500,
    timeout = 20000,
    maxRequests = 800,
    maxRetries = 2,
    retryDelays = [800, 1600, 3200],
  } = {}) {
    if (this.running) return;
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) {
      throw new Error(`上一个请求超时且未确认结果，冷却 ${Math.ceil(wait / 1000)} 秒后再启动`);
    }
    if (!Number.isSafeInteger(rounds) || rounds <= 0) throw new Error("轮数必须是正整数");
    if (!Number.isSafeInteger(budget) || budget < 0) throw new Error("预算必须是非负整数");

    this.running = true;
    this.stopRequested = false;
    this.round = 0;
    this.buys = 0;
    this.spent = 0;
    this.requests = 0;
    this.skipped = 0;
    this.refused = new Set();
    this.healed = 0;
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

    // Every offer in the list is diamond-priced: the adapter already converted usdPrice to the
    // amount confirmRedGemPayment charges, and anything priced at zero is a free grant, not a
    // purchase. So the only filter left is "does it have a price".
    const offersOf = () => {
      const offers = this.adapter.offers() || [];
      return offers.filter(offer => Number(offer.price) > 0);
    };

    // "Did that purchase land?" A bought product does not leave the shelf — it stays with its
    // counter raised — so the question is whether `bought` went up, and the availability list is
    // the only honest source for that. adapter.refresh() is that same read: free, no side effect,
    // and already what the loop calls at the top of every round.
    const reconcile = async (offer, before) => {
      for (let attempt = 0; attempt < retryDelays.length; attempt++) {
        const wait = retryDelays[attempt] ?? 3200;
        this.emit({ type: "reconcile", label: offer.name, attempt: attempt + 1, wait });
        if (wait > 0) await sleep(wait);
        check();
        try {
          const response = await send(`${offer.name}·对账`, () => this.adapter.refresh());
          // A read that itself came back unreadable proves nothing; wait longer and ask again.
          if (!response || response.success !== true) continue;
          const now = offersOf().find(row => row.productId === offer.productId);
          if (!now) return "unknown";
          return Number(now.bought) > before ? "bought" : "intact";
        } catch (_) {
          /* same: keep waiting, the next attempt is further apart */
        }
      }
      return "unknown";
    };

    // One purchase attempt, with the "outcome unknown" case resolved against the shelf rather than
    // guessed. Returns { bought: false } for a refusal, which is a definitive answer.
    const buyOne = async offer => {
      const before = Number(offer.bought) || 0;
      for (let attempt = 0; ; attempt++) {
        check();
        try {
          const response = await send(
            attempt ? `买 ${offer.name}·重试${attempt}` : `买 ${offer.name}`,
            () => this.adapter.buy(offer.productId),
          );
          return { bought: !!(response && response.success === true) };
        } catch (error) {
          if (!isAmbiguousReply(error)) throw error;
          const why = (error && error.message) || String(error);
          this.emit({ type: "warn", label: offer.name, message: why });
          if (attempt >= maxRetries) {
            throw new Error(`${offer.name} 连续 ${attempt + 1} 次响应异常（${why}）`);
          }
          const verdict = await reconcile(offer, before);
          if (verdict === "unknown") {
            throw new Error(`${offer.name} 响应异常且对账失败（${why}），请核对后再继续`);
          }
          if (verdict === "bought") {
            // Committed, only the reply was lost. Count it and move on to the next product.
            this.healed++;
            this.emit({ type: "healed", label: offer.name });
            return { bought: true };
          }
          // Still on the shelf at the same counter: nothing happened, send it again.
        }
      }
    };

    try {
      for (this.round = 1; this.round <= rounds; this.round++) {
        check();
        this.message = `第 ${this.round} 轮 · 刷新礼包/限时`;
        this.report(this.status());

        const refreshed = await send("刷新商品", () => this.adapter.refresh());
        if (refreshed?.success !== true) {
          throw new Error("商品清单刷新失败，本轮已停止");
        }
        const offers = offersOf();
        if (!offers.length) {
          message = "没有可买的礼包或限时商品";
          break;
        }

        let bought = 0;
        for (const offer of offers) {
          check();
          const price = Number(offer.price) || 0;
          if (this.spent + price > budget) {
            this.skipped++;
            this.emit({ type: "skip", label: `${offer.name} 超预算` });
            continue;
          }
          if (this.refused.has(offer.productId)) continue;
          // left counts down to zero as the purchase limit is reached; an unpublished limit comes
          // through as a huge number, so this only skips what is provably exhausted.
          if (Number.isFinite(Number(offer.left)) && Number(offer.left) <= 0) continue;

          this.message = `第 ${this.round} 轮 · 买 ${offer.name}`;
          this.report(this.status());
          const outcome = await buyOne(offer);
          // A refusal is final for this product: the limit is reached or the item is not red-gem
          // priced. Recording it beats retrying it every round.
          if (!outcome.bought) {
            this.refused.add(offer.productId);
            this.emit({ type: "refused", label: offer.name });
            continue;
          }
          bought++;
          this.buys++;
          this.spent += price;
          this.report(this.status());
          await sleep(gap);
        }

        // A round that bought nothing means every 礼包/限时 offer is at its limit; another round
        // would only re-ask the server for the same list.
        if (bought === 0) {
          message = "礼包与限时已买空";
          break;
        }
      }
    } finally {
      this.running = false;
      this.message = message;
      this.report(this.status(message));
    }
  }
}
