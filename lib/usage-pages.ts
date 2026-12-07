// Page-view counting for the real-demand meter (lib/usage.ts): the one page the meter sees is /p/<proof>, the human page for a Signed
// Price Proof. A view is one count, and if the visitor came from another site, one count for that site's host name (never the page
// address, query or anything else in the Referer header). Our own checks, directory probes and crawlers are not counted. Nothing
// about the visitor is kept. Kept apart from lib/usage.ts so the page imports only what it needs.

import { isOwnRequest, recordDemand, referrerHost, visitorOf } from "./usage";

/** Count one view of a proof page from its request headers. Never throws and never holds the page up. */
export function countProofPageView(h: Pick<Headers, "get">, env: Record<string, string | undefined> = process.env): void {
  try {
    const req = new Request("https://proofprice.com/p/view", {
      headers: Object.fromEntries(
        ["user-agent", "x-forwarded-for", "x-vercel-forwarded-for", "x-real-ip"].map((k) => [k, h.get(k) ?? ""]).filter(([, v]) => v),
      ),
    });
    const own = isOwnRequest(req);
    const visitor = own ? null : visitorOf(req);
    recordDemand("proof_page", { address: "rest", own, visitor }, new Date(), env);
    const host = referrerHost(h.get("referer"));
    if (host) recordDemand("referrer", { key: host, own, visitor }, new Date(), env);
  } catch {
    /* counting must never break a page */
  }
}
