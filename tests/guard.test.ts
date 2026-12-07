// Price guard on the price check (lead developer order, 7 Dec 2026, piece 1). No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAnswer, buildStatisticAnswer } from "../lib/answer";
import type { PriceAnswer } from "../lib/answer";
import { judge, runCheck, splitCheckArgs } from "../lib/check";
import { CATEGORIES, SOURCES } from "../lib/registry";
import { checkResultSchema } from "../lib/schemas";
import { summarise } from "../lib/stats";

const TODAY = new Date("2026-10-14T12:00:00Z");
const base = { category: "home-sales", country: "GB", price: 350000 };

function sales(count = 30): PriceAnswer {
  const prices = Array.from({ length: count }, (_, i) => 300000 + i * 10000);
  return buildAnswer({
    source: SOURCES["gb-hmlr-ppd"],
    query: { country: "GB", town: "Bristol", property_type: "terraced" },
    summary: summarise(prices),
    currency: "GBP",
    unit: "per home",
    period: { from: "2026-04-01", to: "2026-09-30" },
    method: "m",
    describe: (s) => `Median ${s.median}.`,
  });
}

function average(): PriceAnswer {
  return buildStatisticAnswer({
    source: SOURCES["ie-rtb-rents"],
    query: { country: "IE", town: "Dublin" },
    value: 2165,
    measure: "average",
    currency: "EUR",
    unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" },
    reference_period: "2026-Q2",
    method: "m",
    describe: () => "avg",
  });
}

test("no guard option: the answer carries no price_guard", () => {
  const r = judge(sales(), base, TODAY);
  assert.equal(r.answer.extra?.price_guard, undefined);
});

test("guard on records: p75 and p90 ceilings with n, period and source, inside answer.extra", () => {
  const r = judge(sales(), { ...base, guard: true }, TODAY);
  const g = r.answer.extra!.price_guard as any;
  assert.equal(g.status, "ceiling");
  assert.deepEqual(g.ceilings.map((c: any) => c.percentile), [75, 90]);
  assert.equal(g.ceilings[1].value, r.answer.price!.typical_high);
  assert.equal(g.ceilings[0].value, r.answer.extra!.p75);
  assert.ok(g.ceilings[0].value < g.ceilings[1].value);
  assert.equal(g.n, 30);
  assert.equal(g.period.from, "2026-04-01");
  assert.match(g.text, /ceiling a shopper could sign into a mandate/);
  assert.match(g.text, /typical range/);
  // money is formatted like the summaries ("£550,000 per home"), never raw ("550000 GBP per home")
  assert.match(g.text, /£[\d,]+ per home/);
  assert.doesNotMatch(g.text, /\d{5,} GBP/);
  assert.doesNotMatch(g.text, /\bfair\b|guarantee/i);
  assert.ok(checkResultSchema.safeParse(r).success);
  // the top-level result shape is unchanged
  assert.equal("guard" in r, false);
});

test("fewer than 5 records: no ceiling, with the reason", () => {
  const r = judge(sales(4), { ...base, guard: true }, TODAY);
  const g = r.answer.extra!.price_guard as any;
  assert.equal(g.status, "none");
  assert.deepEqual(g.ceilings, []);
  assert.match(g.reason, /no usable evidence|fewer than 5/);
});

test("exactly 5 records is enough", () => {
  const g = judge(sales(5), { ...base, guard: true }, TODAY).answer.extra!.price_guard as any;
  assert.equal(g.status, "ceiling");
});

test("official statistic without a range: says there is no ceiling, invents none", () => {
  const r = judge(average(), { category: "rent", country: "IE", price: 2400, guard: true }, TODAY);
  const g = r.answer.extra!.price_guard as any;
  assert.equal(g.status, "none");
  assert.deepEqual(g.ceilings, []);
  assert.match(g.text, /^No price ceiling/);
  assert.match(g.reason, /one official figure/);
});

test("without p75 in the answer (a copy from the library), only the 90th percentile is offered", () => {
  const a = sales();
  delete a.extra!.p75;
  const g = judge(a, { ...base, guard: true }, TODAY).answer.extra!.price_guard as any;
  assert.deepEqual(g.ceilings.map((c: any) => c.percentile), [90]);
});

test("guard is a check word, not a category parameter; runCheck parses it and rejects nonsense", async () => {
  const { fixed, params } = splitCheckArgs({ category: "home-sales", price: 1, guard: "true", country: "GB" });
  assert.equal(fixed.guard, "true");
  assert.equal("guard" in params, false);
  const deps = { categories: CATEGORIES, runCategory: async () => sales() };
  const ok = await runCheck({ category: "home-sales", country: "GB", town: "Bristol", price: 350000, guard: "true" }, deps, {}, TODAY);
  assert.equal((ok.answer.extra!.price_guard as any).status, "ceiling");
  await assert.rejects(runCheck({ category: "home-sales", country: "GB", town: "Bristol", price: 1, guard: "banana" }, deps), /guard must be/);
});
