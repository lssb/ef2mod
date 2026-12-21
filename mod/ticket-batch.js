// Each adapter reads the live native counter; a quote is never a spending loop on its own.
export function quoteTickets({ prices, bought, pack, gems }) {
  if (![bought, pack, gems].every(Number.isSafeInteger) || bought < 0 || pack <= 0 || gems < 0 ||
      !Array.isArray(prices) || bought > prices.length) throw Error("门票数据异常");
  const steps = [];
  let total = 0;
  for (const price of prices.slice(bought)) {
    if (!Number.isSafeInteger(price) || price <= 0) throw Error("票价异常");
    if (total + price > gems) break;
    total += price;
    steps.push(price);
  }
  if (!steps.length) throw Error(bought === prices.length ? "今日已买满" : "钻石不足");
  return { steps, total, bought, pack };
}

export async function buyTickets(quote, { read, check, buy, progress }) {
  for (const [i, price] of quote.steps.entries()) {
    check();
    const before = read();
    if (before.bought !== quote.bought + i || before.pack !== quote.pack ||
        before.prices[before.bought] !== price || before.gems < price ||
        !Number.isSafeInteger(before.gems) || !Number.isSafeInteger(before.tickets)) throw Error("票价、余额或次数变化，请重新确认");
    await buy(price);
    const after = read();
    if (after.bought !== before.bought + 1 || after.gems !== before.gems - price ||
        after.tickets !== before.tickets + quote.pack) throw Error("扣费或到账未确认，请查看余额");
    progress?.(i + 1);
    if (i + 1 < quote.steps.length) await new Promise(resolve => setTimeout(resolve, 400));
  }
}

export function createTicketAction(scope, dock, name, adapter) {
  const { message } = scope.mineKit();
  let running = false, stop = false, prompting = false;
  dock.registerActivity(name + "购票", () => running);
  return {
    get running() { return running; },
    click(view, button) {
      if (running) { stop = true; return; }
      if (prompting || !scope.user.userId || !adapter.ready(view)) return;
      const player = scope.user.userId;
      const day = new Date().toISOString().slice(0,10);
      const check = () => {
        if (stop || document.hidden || player !== scope.user.userId || !adapter.ready(view) ||
            day !== new Date().toISOString().slice(0,10)) throw Error("已停止购票");
      };
      try {
        const read = () => adapter.read(view);
        const quote = quoteTickets(read());
        const count = quote.steps.length;
        prompting = true;
        scope.commonConfirm.getInstance().show(
          name + "购买 " + count + " 次，共 " + count * quote.pack + " 张门票？\n" +
          quote.steps.join(" + ") + " = " + quote.total + " 钻石\n不自动开战或扫荡。",
          async () => {
            if (!prompting) return;
            prompting = false;
            running = true;
            stop = false;
            let done = 0;
            button.text = "停止";
            try {
              await buyTickets(quote, { read, check, buy: price => adapter.buy(view, price, player), progress: n => { done = n; } });
              message("已购买 " + done * quote.pack + " 张门票");
            } catch (error) { message("已确认 " + done + " 次。" + error.message); }
            finally {
              running = false;
              if (!button.destroyed) button.text = "一键买票";
              if (scope.user.userId === player) adapter.finish?.(view);
            }
          }, () => { prompting = false; });
      } catch (error) { prompting = false; message(error.message); }
    }
  };
}
