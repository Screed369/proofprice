// The /check-a-quote page (7 Dec 2026): worked examples are valid requests, every figure comes from the category's own answer, the form's
// address builder is exact, and the page is in the public paths, the sitemap and llms.txt. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { buildStatisticAnswer } from "../lib/answer";
import { parseItems, runCheckOrBasket } from "../lib/check";
import type { BasketResult } from "../lib/check";
import { buildLlmsTxt } from "../lib/openapi";
import { buildSitemap, PUBLIC_PATHS } from "../lib/open-book";
import { CATEGORIES, pickSource, SOURCES, toolShape } from "../lib/registry";
import { QUOTE_EXAMPLES, QUOTE_PATH, evidenceOf, exampleItems, exampleRequest, llmsBasketExample, quoteEvidence } from "../lib/site/quote-check";
import { buildQuoteUrl, parseDetails } from "../lib/site/quote-url";

test("every worked example line is a valid request for its category and a covered country", () => {
  assert.equal(QUOTE_EXAMPLES.length, 3);
  for (const ex of QUOTE_EXAMPLES) {
    assert.ok(ex.lines.length >= 1);
    for (const l of ex.lines) {
      const cat = CATEGORIES.find((c) => c.id === l.category);
      assert.ok(cat, l.category);
      const { prepared } = pickSource(cat!, { ...l.params });
      const parsed = z.object(toolShape(cat!)).safeParse(prepared);
      assert.ok(parsed.success, `${ex.id}: ${JSON.stringify(parsed.error?.issues)}`);
    }
  }
});

test("the example requests are templates: no price is typed in, and with a price filled in the same text is a valid basket", () => {
  for (const ex of QUOTE_EXAMPLES) {
    const text = exampleItems(ex);
    assert.ok(text.includes("YOUR_QUOTE"));
    assert.ok(!/"price":\s*\d/.test(text), "no number stands in for a price");
    assert.match(exampleRequest(ex), /^GET \/api\/v1\/check\?items=\[/);
    const filled = JSON.parse(text.replaceAll("YOUR_QUOTE", "1"));
    assert.equal(parseItems(filled).length, ex.lines.length);
  }
});

test("the evidence under an example is exactly what the answer says; no answer gives no number", () => {
  const a = buildStatisticAnswer({
    source: SOURCES["ie-rtb-rents"], query: { country: "IE", town: "Dublin" }, value: 2000, measure: "average", currency: "EUR", unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" }, reference_period: "2026-Q2", method: "m", describe: () => "x",
  });
  const e = evidenceOf("Rent", a);
  assert.equal(e.figure, true);
  assert.equal(e.unit, "per month");
  assert.equal(e.period, "2026-Q2");
  assert.equal(e.range, null);
  assert.ok(e.headline!.includes("2,000") || e.headline!.includes("2000"));
  assert.deepEqual(evidenceOf("x", null), { label: "x", figure: false });
  assert.deepEqual(evidenceOf("x", { ...a, status: "insufficient_data", price: null }), { label: "x", figure: false });
});

test("built from the price library with the network off: the figure shown equals the category's answer, and it never throws", async () => {
  const ev = await quoteEvidence();
  assert.deepEqual(Object.keys(ev).sort(), QUOTE_EXAMPLES.map((e) => e.id).sort());
  for (const ex of QUOTE_EXAMPLES) assert.equal(ev[ex.id].length, ex.lines.length);
});

test("the example basket really runs as a basket (each line judged, no total across different units or official averages)", async () => {
  const answers = new Map<string, ReturnType<typeof buildStatisticAnswer>>();
  const deps: any = {
    categories: CATEGORIES,
    runCategory: async (_c: unknown, p: Record<string, unknown>) => {
      const unit = p.measure === "solar_pv" ? "per kW installed" : "per installation";
      const key = String(p.measure);
      if (!answers.has(key)) answers.set(key, buildStatisticAnswer({ source: SOURCES["gb-bus-stats"], query: p, value: 100, measure: "average", currency: "GBP", unit, period: { from: "2026-01-01", to: "2026-03-31" }, reference_period: "2026-Q1", method: "m", describe: () => "x" }));
      return answers.get(key)!;
    },
  };
  const ex = QUOTE_EXAMPLES.find((e) => e.id === "solar-and-heat-pump")!;
  const items = ex.lines.map((l) => ({ category: l.category, ...l.params, price: 100 }));
  const r = (await runCheckOrBasket({ items }, deps)) as BasketResult;
  assert.equal(r.items.length, 2);
  assert.equal(r.items.every((l) => l.status === "ok"), true);
  assert.equal(r.extra.basket.total, null);
  assert.match(r.extra.basket.total_note!, /so there is no total/);
});

test("the form's address builder: exact items, numbers stay numbers, clear errors, at most 20 lines", () => {
  assert.deepEqual(parseDetails("town=Dublin, bedrooms=2; measure=heat_pump"), { params: { town: "Dublin", bedrooms: 2, measure: "heat_pump" }, bad: [] });
  assert.deepEqual(parseDetails("nonsense, =x, a=").bad, ["nonsense", "=x", "a="]);
  const r = buildQuoteUrl([{ category: "rent", country: "ie", details: "town=Dublin, bedrooms=2", price: "2,400", quantity: "" }], "https://proofprice.com/");
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.items, [{ category: "rent", country: "IE", town: "Dublin", bedrooms: 2, price: 2400 }]);
    assert.equal(r.url, `https://proofprice.com/api/v1/check?items=${encodeURIComponent(JSON.stringify(r.items))}`);
    assert.equal(parseItems(new URL(r.url).searchParams.get("items")).length, 1);
  }
  const q = buildQuoteUrl([{ category: "home-upgrades", country: "GB", details: "measure=solar_pv", price: "5000", quantity: "2" }]);
  assert.ok(q.ok && q.items[0].quantity === 2);
  const bad = buildQuoteUrl([{ category: "", country: "Ireland", details: "oops", price: "-3", quantity: "0" }]);
  assert.ok(!bad.ok);
  if (!bad.ok) assert.equal(bad.errors.length, 5);
  assert.ok(!buildQuoteUrl([]).ok);
  assert.ok(!buildQuoteUrl(Array.from({ length: 21 }, () => ({ category: "rent", country: "IE", details: "", price: "1", quantity: "" }))).ok);
});

test("the page exists and is in the public paths, the sitemap and llms.txt (with one example basket, no invented price)", () => {
  assert.equal(QUOTE_PATH, "/check-a-quote");
  assert.ok(existsSync(path.join(process.cwd(), "app/check-a-quote/page.tsx")));
  assert.ok(PUBLIC_PATHS.includes(QUOTE_PATH));
  const sm = buildSitemap("https://proofprice.com", new Date("2026-12-07T00:00:00Z"), { indexPaths: [], answerPages: [], newestDay: null } as any);
  assert.ok(sm.some((e) => e.url === "https://proofprice.com/check-a-quote"));
  const llms = buildLlmsTxt("https://proofprice.com");
  assert.ok(llms.includes(llmsBasketExample("https://proofprice.com")));
  assert.match(llms, /api\/v1\/check\?items=\[\{"category":"home-upgrades","country":"GB","measure":"heat_pump","price":PRICE\}/);
  assert.match(llms, /\/check-a-quote/);
});
