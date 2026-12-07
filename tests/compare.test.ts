// The moving-cost compare option of the price check (7 Dec 2026): `compare` on the same tool. No network: answers are built from
// fixtures (figures here exist only inside the test and are never shown anywhere).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStatisticAnswer } from "../lib/answer";
import type { PriceAnswer } from "../lib/answer";
import { checkInputRule, runCheckOrBasket } from "../lib/check";
import { compareSides, hasCompare, isCompareResult, parseCompare, runCompare } from "../lib/compare";
import type { CompareResult } from "../lib/compare";
import { SourceError, InputError } from "../lib/http";
import { buildToolSpecs } from "../lib/mcp-tools";
import { buildOpenApi } from "../lib/openapi";
import { CATEGORIES, SOURCES } from "../lib/registry";
import { compareCheckResultSchema } from "../lib/schemas";
import { slimCheckSchema } from "../lib/mcp-slim";
import { checkSources } from "../lib/premium-sources";
import { checkDemandKinds } from "../lib/usage";

function rentOf(source: string, country: string, town: string, value: number, currency: string, unit = "per month"): PriceAnswer {
  return buildStatisticAnswer({
    source: SOURCES[source], query: { country, town }, value, measure: "average", currency, unit,
    period: { from: "2026-04-01", to: "2026-06-30" }, reference_period: "2026-Q2", method: "m", describe: () => "Average rent.",
  });
}

const DUBLIN = rentOf("ie-rtb-rents", "IE", "Dublin", 2000, "EUR");
const MADRID = rentOf("es-cat-rents", "ES", "Madrid", 1500, "EUR");
const LONDON = rentOf("gb-ons-rents", "GB", "London", 2000, "GBP");

/** Answers by "<category>:<country>"; a missing entry throws a source outage. */
function deps(table: Record<string, PriceAnswer | Error>) {
  const seen: { cat: string; params: Record<string, unknown> }[] = [];
  return {
    seen,
    categories: CATEGORIES,
    runCategory: async (cat: { id: string }, params: Record<string, unknown>) => {
      seen.push({ cat: cat.id, params });
      const hit = table[`${cat.id}:${params.country}`];
      if (!hit) throw new SourceError("The official source timed out");
      if (hit instanceof Error) throw hit;
      return hit;
    },
  } as any;
}

const IE_ES = { from: { country: "IE", town: "Dublin" }, to: { country: "ES", town: "Madrid" }, categories: ["rent"] };

test("Dublin vs Madrid rent, both EUR per month: both answers side by side and the percentage difference", async () => {
  const d = deps({ "rent:IE": DUBLIN, "rent:ES": MADRID });
  const r = (await runCheckOrBasket({ compare: IE_ES }, d)) as CompareResult;
  assert.ok(isCompareResult(r));
  assert.deepEqual(Object.keys(r).sort(), ["extra", "notice", "summary"], "no new top-level fields");
  const line = r.extra.compare.categories[0];
  assert.equal(line.category, "rent");
  assert.equal(line.from.answer, DUBLIN);
  assert.equal(line.to.answer, MADRID);
  assert.equal(line.difference!.percent, -25); // (1500 - 2000) / 2000
  assert.equal(line.difference!.currency, "EUR");
  assert.equal(line.reason, null);
  assert.match(line.difference!.text, /^Madrid, ES is 25% lower than Dublin, IE/);
  assert.match(r.summary, /rent -25%/);
  assert.ok(compareCheckResultSchema.safeParse(r).success, JSON.stringify(compareCheckResultSchema.safeParse(r).error?.issues));
  assert.ok(slimCheckSchema.safeParse(r).success);
});

test("London vs Dublin rent, GBP against EUR: both answers, no percentage, and the plain reason", async () => {
  const d = deps({ "rent:GB": LONDON, "rent:IE": DUBLIN });
  const r = await runCompare({ compare: { from: { country: "GB", town: "London" }, to: { country: "IE", town: "Dublin" }, categories: ["rent"] } }, d);
  const line = r.extra.compare.categories[0];
  assert.equal(line.difference, null);
  assert.equal(line.from.answer, LONDON);
  assert.equal(line.to.answer, DUBLIN);
  assert.match(line.reason!, /London, GB is in GBP and Dublin, IE is in EUR\. ProofPrice never converts currencies\./);
  assert.match(r.summary, /rent no percentage/);
});

test("different units give no percentage either, with the units named", () => {
  const side = (p: string, a: PriceAnswer) => ({ place: p, status: a.status, answer: a });
  const weekly = rentOf("ie-rtb-rents", "IE", "Dublin", 460, "EUR", "per week");
  const r = compareSides(side("A", weekly), side("B", MADRID));
  assert.equal(r.difference, null);
  assert.match(r.reason!, /A is priced per week and B per month\. ProofPrice does not convert between units\./);
});

test("missing data on one side: the other side's answer is still returned, the line says why there is no percentage", async () => {
  const d = deps({ "rent:IE": DUBLIN }); // Madrid's source is down
  const r = await runCompare({ compare: IE_ES }, d);
  const line = r.extra.compare.categories[0];
  assert.equal(line.to.status, "error");
  assert.match(line.to.error!, /timed out/);
  assert.equal(line.from.answer, DUBLIN);
  assert.equal(line.difference, null);
  assert.match(line.reason!, /^No percentage difference: no usable answer for Madrid, ES: /);
  // a country the category does not cover is a plain per-side message, not a failure of the whole compare
  const r2 = await runCompare({ compare: { from: { country: "IE", town: "Dublin" }, to: { country: "BR", town: "Rio" }, categories: ["rent"] } }, deps({ "rent:IE": DUBLIN }));
  assert.equal(r2.extra.compare.categories[0].to.status, "error");
  assert.match(r2.extra.compare.categories[0].to.error!, /available for/);
  assert.equal(r2.extra.compare.categories[0].from.status, "ok");
});

test("default categories are rent, home-sales and fuel; fuel defaults to petrol95 and says so; bedrooms and property_type pass through only where they exist", async () => {
  const d = deps({ "rent:IE": DUBLIN, "rent:ES": MADRID });
  const r = await runCompare({ compare: { from: { country: "IE", town: "Dublin" }, to: { country: "ES", town: "Madrid" }, bedrooms: 2, property_type: "apartment" } }, d);
  assert.deepEqual(r.extra.compare.categories.map((l) => l.category), ["rent", "home-sales", "fuel"]);
  const rent = d.seen.find((s: any) => s.cat === "rent" && s.params.country === "IE");
  assert.equal(rent.params.bedrooms, 2);
  assert.equal(rent.params.property_type, "apartment");
  const fuel = d.seen.find((s: any) => s.cat === "fuel");
  assert.equal(fuel.params.fuel, "petrol95");
  assert.equal(fuel.params.bedrooms, undefined, "a field that is not the category's own parameter is not sent to it");
  assert.ok(r.extra.compare.notes.some((n) => /petrol95/.test(n)));
  // a fuel given in compare wins over the default
  const d2 = deps({});
  const r2 = await runCompare({ compare: { from: { country: "FR", town: "Lyon" }, to: { country: "ES", town: "Madrid" }, categories: ["fuel"], fuel: "diesel" } }, d2);
  assert.equal(d2.seen[0].params.fuel, "diesel");
  assert.equal(r2.extra.compare.notes.length, 0);
});

test("clear input errors", async () => {
  const bad = (compare: unknown, extra: Record<string, unknown> = {}) => parseCompare({ compare, ...extra }, CATEGORIES);
  assert.throws(() => bad("not json"), (e: any) => e instanceof InputError && /compare must be a JSON object/.test(e.message));
  assert.throws(() => bad([]), /compare must be an object/);
  assert.throws(() => bad({ to: { country: "ES" } }), /compare\.from is required/);
  assert.throws(() => bad({ from: { country: "IE" } }), /compare\.to is required/);
  assert.throws(() => bad({ from: { town: "Dublin" }, to: { country: "ES" } }), /compare\.from\.country is required/);
  assert.throws(() => bad({ from: { country: "ZZZ" }, to: { country: "ES" } }), /compare\.from\.country "ZZZ" is not a country code/);
  assert.throws(() => bad({ from: { country: "IE" }, to: { country: "IE" } }), /same place/);
  assert.throws(() => bad({ ...IE_ES, categories: ["rent", "cheese"] }), /"cheese", which is not a category/);
  assert.throws(() => bad({ ...IE_ES, categories: [] }), /list of category names/);
  assert.throws(() => bad({ ...IE_ES, categories: ["rent", "home-sales", "fuel", "car", "land", "hotel", "energy"] }), /at most 6/);
  assert.throws(() => bad({ from: { country: "IE", tow: "Dublin" }, to: { country: "ES" } }), /compare\.from\.tow is not a parameter of/);
  assert.throws(() => bad(IE_ES, { price: 100 }), /either compare .* or a single check with price, not both/);
  assert.throws(() => bad(IE_ES, { items: "[]" }), /not both/);
  assert.throws(() => bad(IE_ES, { question: "is 2400 ok" }), /not both/);
  await assert.rejects(() => runCheckOrBasket({ compare: { from: { country: "IE" } } }, deps({})), InputError);
  // a JSON string (REST query) works the same as an object
  assert.equal(parseCompare({ compare: JSON.stringify(IE_ES) }, CATEGORIES).categories[0].id, "rent");
});

test("the option is on the existing tool: no new tool name, price not needed, premium sources and demand count work, openapi lists it", () => {
  const specs = buildToolSpecs();
  assert.equal(specs.filter((s) => /compare/i.test(s.name)).length, 0);
  assert.ok(hasCompare({ compare: IE_ES }) && !hasCompare({ compare: "" }) && !hasCompare({}));
  assert.equal(checkInputRule({ compare: IE_ES }), true);
  assert.equal(checkInputRule({ compare: undefined }), false);
  const ids = checkSources({ compare: IE_ES });
  assert.deepEqual(ids?.slice().sort(), ["es-cat-rents", "ie-rtb-rents"]);
  assert.equal(checkSources({ compare: { from: { country: "IE" } } }), null);
  assert.deepEqual(checkDemandKinds({ compare: IE_ES }), ["compare"]);
  assert.deepEqual(checkDemandKinds({ compare: "" }), []);
  assert.ok((buildOpenApi() as any).paths["/api/v1/check"].get.parameters.some((p: any) => p.name === "compare"));
  assert.ok((buildOpenApi() as any).components.schemas.CompareCheckResult);
});
