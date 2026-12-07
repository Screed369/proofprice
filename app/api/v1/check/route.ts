// GET /api/v1/check?category=rent&country=IE&town=Dublin&price=2400&unit=per%20month
// The price referee: runs the category's normal answer and compares the proposed price with it (lib/check.ts).
// Takes the category's own parameters plus price (required), currency, unit and includes.
import { CATEGORIES, paramsFromQuery, runCategory } from "../../../../lib/registry";
import { CHECK_RESERVED, CHECK_TOOL, isBasketResult, resolveCategory, runCheckOrBasket } from "../../../../lib/check";
import { isOwnRequest, recordUsage, statusOfAnswer, statusOfError, usageKey, visitorOf, withoutOwnParam } from "../../../../lib/usage";
import { proofFor, proofHeaders } from "../../../../lib/proofs";
import { gatedRest } from "../../../../lib/payments";
import { checkSourcesFromUrl } from "../../../../lib/premium-sources";
import { json, errorResponse, baseUrl, corsPreflight, STALE_CACHE_SECONDS } from "../../../../lib/route-helpers";

export const maxDuration = 60;

// Premium call: with the payment gate off (the default) this is exactly the plain handler (lib/payments/).
export function GET(req: Request) {
  return gatedRest("check", req, () => handle(req), () => checkSourcesFromUrl(req.url));
}

async function handle(req: Request) {
  try {
    const own = isOwnRequest(req); // our own checks are not counted
    const q = withoutOwnParam(new URL(req.url).searchParams);
    // a basket (items=[...] as JSON): its lines are single checks, run by lib/check.ts; the category tells the cache time only for a single check
    if (q.get("items")) return await handleBasket(q, req, own);
    const cat = resolveCategory(CATEGORIES, q.get("category"));
    const rest = new URLSearchParams();
    for (const [k, v] of q.entries()) if (!CHECK_RESERVED.includes(k)) rest.append(k, v);
    const args: Record<string, unknown> = { ...paramsFromQuery(cat, rest) };
    for (const k of CHECK_RESERVED) {
      const v = q.get(k);
      if (v !== null && v !== "") args[k] = v;
    }
    let result;
    try {
      result = await runCheckOrBasket(args, { categories: CATEGORIES, runCategory }, { baseUrl: baseUrl(req) });
    } catch (e) {
      recordUsage({ tool: CHECK_TOOL, country: args.country, key: usageKey(args), status: statusOfError(e), own, visitor: own ? null : visitorOf(req) });
      throw e;
    }
    if (isBasketResult(result)) throw new Error("unexpected basket"); // unreachable: baskets are handled above
    recordUsage({ tool: CHECK_TOOL, country: args.country, key: usageKey(args), status: statusOfAnswer(result.answer), own, visitor: own ? null : visitorOf(req) });
    const stale = result.answer.extra?.stale === true;
    const cache = stale ? Math.min(cat.cacheSeconds ?? 600, STALE_CACHE_SECONDS) : cat.cacheSeconds ?? 600;
    // Signed Price Proof (lib/proofs): only on a real verdict on an ok answer, time-boxed, never fails the check
    const proof = await proofFor("check", CHECK_TOOL, cat.id, result, baseUrl(req));
    return json(result, 200, cache, { ...(stale ? { "x-proofprice-stale": `snapshot=${String(result.answer.extra?.snapshot_date ?? "")}` } : {}), ...proofHeaders(proof) });
  } catch (e) {
    return errorResponse(e);
  }
}

async function handleBasket(q: URLSearchParams, req: Request, own: boolean) {
  const args: Record<string, unknown> = { items: q.get("items") };
  for (const k of ["category", "price"]) {
    const v = q.get(k);
    if (v !== null && v !== "") args[k] = v;
  }
  let result;
  try {
    result = await runCheckOrBasket(args, { categories: CATEGORIES, runCategory }, { baseUrl: baseUrl(req) });
  } catch (e) {
    recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: statusOfError(e), own, visitor: own ? null : visitorOf(req) });
    throw e;
  }
  if (!isBasketResult(result)) throw new Error("unexpected single result");
  // one usage line per call; the basket itself has no country or status of its own
  recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: result.extra.basket.failed === result.items.length ? "error" : "ok", own, visitor: own ? null : visitorOf(req) });
  const stale = result.items.some((l) => l.result?.answer.extra?.stale === true);
  const seconds = Math.min(...result.items.map((l) => (l.result ? (CATEGORIES.find((c) => c.id === l.result!.input.category)?.cacheSeconds ?? 600) : 60)));
  return json(result, 200, stale ? Math.min(seconds, STALE_CACHE_SECONDS) : seconds, stale ? { "x-proofprice-stale": "snapshot=basket" } : {});
}

export function OPTIONS() {
  return corsPreflight();
}
