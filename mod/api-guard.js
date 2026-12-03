// What the gateway does when it is unhappy, and why it must not be read as a refusal.
//
// tower.acos.fun sits behind a gateway that answers with an HTML page — a WAF block, a 502 while it
// restarts, a rate-limit notice, an SPA fallback — instead of the service's JSON body. The game's
// fetch wrapper never looks at the status:
//
//   async function ef2Fetch(s,i,t){...const h=await fetch(...);const e=await h.json();...}
//
// so a reply like that arrives as a SyntaxError reading
//
//   Unexpected token '<', "<!DOCTYPE "... is not valid JSON
//
// which is what the recruit loop reported after eight successful requests in a row. The purchase
// itself may well have been committed; only the reply was mangled. Treating this as a failure
// therefore stops a run that was actually fine, and treating it as success would double-buy. The
// only honest reading is "outcome unknown", and the caller has to go and ask the server.
//
// A timeout is deliberately NOT in this class. It is equally unknowable, but it means the
// connection is broken rather than the reply being rewritten, and the loops already arm a cooldown
// for it — re-asking immediately would only pile onto whatever is already failing.
export const AMBIGUOUS_REPLY =
  /is not valid JSON|Unexpected token|Failed to fetch|NetworkError|Load failed|net::ERR/i;

export function isAmbiguousReply(error) {
  if (!error) return false;
  if (error.timedOut) return false;
  return AMBIGUOUS_REPLY.test(String(error.message || error));
}
