// The basket option of the price check (7 Dec 2026): `items` on the same tool. No network: answers are built from fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAnswer, buildStatisticAnswer } from "../lib/answer";
import type { PriceAnswer } from "../lib/answer";
import { BASKET_CONCURRENCY, BASKET_MAX, CHECK_TOOL, isBasketResult, parseItems, runCheck, runCheckOrBasket } from "../lib/check";
import type { BasketResult, CheckResult } from "../lib/check";
import { SourceError } from "../lib/http";
import { InputError } from "../lib/http";
import { buildToolSpecs, LIVE_DEPS } from "../lib/mcp-tools";
import { buildOpenApi } from "../lib/openapi";
import { CATEGORIES, SOURCES } from "../lib/registry";
import { basketCheckResultSchema } from "../lib/schemas";
import { checkSources } from "../lib/premium-sources";
import { summarise } from "../lib/stats";

const TODAY = new Date("2026-10-14T12:00:00Z");

function sales(): PriceAnswer {
  const prices = Array.from({ length: 30 }, (_, i) => 300000 + i * 10000);
  return buildAnswer({
    source: SOURCES["gb-hmlr-ppd"], query: { country: "GB", town: "Bristol", property_type: "terraced" }, summary: summarise(prices),
    currency: "GBP", unit: "per home", period: { from: "2026-04-01", to: "2026-09-30" }, method: "m", describe: (s) => `Median ${s.median}.`,
  });
}
function diesel(): PriceAnswer {
  const prices = Array.from({ length: 40 }, (_, i) => 1.6 + i * 0.01);
  return buildAnswer({
    source: SOURCES["fr-fuel"], query: { country: "FR", department: "69", fuel: "diesel" }, summary: summarise(prices),
    currency: "EUR", unit: "per litre", period: { from: "2026-10-14", to: "2026-10-14" }, method: "m", describe: () => "Diesel.",
  });
}
function rent(): PriceAnswer {
  return buildStatisticAnswer({
    source: SOURCES["ie-rtb-rents"], query: { country: "IE", town: "Dublin" }, value: 2165, measure: "average", currency: "EUR", unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" }, reference_period: "2026-Q2", method: "m", describe: () => "Average rent.",
  });
}

const FR = { category: "fuel", country: "FR", department: "69", fuel: "diesel" };
const GB = { category: "home-sales", country: "GB", town: "Bristol", property_type: "terraced" };
const IE = { category: "rent", country: "IE", town: "Dublin" };

/** Answers by category; a category listed in `fail` throws a source outage. Counts the calls per category and the most in flight. */
function deps(opts: { fail?: string[]; delayMs?: number } = {}) {
  const calls: Record<string, number> = {};
  const answers: Record<string, PriceAnswer> = { fuel: diesel(), "home-sales": sales(), rent: rent() }; // built once: timestamps stay equal
  let inFlight = 0;
  let maxInFlight = 0;
  return {
    calls,
    get maxInFlight() {
      return maxInFlight;
    },
    categories: CATEGORIES,
    runCategory: async (cat: { id: string }) => {
      calls[cat.id] = (calls[cat.id] ?? 0) + 1;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        if (opts.fail?.includes(cat.id)) throw new SourceError("The official source timed out");
        return answers[cat.id];
      } finally {
        inFlight--;
      }
    },
  } as any;
}

test("no items: the tool behaves exactly as a single check", async () => {
  const d = deps();
  const single = await runCheck({ ...FR, price: 2.3 }, d, {}, TODAY);
  const viaTool = await runCheckOrBasket({ ...FR, price: 2.3 }, d, {}, TODAY);
  assert.deepEqual(viaTool, single);
  assert.equal(isBasketResult(viaTool), false);
  assert.equal((viaTool as CheckResult).verdict, "above_typical_range");
  // an empty items value is the same as no items
  assert.deepEqual(await runCheckOrBasket({ ...FR, price: 2.3, items: "" }, d, {}, TODAY), single);
});

test("a basket of three mixed lines: per-line results exactly as single checks, counts in extra.basket, no total across currencies", async () => {
  const d = deps();
  const items = [
    { ...FR, price: 2.3, currency: "EUR" },
    { ...GB, price: 350000 },
    { ...IE, price: 2400 },
  ];
  const r = (await runCheckOrBasket({ items }, d, {}, TODAY)) as BasketResult;
  assert.ok(isBasketResult(r));
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items.map((l) => [l.index, l.status]), [[1, "ok"], [2, "ok"], [3, "ok"]]);
  // each line is exactly what the single check returns
  for (const [i, line] of items.entries()) assert.deepEqual(r.items[i].result, await runCheck(line, d, {}, TODAY));
  assert.deepEqual(r.items.map((l) => l.result!.verdict), ["above_typical_range", "within_typical_range", "above_average"]);
  const b = r.extra.basket;
  assert.deepEqual([b.count, b.high, b.typical, b.low, b.unknown, b.failed], [3, 2, 1, 0, 0, 0]);
  assert.equal(b.total, null);
  assert.match(b.total_note!, /different currencies \(EUR, GBP\)|compared with one official average/);
  assert.match(r.summary, /^Basket of 3: 2 high, 1 typical, 0 low, 0 unknown\. No total: /);
  assert.ok(basketCheckResultSchema.safeParse(r).success, JSON.stringify(basketCheckResultSchema.safeParse(r).error?.issues));
});

test("a total only when every line has a median in one currency and unit; quantity multiplies both sides", async () => {
  const d = deps();
  const r = (await runCheckOrBasket({ items: [{ ...FR, price: 1.8, quantity: 10 }, { ...FR, price: 2.3, quantity: 5 }] }, d, {}, TODAY)) as BasketResult;
  const median = r.items[0].result!.answer.price!.median!;
  const t = r.extra.basket.total!;
  assert.ok(t, r.extra.basket.total_note ?? "");
  assert.equal(t.currency, "EUR");
  assert.equal(t.quantities_applied, true);
  assert.equal(t.quoted, Math.round((1.8 * 10 + 2.3 * 5) * 100) / 100);
  assert.equal(t.median, Math.round(median * 15 * 100) / 100);
  assert.equal(r.extra.basket.total_note, null);
  assert.match(r.summary, /Quoted €\d+(\.\d+)? against €\d+(\.\d+)? at the medians/);
  // no quantity: the plain sums
  const plain = ((await runCheckOrBasket({ items: [{ ...FR, price: 1.8 }, { ...FR, price: 2.3 }] }, deps(), {}, TODAY)) as BasketResult).extra.basket.total!;
  assert.equal(plain.quoted, 4.1);
  assert.equal(plain.quantities_applied, false);
  assert.equal(plain.unit, "per litre");
});

test("mixed currency (and a line compared with one official average) gives no total, and says why", async () => {
  const mixed = (await runCheckOrBasket({ items: [{ ...FR, price: 1.8 }, { ...GB, price: 350000 }] }, deps(), {}, TODAY)) as BasketResult;
  assert.equal(mixed.extra.basket.total, null);
  assert.match(mixed.extra.basket.total_note!, /ifferent currencies \(EUR, GBP\) and ProofPrice never converts/);
  const avg = (await runCheckOrBasket({ items: [{ ...FR, price: 1.8 }, { ...IE, price: 2400 }] }, deps(), {}, TODAY)) as BasketResult;
  assert.equal(avg.extra.basket.total, null);
  assert.match(avg.extra.basket.total_note!, /Line 2 is compared with one official average, not a median/);
  // a line that cannot be judged (price stated in another currency) also blocks the total
  const cannot = (await runCheckOrBasket({ items: [{ ...FR, price: 1.8 }, { ...FR, price: 2, currency: "GBP" }] }, deps(), {}, TODAY)) as BasketResult;
  assert.equal(cannot.items[1].result!.verdict, "cannot_judge");
  assert.equal(cannot.extra.basket.unknown, 1);
  assert.equal(cannot.extra.basket.total, null);
  assert.match(cannot.extra.basket.total_note!, /Line 2 could not be judged/);
});

test("one failing line does not fail the basket: it is reported on its own line, and counted as unknown", async () => {
  const items = [{ ...FR, price: 1.8 }, { ...GB, price: 350000 }, { category: "fuel", country: "FR", fuel: "diesel" }, { ...IE, price: 2400 }, { ...FR, country: "ZZ", price: 1 }];
  const r = (await runCheckOrBasket({ items }, deps({ fail: ["rent"] }), {}, TODAY)) as BasketResult;
  assert.deepEqual(r.items.map((l) => l.status), ["ok", "ok", "error", "error", "error"]);
  assert.match(r.items[2].error!, /price is required/); // the message a single check gives
  assert.match(r.items[3].error!, /timed out/); // an outage of one source
  assert.equal(r.items[2].result, undefined);
  assert.equal(r.extra.basket.failed, 3);
  assert.equal(r.extra.basket.unknown, 3);
  assert.match(r.extra.basket.total_note!, /Line 3 failed/);
  assert.ok(basketCheckResultSchema.safeParse(r).success);
});

test("input is validated with plain messages: over 20 items, empty, not an array, not objects, bad quantity, mixed with a single check", async () => {
  const d = deps();
  const many = Array.from({ length: BASKET_MAX + 1 }, () => ({ ...FR, price: 1.8 }));
  await assert.rejects(() => runCheckOrBasket({ items: many }, d), (e: any) => e instanceof InputError && /items holds 21 checks; a basket takes at most 20/.test(e.message));
  assert.equal(d.calls.fuel, undefined, "nothing was looked up");
  const twenty = (await runCheckOrBasket({ items: many.slice(0, 20) }, deps(), {}, TODAY)) as BasketResult;
  assert.equal(twenty.items.length, 20);
  await assert.rejects(() => runCheckOrBasket({ items: [] }, d), /items is empty/);
  await assert.rejects(() => runCheckOrBasket({ items: { a: 1 } }, d), /items must be an array/);
  await assert.rejects(() => runCheckOrBasket({ items: "[not json" }, d), /items must be a JSON array/);
  await assert.rejects(() => runCheckOrBasket({ items: [5] }, d), /items\[0\] must be an object/);
  await assert.rejects(() => runCheckOrBasket({ items: [{ ...FR, price: 1, quantity: 0 }] }, d), /items\[0\]\.quantity must be a number above zero/);
  await assert.rejects(() => runCheckOrBasket({ items: [{ ...FR, price: 1, items: [] }] }, d), /cannot hold its own items/);
  await assert.rejects(() => runCheckOrBasket({ items: [{ ...FR, price: 1 }], price: 3 }, d), /either items .* or a single check with price/);
  // REST sends items as a JSON string
  assert.equal(parseItems(JSON.stringify([{ ...FR, price: 1 }])).length, 1);
});

test("at most 4 lines run at once, and equal evidence questions are asked once", async () => {
  const d = deps({ delayMs: 15 });
  const items = Array.from({ length: 12 }, (_, i) => ({ ...FR, department: String(10 + i), price: 1.8 })); // 12 different places
  const r = (await runCheckOrBasket({ items }, d, {}, TODAY)) as BasketResult;
  assert.equal(r.items.length, 12);
  assert.equal(BASKET_CONCURRENCY, 4);
  assert.ok(d.maxInFlight <= 4 && d.maxInFlight >= 2, `max in flight ${d.maxInFlight}`);
  assert.equal(d.calls.fuel, 12);
  // the same question three times: one lookup, three verdicts (each with its own price)
  const same = deps();
  const s = (await runCheckOrBasket({ items: [{ ...FR, price: 1.7 }, { ...FR, price: 1.8 }, { ...FR, price: 2.4 }] }, same, {}, TODAY)) as BasketResult;
  assert.equal(same.calls.fuel, 1);
  assert.deepEqual(s.items.map((l) => l.result!.verdict), ["within_typical_range", "within_typical_range", "above_typical_range"]);
});

test("MCP: the same tool takes items (category, country and price then are not needed), a single check still needs them, output validates", async () => {
  const specs = buildToolSpecs({ ...LIVE_DEPS, runCategory: deps().runCategory });
  const spec = specs.find((s) => s.name === CHECK_TOOL)!;
  assert.equal(specs.filter((s) => s.name === CHECK_TOOL).length, 1, "no new public tool");
  assert.ok(spec.config.inputSchema.safeParse({ items: [{ ...FR, price: 2.3 }] }).success);
  assert.ok(!spec.config.inputSchema.safeParse({ category: "rent", country: "IE" }).success);
  assert.ok(!spec.config.inputSchema.safeParse({}).success);
  const res = await spec.call({ items: [{ ...FR, price: 2.3 }, { ...FR, price: 1.8 }] });
  assert.ok(!res.isError, JSON.stringify(res));
  assert.ok(spec.config.outputSchema.safeParse(res.structuredContent).success);
  assert.equal((res.structuredContent as any).extra.basket.count, 2);
  assert.match(res.content[0].text, /^Basket of 2: 1 high, 1 typical/);
  const over = await spec.call({ items: Array.from({ length: 21 }, () => ({ ...FR, price: 1 })) });
  assert.equal(over.isError, true);
  assert.match(over.content[0].text, /at most 20/);
  assert.match(spec.config.description, /items \(up to 20 checks\)/);
});

test("premium sources behind a basket are the union of its lines; REST openapi documents items", () => {
  const ids = checkSources({ items: [{ ...FR, price: 1 }, { ...GB, price: 1 }] })!;
  assert.deepEqual(ids.sort(), ["fr-fuel", "gb-hmlr-ppd"]);
  assert.equal(checkSources({ items: [{ ...FR, price: 1 }, { category: "nothing", country: "FR", price: 1 }] }), null);
  const api: any = buildOpenApi("https://example.test");
  const items = api.paths["/api/v1/check"].get.parameters.find((p: any) => p.name === "items");
  assert.ok(items && !items.required);
  assert.ok(api.components.schemas.BasketCheckResult.properties.items);
  assert.ok(api.paths["/api/v1/check"].get.parameters.find((p: any) => p.name === "price").required, "a single check still requires price");
});
