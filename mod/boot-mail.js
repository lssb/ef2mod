// Mailbox driver for the inspected 2026-11-22 client (1.18.68-shell).
//
// MailService signatures, read off the bundle:
//   list(page, pageSize, mailType?, silent?)  -> {mailList, paymentMailList, mailTotal,
//                                                 mailTotalPages, paymentTotal, paymentTotalPages}
//   receiveAll(silent?)                       -> full user info; skips payment mail
//   receive(mailId, mailType, silent?)        -> mailType is "GAME" or "PAYMENT" (enum _U)
//   deleteAll(mailType, page, pageSize, silent?)
//
// Two traps worth naming, both of which made the old shop-tab counter a no-op:
//   - the list is not `body.list`; there is no such field, so a `body.list` read is always 0.
//   - receiveAll excludes payment mail (the client warns "결제 메일은 모두받기에서 제외됩니다"),
//     and pink-diamond purchases arrive as payment mail — so receiveAll alone never clears a
//     purchase.
//
// Claimed mail stays in the list with `receivedAt` set, which is why everything here filters on
// `receivedAt` instead of counting rows.
export async function bootMail(scope, dock) {
  return Promise.all([import("./mail-panel.js?v=202612041006"), import("./mail-automation.js?v=202612041006")]).then(
    ([{ installMailPanel }, { readMailbox }]) => {
      const PAGE_SIZE = 100;
      let snapshot = readMailbox(null);
      let lastError = "";
      let lastPreview = "";

      // receiveAll / receive answer with the whole user record, which is what the game itself feeds
      // back into its stores after a claim. Replaying that keeps the in-game diamond counter and
      // inventory in step with the box. Failure here must not fail the claim.
      const sync = response => {
        try {
          const body = response && response.body;
          // The reply body IS the user record — the client does `scope.user.setUserInfo(response.body)`.
          if (body && typeof body === "object" && typeof scope.user.setUserInfo === "function") scope.user.setUserInfo(body);
        } catch (_) {
          /* the claim already happened server-side; the UI catches up on the next refresh */
        }
      };

      const pendingHead = () => {
        const rows = [...snapshot.paymentMails.map(mail => `付 · ${mail.title || "#" + mail.id}`)];
        for (const mail of (snapshot.gameMails || []).slice(0, 6)) rows.push(`信 · ${mail.title || "#" + mail.id}`);
        return rows.slice(0, 6);
      };

      installMailPanel(
        {
          state() {
            return {
              gameTotal: snapshot.gameTotal,
              gamePending: snapshot.gamePending,
              paymentTotal: snapshot.paymentTotal,
              paymentPending: snapshot.paymentPending,
              pending: snapshot.pending,
              head: pendingHead(),
              preview: lastPreview,
              note: snapshot.pending ? "" : "邮箱里没有待领邮件",
              error: lastError,
            };
          },
          available() {
            try {
              return !!scope.services.getInstance().mail;
            } catch (_) {
              return false;
            }
          },
          stats() {
            return snapshot;
          },
          paymentPending() {
            return snapshot.paymentMails;
          },
          async refresh() {
            try {
              // One page is not the box. The reply caps a page at 100 entries and this account was
              // holding 124 payment receipts, so reading page 1 alone reported "100 pending" and
              // would call the box empty with two dozen still sitting behind page 2. The reply
              // declares its own page counts — walk them.
              let mailList = [];
              let paymentMailList = [];
              let body = null;
              for (let page = 1; page <= 5; page++) {
                const response = await scope.services.getInstance().mail.list(page, PAGE_SIZE);
                if (!response || !response.success) {
                  lastError = `接口失败 success=${response && response.success}（第 ${page} 页）`;
                  return { success: false, body: response && response.body };
                }
                body = response.body || {};
                if (Array.isArray(body.mailList)) mailList = mailList.concat(body.mailList);
                if (Array.isArray(body.paymentMailList)) paymentMailList = paymentMailList.concat(body.paymentMailList);
                const pages = Math.max(Number(body.mailTotalPages) || 1, Number(body.paymentTotalPages) || 1);
                if (page >= pages) break;
              }
              snapshot = readMailbox({ ...body, mailList, paymentMailList });
              lastError = "";
              lastPreview = snapshot.pending
                ? `待领 ${snapshot.pending} · 普通 ${snapshot.gamePending} / 支付 ${snapshot.paymentPending}`
                : "";
              return { success: true, body };
            } catch (error) {
              lastError = (error && error.message) || String(error);
              return { success: false };
            }
          },
          async claimAll() {
            const response = await scope.services.getInstance().mail.receiveAll(true);
            if (response && response.success) sync(response);
            return response;
          },
          claimPayment(mailId) {
            return scope.services.getInstance().mail.receive(mailId, "PAYMENT", true);
          },
        },
        dock,
      );
    },
  );
}
