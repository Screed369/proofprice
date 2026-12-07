// GET /api/v1/check?category=rent&country=IE&town=Dublin&price=2400&unit=per%20month
// The price referee: runs the category's normal answer and compares the proposed price with it (lib/check.ts).
// Takes the category's own parameters plus price (required), currency, unit and includes.
import { CATEGORIES, paramsFromQuery, runCategory } from "../../../../lib/registry";
import { CHECK_RESERVED, CHECK_TOOL, isBasketResult, resolveCategory, runCheckOrBasket } from "../../../../lib/check";
import { isCompareResult } from "../../../../lib/compare";
import { applyQuestion, hasQuestion } from "../../../../lib/question";
import { appNameOfRequest, checkDemandKinds, isOwnRequest, recordDemand, recordUsage, statusOfAnswer, statusOfError, usageKey, visitorOf, withoutOwnParam } from "../../../../lib/usage";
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
    let q = withoutOwnParam(new URL(req.url).searchParams);
    // which options the call used (guard, basket, plain-sentence question): a count only, for the real-demand meter (lib/usage.ts)
    for (const kind of checkDemandKinds(Object.fromEntries(q.entries()))) recordDemand(kind, { address: "rest", own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
    // a plain-sentence question fills the fields the query leaves out (the query's own fields win); it names what is missing if it cannot
    let understood: ReturnType<typeof applyQuestion>["understood"] | null = null;
    if (!q.get("items") && !q.get("compare") && hasQuestion({ question: q.get("question") })) {
      try {
        const r = applyQuestion(Object.fromEntries(q.entries()), CATEGORIES);
        understood = r.understood;
        q = new URLSearchParams(Object.entries(r.args).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));
      } catch (e) {
        recordUsage({ tool: CHECK_TOOL, country: q.get("country"), key: "", status: statusOfError(e), own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
        throw e;
      }
    }
    // a basket (items=[...] as JSON): its lines are single checks, run by lib/check.ts; the category tells the cache time only for a single check
    if (q.get("items")) return await handleBasket(q, req, own);
    // two places side by side (compare={...} as JSON): run by lib/compare.ts, answered like a basket (no verdict, so no proof)
    if (q.get("compare")) return await handleCompare(q, req, own);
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
      recordUsage({ tool: CHECK_TOOL, country: args.country, key: usageKey(args), status: statusOfError(e), own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
      throw e;
    }
    if (isBasketResult(result) || isCompareResult(result)) throw new Error("unexpected basket or compare");  // unreachable: baskets are handled above
    recordUsage({ tool: CHECK_TOOL, country: args.country, key: usageKey(args), status: statusOfAnswer(result.answer), own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
    const stale = result.answer.extra?.stale === true;
    const cache = stale ? Math.min(cat.cacheSeconds ?? 600, STALE_CACHE_SECONDS) : cat.cacheSeconds ?? 600;
    // Signed Price Proof (lib/proofs): only on a real verdict on an ok answer, time-boxed, never fails the check
    if (understood) result = { ...result, extra: { understood } };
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
    recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: statusOfError(e), own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
    throw e;
  }
  if (!isBasketResult(result)) throw new Error("unexpected single result");
  // one usage line per call; the basket itself has no country or status of its own
  recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: result.extra.basket.failed === result.items.length ? "error" : "ok", own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
  const stale = result.items.some((l) => l.result?.answer.extra?.stale === true);
  const seconds = Math.min(...result.items.map((l) => (l.result ? (CATEGORIES.find((c) => c.id === l.result!.input.category)?.cacheSeconds ?? 600) : 60)));
  return json(result, 200, stale ? Math.min(seconds, STALE_CACHE_SECONDS) : seconds, stale ? { "x-proofprice-stale": "snapshot=basket" } : {});
}

async function handleCompare(q: URLSearchParams, req: Request, own: boolean) {
  const args: Record<string, unknown> = { compare: q.get("compare") };
  for (const k of ["category", "price", "question"]) {
    const v = q.get(k);
    if (v !== null && v !== "") args[k] = v;
  }
  let result;
  try {
    result = await runCheckOrBasket(args, { categories: CATEGORIES, runCategory }, { baseUrl: baseUrl(req) });
  } catch (e) {
    recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: statusOfError(e), own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
    throw e;
  }
  if (!isCompareResult(result)) throw new Error("unexpected single result");
  const lines = result.extra.compare.categories;
  const failed = lines.every((l) => l.from.status === "error" && l.to.status === "error");
  recordUsage({ tool: CHECK_TOOL, country: undefined, key: "", status: failed ? "error" : "ok", own, visitor: own ? null : visitorOf(req), client: appNameOfRequest(req) });
  const stale = lines.some((l) => l.from.answer?.extra?.stale === true || l.to.answer?.extra?.stale === true);
  const seconds = Math.min(...lines.map((l) => CATEGORIES.find((c) => c.id === l.category)?.cacheSeconds ?? 600));
  return json(result, 200, stale ? Math.min(seconds, STALE_CACHE_SECONDS) : seconds, stale ? { "x-proofprice-stale": "snapshot=compare" } : {});
}

export function OPTIONS() {
  return corsPreflight();
}
