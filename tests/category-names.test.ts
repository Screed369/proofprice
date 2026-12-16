// Forgiving category names (lib/category-names.ts): agents guess the category in their own words. The top row of top_unanswered on
// 16 Dec 2026 was pricepaid_check_price "unsupported": guesses such as "grocery", "electricity" or "home_sales" that failed outright.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AMBIGUOUS_CATEGORY_WORDS, CATEGORY_WORDS, categoryKey, findCategory } from "../lib/category-names";
import { resolveCategory, runCheck } from "../lib/check";
import { applyQuestion } from "../lib/question";
import { InputError } from "../lib/http";
import { statusOfError } from "../lib/usage";
import { CATEGORIES } from "../lib/registry";

const id = (raw: unknown) => findCategory(CATEGORIES, raw).category?.id ?? null;

test("every exact id, REST path and tool name still resolves to its own category", () => {
  for (const c of CATEGORIES) {
    assert.equal(id(c.id), c.id);
    assert.equal(id(c.restPath), c.id);
    assert.equal(id(c.tool), c.id);
    assert.equal(id(`/api/v1/${c.restPath}`), c.id);
    assert.equal(id(c.tool.toUpperCase()), c.id);
  }
});

test("no two categories share a name, plural form or everyday word, so nothing is ever read two ways", () => {
  const seen = new Map<string, string>();
  const add = (k: string, owner: string) => {
    const prev = seen.get(k);
    assert.ok(prev === undefined || prev === owner, `"${k}" names both ${prev} and ${owner}`);
    seen.set(k, owner);
  };
  for (const c of CATEGORIES) for (const n of [c.id, c.restPath, c.tool]) add(categoryKey(n), c.id);
  for (const [owner, words] of Object.entries(CATEGORY_WORDS)) {
    assert.ok(CATEGORIES.some((c) => c.id === owner), `CATEGORY_WORDS names ${owner}, which is not a category`);
    for (const w of words) {
      add(w, owner);
      assert.ok(!(w in AMBIGUOUS_CATEGORY_WORDS), `"${w}" is both a word and an ambiguous word`);
    }
  }
  for (const [w, { ids }] of Object.entries(AMBIGUOUS_CATEGORY_WORDS)) {
    for (const i of ids) assert.ok(CATEGORIES.some((c) => c.id === i), `AMBIGUOUS_CATEGORY_WORDS.${w} names ${i}, which is not a category`);
  }
});

test("the spellings agents really send: underscores, spaces, singular or plural, tool name without its prefix", () => {
  const cases: [string, string][] = [
    ["home_sales", "home-sales"],
    ["Home Sales", "home-sales"],
    ["grocery", "groceries"],
    ["medicine", "medicines"],
    ["hotel", "hotels"],
    ["wage", "wages"],
    ["flight", "flights"],
    ["airfare", "flights"],
    ["fuel_prices_now", "fuel"],
    ["rent_prices", "rent"],
    ["loan_rates", "loan-rates"],
    ["/api/v1/home-sales/", "home-sales"],
  ];
  for (const [raw, want] of cases) assert.equal(id(raw), want, raw);
});

test("plain everyday words read as the one category they plainly mean", () => {
  const cases: [string, string][] = [
    ["petrol", "fuel"],
    ["gasoline", "fuel"],
    ["diesel", "fuel"],
    ["electricity", "energy"],
    ["rental", "rent"],
    ["house_prices", "home-sales"],
    ["real estate", "home-sales"],
    ["drugs", "medicines"],
    ["salary", "wages"],
    ["mortgage", "loan-rates"],
    ["car", "cars"],
    ["food", "groceries"],
  ];
  for (const [raw, want] of cases) assert.equal(id(raw), want, raw);
});

test("a word with two meanings is never guessed: the error names both choices", () => {
  for (const [word, choices] of [["gas", ["fuel", "energy"]], ["housing", ["rent", "home-sales"]]] as const) {
    const r = findCategory(CATEGORIES, word);
    assert.equal(r.category, null);
    assert.deepEqual(r.category ? [] : r.choices.map((c) => c.id), choices);
    assert.throws(
      () => resolveCategory(CATEGORIES, word),
      (e: any) => e instanceof InputError && e.message.startsWith(`category "${word}" could mean ${choices[0]} or ${choices[1]}`) && /category is required: one of/.test(e.message),
    );
  }
});

test("an unknown or missing category still fails the old way, and still counts as unsupported in the usage report", () => {
  assert.throws(() => resolveCategory(CATEGORIES, "electronics"), (e: any) => /^category "electronics" is not one ProofPrice knows\. category is required: one of /.test(e.message));
  assert.throws(() => resolveCategory(CATEGORIES, ""), (e: any) => /^category is required: one of /.test(e.message));
  assert.throws(() => resolveCategory(CATEGORIES, undefined), (e: any) => /^category is required: one of /.test(e.message));
  for (const raw of ["electronics", "gas", ""]) {
    try {
      resolveCategory(CATEGORIES, raw);
      assert.fail("should throw");
    } catch (e) {
      assert.equal(statusOfError(e), "unsupported");
    }
  }
});

test("runCheck answers with the real category id when the caller used an everyday word", async () => {
  const answer: any = { status: "ok" };
  let ran = "";
  const deps = { categories: CATEGORIES, runCategory: async (cat: any) => ((ran = cat.id), answer) };
  await runCheck({ category: "petrol", country: "FR", department: "69", fuel: "diesel", price: 1.9 }, deps as any).catch(() => null);
  assert.equal(ran, "fuel");
});

test("a plain-sentence question with a guessed category word uses that category", () => {
  const r = applyQuestion({ question: "Is EUR 2,400 a month typical for a 2-bed in Dublin?", category: "rental" }, CATEGORIES);
  assert.equal(r.understood.category, "rent");
});
