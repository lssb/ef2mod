// Shop driver for the inspected 2026-11-22 client (1.18.68-shell).
//
// Everything goes through the game's own service layer, so the server prices, decrements limits and
// mails rewards exactly as it does for a tap.
//
// Scope: 礼包 + 限时, NOT 普通. The shop screen has three tabs and ShopDataManager.setData sorts
// every product into them:
//
//   switchTab(0) -> packageList  （礼包,  GAME_237）   <- bought
//   switchTab(1) -> periodList   （限时,  GAME_238）   <- bought
//   switchTab(2) -> normalList   （普通,  GAME_239）   <- skipped
//
// The sort key is `main`/`sub`: main=0 & sub in {0,1} is in scope. 普通 offers have no published
// purchase cap and are not worth the diamonds, so they are filtered out here instead of by price
// heuristics. Products carrying `targeting` never enter any of the three lists (triggered grants).
//
// Two things about prices that are not what they look like:
//
// 1. The pink-diamond price is NOT the `price` field. `price` is the local fiat amount (this account
//    is priced in krw) and it only decides which buttons the popup shows. The diamond price is
//    `round(100 * usdPrice)` — 49.99 usd is the 4999 offer on screen — which is exactly what
//    ShopDataManager.getRedGemPrice computes before handing the id to confirmRedGemPayment.
// 2. `currency` is a pricing region, not a payment method: all 307 products report "krw", including
//    the ones the player buys with diamonds. Filtering by currency discards every offer.
//
// getAvailProducts answers the same list for every shop id it is given, and that list is the set of
// products that can be bought right now together with the purchase counter. It is the offer list.
//
// Mail is NOT handled here — see mail-bootstrap.txt. A purchase that lands in the mailbox is a
// separate concern with its own retry rules (payment mails are excluded from receiveAll).
export async function bootShop(scope, dock) {
  return Promise.all([import("./shop-panel.js?v=202612082325"), import("./shop-automation.js?v=202612082325")]).then(
    ([{ installShopPanel }, { applyShopPurchase, isShopTarget }]) => {
      const productsOf = () => scope.shopData.getInstance().allProducts || [];
      let availList = null;
      let lastError = "";
      let lastPreview = "";

      const diamondPrice = product => Math.round(100 * (Number(product.usdPrice) || 0));

      const offerRows = () => {
        if (!Array.isArray(availList)) return [];
        // The availability reply keys its entries by product id; match on id first (what
        // ShopDataManager.getById does), then fall back to productId.
        const byId = new Map();
        const byProductId = new Map();
        for (const product of productsOf()) {
          byId.set(Number(product.id), product);
          byProductId.set(Number(product.productId), product);
        }
        const rows = [];
        for (const entry of availList) {
          const product = byId.get(Number(entry.id)) || byProductId.get(Number(entry.id));
          if (!product) continue;
          if (!isShopTarget(product)) continue;
          // The reply's `count` is how many times this product has ALREADY been bought — the game
          // stores it as purchaseCount, and it went 3 -> 4 after one purchase. Treating it as stock
          // remaining would skip never-bought products and retry sold-out ones forever.
          const bought = Number(entry.count) || 0;
          const limit = Number(product.maxPurchase) || 0;
          rows.push({
            productId: product.productId,
            name: product.name,
            // What confirmRedGemPayment will actually charge.
            price: diamondPrice(product),
            fiat: Number(product.price) || 0,
            bought,
            limit,
            // 0 maxPurchase means "no limit is published"; the server stays the authority either way.
            left: limit > 0 ? Math.max(0, limit - bought) : Number.MAX_SAFE_INTEGER,
          });
        }
        return rows;
      };

      // How much the 礼包/限时 filter actually removed. The panel shows it so "3 件" does not read like
      // "the shop is empty" when the server listed 40 offers across all three tabs.
      const filteredOut = () => {
        if (!Array.isArray(availList)) return 0;
        const products = productsOf();
        const byId = new Map(products.map(product => [Number(product.id), product]));
        const byProductId = new Map(products.map(product => [Number(product.productId), product]));
        let skipped = 0;
        for (const entry of availList) {
          const product = byId.get(Number(entry.id)) || byProductId.get(Number(entry.id));
          if (product && !isShopTarget(product)) skipped++;
        }
        return skipped;
      };

      installShopPanel(
        {
          state() {
            const products = productsOf();
            return {
              redGem: Number(scope.user.redGem) || 0,
              products: products.length,
              offers: offerRows().length,
              filtered: filteredOut(),
              error: lastError,
              preview: lastPreview,
            };
          },
          offers: offerRows,
          async refresh() {
            availList = null;
            lastPreview = "";
            try {
              const response = await scope.services.getInstance().shop.getAvailProducts(1);
              if (response && response.success) {
                const body = response.body;
                const list = Array.isArray(body) ? body : Array.isArray(body?.list) ? body.list : null;
                if (list) {
                  availList = list.map(entry => ({
                    id: Number(entry.id ?? entry.productId),
                    count: Number(entry.count ?? entry.remainCount ?? entry.left ?? 0),
                  }));
                  lastError = "";
                  const sample = offerRows()[0];
                  lastPreview = sample
                    ? `${list.length} 件可买 · 例 ${String(sample.name).slice(0, 8)} ${sample.price} 粉钻 已买${sample.bought}/${sample.limit || "∞"}`
                    : `${list.length} 件可买，其中没有礼包/限时商品`;
                  return { success: true, body };
                }
                lastError = "接口回复里没有列表";
                return { success: false, body };
              }
              lastError = `接口失败 success=${response && response.success}`;
              return { success: false, body: response && response.body };
            } catch (error) {
              lastError = (error && error.message) || String(error);
              return { success: false };
            }
          },
          async buy(productId) {
            const userId = scope.user.userId;
            const reply = await scope.services.getInstance().shop.confirmRedGemPayment(productId);
            if (reply?.success === true && scope.user.userId === userId) {
              try {
                applyShopPurchase({
                  shopData: scope.shopData,
                  user: scope.user,
                  hud: scope.hud,
                  gameEvents: scope.gameEvents,
                  spiritData: scope.spiritData,
                }, productId, reply.body);
              } catch (error) {
                // A client redraw failure cannot turn an accepted purchase into a retry.
                lastError = "购买已确认，原生界面同步失败";
                console.warn("[shop]", error);
              }
            }
            return reply;
          },
        },
        dock,
      );
    },
  );
}
