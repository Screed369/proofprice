// The plain-sentence price check (lib/question.ts): `question` on the price check. Deterministic, no network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyQuestion, bedroomsOf, findAmounts, parseAmount, parseQuestion, periodHint } from "../lib/question";
import { buildAnswer } from "../lib/answer";
import type { PriceAnswer } from "../lib/answer";
import { runCheck, runCheckOrBasket, CHECK_RESERVED } from "../lib/check";
import type { CheckResult } from "../lib/check";
import { InputError } from "../lib/http";
import { LIVE_DEPS, buildToolSpecs } from "../lib/mcp-tools";
import { CATEGORIES, SOURCES } from "../lib/registry";
import { summarise } from "../lib/stats";

const TODAY = new Date("2026-10-14T12:00:00Z");
const read = (q: string, explicit: Record<string, unknown> = {}) => applyQuestion({ question: q, ...explicit }, CATEGORIES);

// sentence -> what the check receives
const CASES: { q: string; args: Record<string, unknown> }[] = [
  { q: "Is €2,400 a month a good rent for a 2-bed in Dublin?", args: { category: "rent", country: "IE", price: 2400, currency: "EUR", unit: "per month", town: "Dublin", bedrooms: 2 } },
  { q: "I was quoted £350,000 for a terraced house in Bristol", args: { category: "home-sales", country: "GB", price: 350000, currency: "GBP", town: "Bristol", property_type: "terraced" } },
  { q: "Is 1.85 euros a litre for diesel in Spain fair?", args: { category: "fuel", country: "ES", price: 1.85, currency: "EUR", unit: "per litre", fuel: "diesel" } },
  { q: "Is £1,650 pcm fair for a 1 bed flat to rent in Manchester?", args: { category: "rent", country: "GB", price: 1650, currency: "GBP", unit: "per month", town: "Manchester", bedrooms: 1, property_type: "apartment" } },
  { q: "Is 4.2% a good mortgage rate in Ireland?", args: { category: "loan-rates", country: "IE", price: 4.2 } },
  { q: "I'm buying a house in Cork for €420k, is that typical?", args: { category: "home-sales", country: "IE", price: 420000, currency: "EUR", town: "Cork", property_type: "house" } },
  { q: "Is $3,100 a month a fair rent for a 2 bedroom in Seattle?", args: { category: "rent", country: "US", price: 3100, currency: "USD", unit: "per month", town: "Seattle", bedrooms: 2 } },
  { q: "Is 1.859 EUR per litre for petrol in France ok?", args: { category: "fuel", country: "FR", price: 1.859, currency: "EUR", unit: "per litre", fuel: "petrol95" } },
  { q: "¿Es €1.200 al mes un buen alquiler para 2 habitaciones en Madrid?", args: { category: "rent", country: "ES", price: 1200, currency: "EUR", unit: "per month", town: "Madrid", bedrooms: 2 } },
  { q: "Un loyer de 1 450 € par mois pour un appartement à Paris, c'est correct ?", args: { category: "rent", country: "FR", price: 1450, currency: "EUR", unit: "per month", town: "Paris", property_type: "apartment" } },
  { q: "Is 1.95 a litre fair for gasolio in Italy?", args: { category: "fuel", country: "IT", price: 1.95, unit: "per litre", fuel: "diesel" } },
  { q: "Is A$2,100 a month fair rent for a studio in Sydney?", args: { category: "rent", country: "AU", price: 2100, currency: "AUD", unit: "per month", bedrooms: 0 } },
  { q: "Is 12.50 CHF per week for rent in Zurich a fair rent?", args: { category: "rent", country: "CH", price: 12.5, currency: "CHF", unit: "per week", town: "Zürich" } },
];

test("sentences are read into category, country, price, currency, unit and place", () => {
  for (const c of CASES) {
    const { args, understood } = read(c.q);
    for (const [k, v] of Object.entries(c.args)) assert.deepEqual(args[k], v, `${c.q}\n  ${k}: ${JSON.stringify(args[k])} should be ${JSON.stringify(v)} (args ${JSON.stringify(args)})`);
    assert.equal("question" in args, false, "question is not passed on as a parameter");
    assert.equal(understood.category, c.args.category);
    assert.equal(understood.country, c.args.country);
    assert.equal(understood.price, c.args.price);
    assert.ok(understood.filled.includes("category") && understood.filled.includes("price") && understood.filled.includes("country"), c.q);
  }
  assert.ok(CASES.length >= 10);
});

test("what was read is echoed: filled fields, hints, the words that decided, and what was left out", () => {
  const { understood } = read("Is €2,400 a month a good rent for a 2-bed in Dublin?");
  assert.deepEqual(understood.hints, { town: "Dublin", bedrooms: 2 });
  assert.deepEqual(understood.matched, { category: "rent", country: "Dublin" });
  assert.deepEqual(understood.filled, ["category", "price", "currency", "unit", "country", "town", "bedrooms"]);
  assert.deepEqual(understood.explicit, []);
  // a place a source for that country does not accept is read but not used, and said so
  const it = read("Affitto di 900 euro al mese a Milano per un bilocale, è giusto?");
  assert.equal(it.args.country, "IT");
  assert.ok(it.understood.ignored.some((i) => i.field === "town" && i.value === "Milano"));
  assert.equal("town" in it.args, false);
});

test("explicit fields always win; the sentence fills only the gaps", () => {
  const r = read("Is €2,400 a month a good rent for a 2-bed in Dublin?", { country: "GB", town: "Leeds", price: 1900, bedrooms: 3, currency: "GBP" });
  assert.equal(r.args.country, "GB");
  assert.equal(r.args.town, "Leeds");
  assert.equal(r.args.price, 1900);
  assert.equal(r.args.bedrooms, 3);
  assert.equal(r.args.currency, "GBP");
  assert.equal(r.args.category, "rent", "the sentence still fills the category the caller left out");
  assert.equal(r.args.unit, "per month");
  assert.deepEqual([...r.understood.explicit].sort(), ["bedrooms", "country", "currency", "price", "town"]);
  assert.equal(r.understood.price, 1900);
  assert.equal(r.understood.town, "Leeds");
  // an explicit category that differs from the sentence's: its hints are not applied to the wrong category
  const c = read("Is €2,400 a month a good rent for a 2-bed in Dublin?", { category: "home-sales" });
  assert.equal(c.args.category, "home-sales");
  assert.equal("bedrooms" in c.args, false);
});

test("a sentence that cannot be read names exactly the fields to send", () => {
  const msg = (q: string, explicit: Record<string, unknown> = {}) => {
    try {
      read(q, explicit);
    } catch (e) {
      assert.ok(e instanceof InputError);
      return (e as Error).message;
    }
    return assert.fail(`should not be readable: ${q}`);
  };
  const none = msg("Is 2400 a good price?");
  assert.match(none, /category \(/);
  assert.match(none, /country \(/);
  assert.doesNotMatch(none, /price \(/, "2400 is the only number, so the price is known");
  const flat = msg("Is a nice flat in Bristol £300,000?");
  assert.match(flat, /^Could not work out one field/);
  assert.match(flat, /category \(it names a flat but not whether the price is a rent or a purchase; one of rent, home-sales, fuel, loan-rates\)/);
  assert.doesNotMatch(flat, /country|price \(/, "Bristol gives GB and £300,000 gives the price");
  const euro = msg("Is €1,500 a month a good rent?");
  assert.match(euro, /country \(/, "a euro does not say which country");
  assert.doesNotMatch(euro, /category|price \(/);
  const two = msg("Is a rent of €1,500 or €1,800 in Dublin fair?");
  assert.match(two, /price \(it holds more than one price \(1500, 1800\)\)/);
  assert.match(msg("Is diesel at 1.85 EUR a litre fair?"), /country \(/);
  assert.match(msg("Is a 2-bed in Dublin fair?"), /category \(/);
  assert.match(msg("x".repeat(700)), /question is too long/);
  // the caller's own fields fill the gaps the sentence leaves
  const ok = read("Is that price typical?", { category: "rent", country: "IE", price: 2400, town: "Dublin" });
  assert.equal(ok.args.price, 2400);
  assert.deepEqual(ok.understood.filled, []);
});

test("the amount reader: separators, k and m, currency before or after, percent", () => {
  assert.equal(parseAmount("2,400"), 2400);
  assert.equal(parseAmount("2.400"), 2400);
  assert.equal(parseAmount("1.95"), 1.95);
  assert.equal(parseAmount("1,95"), 1.95);
  assert.equal(parseAmount("1.234,56"), 1234.56);
  assert.equal(parseAmount("1,234,567"), 1234567);
  assert.deepEqual(findAmounts("EUR 350k").map((a) => [a.value, a.currency]), [[350000, "EUR"]]);
  assert.deepEqual(findAmounts("2400 GBP").map((a) => [a.value, a.currency]), [[2400, "GBP"]]);
  assert.deepEqual(findAmounts("1.2m dollars").map((a) => [a.value, a.currency, a.dollar]), [[1200000, "USD", true]]);
  assert.deepEqual(findAmounts("a rate of 3.9%").map((a) => [a.value, a.percent]), [[3.9, true]]);
  assert.equal(periodHint("per week"), "per week");
  assert.equal(periodHint("al mes"), "per month");
  assert.equal(periodHint("a litre"), "per litre");
  assert.equal(periodHint("nothing here"), null);
  assert.equal(bedroomsOf("a three bed house"), 3);
  assert.equal(bedroomsOf("2 habitaciones"), 2);
  assert.equal(bedroomsOf("a studio"), 0);
  assert.equal(bedroomsOf("a house"), null);
});

test("a bare $ is the local dollar of the country; a bare euro does not decide a country; a lower-case place word is not a place", () => {
  assert.equal(parseQuestion("Is $2,000 a month rent in Toronto fair?").currency, "CAD");
  assert.equal(parseQuestion("Is $2,000 a month rent in Toronto fair?").country, "CA");
  assert.equal(parseQuestion("Is €1,000 a month rent fair?").country, null);
  assert.equal(parseQuestion("Is a nice flat to rent for £900 pcm fair?").country, "GB", "nice is not Nice");
  assert.equal(parseQuestion("Is a nice flat to rent for £900 pcm fair?").town, null);
  assert.equal(parseQuestion("Rent of £900 pcm in Hackney?").town, "Hackney");
});

// ---------- through the check ----------

function rentEvidence(): PriceAnswer {
  const prices = Array.from({ length: 30 }, (_, i) => 2000 + i * 20);
  return buildAnswer({
    source: SOURCES["ie-rtb-rents"], query: { country: "IE", town: "Dublin" }, summary: summarise(prices), currency: "EUR", unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" }, method: "m", describe: (s) => `Median ${s.median}.`,
  });
}
const EVIDENCE = rentEvidence();
const seen: Record<string, unknown>[] = [];
const deps: any = {
  categories: CATEGORIES,
  runCategory: async (_cat: unknown, params: Record<string, unknown>) => {
    seen.push(params);
    return EVIDENCE;
  },
};

test("the check runs the sentence like the same check with fields, and says what it understood in extra.understood", async () => {
  const sentence = (await runCheck({ question: "Is €2,400 a month a good rent for a 2-bed in Dublin?" }, deps, {}, TODAY)) as CheckResult;
  const fields = await runCheck({ category: "rent", country: "IE", town: "Dublin", bedrooms: 2, price: 2400, currency: "EUR", unit: "per month" }, deps, {}, TODAY);
  const { extra, ...rest } = sentence;
  assert.deepEqual(rest, fields);
  assert.equal(extra!.understood.category, "rent");
  assert.equal(extra!.understood.country, "IE");
  assert.equal(extra!.understood.price, 2400);
  assert.deepEqual(extra!.understood.hints, { town: "Dublin", bedrooms: 2 });
  assert.deepEqual(seen.at(-2), { country: "IE", town: "Dublin", bedrooms: 2 }, "the evidence is asked for the place and size in the sentence");
  assert.equal(sentence.verdict, fields.verdict);
  assert.equal("extra" in fields, false, "a check without a question has no extra block");
});

test("through the MCP tool: question alone passes the input rule, the answer validates against the output schema, and a bad sentence is an error naming fields", async () => {
  const spec = buildToolSpecs({ ...LIVE_DEPS, runCategory: deps.runCategory }).find((s) => s.name === "pricepaid_check_price")!;
  assert.ok(spec.config.inputSchema.safeParse({ question: "Is €2,400 a month a good rent for a 2-bed in Dublin?" }).success);
  assert.ok(!spec.config.inputSchema.safeParse({}).success);
  const ok = await spec.call({ question: "Is €2,400 a month a good rent for a 2-bed in Dublin?" });
  assert.ok(!ok.isError, JSON.stringify(ok.content));
  assert.ok(spec.config.outputSchema.safeParse(ok.structuredContent).success);
  assert.equal((ok.structuredContent as any).extra.understood.country, "IE");
  const bad = await spec.call({ question: "Is that a good price?" });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /category \(/);
  assert.match(spec.config.description, /question, one plain sentence/);
});

test("question is a reserved check word (not a category parameter) and cannot be mixed with items", async () => {
  assert.ok(CHECK_RESERVED.includes("question"));
  await assert.rejects(runCheckOrBasket({ items: [{ category: "rent", country: "IE", price: 1 }], question: "Is €2,400 a month rent in Dublin fair?" }, deps, {}, TODAY), /question is for a single check/);
  // a question inside a basket line works like a single check
  const r: any = await runCheckOrBasket({ items: [{ question: "Is €2,400 a month a good rent for a 2-bed in Dublin?" }, { question: "Is that fair?" }] }, deps, {}, TODAY);
  assert.equal(r.items[0].status, "ok");
  assert.equal(r.items[0].result.extra.understood.town, "Dublin");
  assert.equal(r.items[1].status, "error");
  assert.match(r.items[1].error, /category \(/);
});
