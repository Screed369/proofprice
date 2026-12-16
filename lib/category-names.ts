// Forgiving category names for pricepaid_check_price, /api/v1/check and compare.categories.
// Agents guess the category in their own words ("grocery", "electricity", "home_sales", "petrol", "medicine"). Until 16 Dec 2026 every
// such guess failed with "category is required" and was counted as unsupported demand, the top row of top_unanswered in /api/v1/usage.
// This reads the common spellings and everyday words as the category they plainly mean. Nothing public is renamed: the ids, REST paths
// and tool names work exactly as before, and the answer names the category it used (input.category).
// A word that could mean two categories ("gas", "housing") is never guessed: the error names both, so the agent can pick.

import type { CategoryPlugin } from "./plugin";

/** Everyday words for a category. Only used when the target id is a real category; checked after exact names and plural forms. */
export const CATEGORY_WORDS: Record<string, string[]> = {
  fuel: ["petrol", "gasoline", "diesel", "fuel-price", "fuel-prices", "fuel-prices-now", "pump-price", "pump-prices", "lpg"],
  energy: ["electricity", "electric", "electricity-price", "electricity-prices", "power-bill", "energy-bill", "energy-bills", "energy-price", "energy-prices", "natural-gas", "gas-and-electricity"],
  rent: ["rental", "rentals", "rents", "renting", "rent-price", "rent-prices", "rental-price", "rental-prices", "letting", "lettings"],
  "home-sales": ["home-sale", "house-sale", "house-sales", "house-price", "house-prices", "home-price", "home-prices", "property-price", "property-prices", "housing-prices", "real-estate", "property-sales"],
  groceries: ["grocery", "grocery-prices", "food", "food-prices", "supermarket"],
  medicines: ["medicine-prices", "drug", "drugs", "drug-prices", "medication", "medications", "prescription", "prescriptions", "pharmacy"],
  wages: ["wage", "salary", "salaries"],
  flights: ["flight", "airfare", "air-fare", "air-fares", "flight-prices"],
  hotels: ["hotel", "hotel-prices", "accommodation"],
  "loan-rates": ["loan", "loans", "loan-rate", "mortgage", "mortgages", "mortgage-rate", "mortgage-rates", "interest-rate", "interest-rates"],
  cars: ["car", "car-prices", "used-cars", "used-car", "vehicle", "vehicles"],
  childcare: ["child-care", "daycare", "day-care", "nursery"],
  tuition: ["tuition-fees", "school-fees", "university-fees"],
};

/** Words that could mean more than one category: never guessed, the error names the choices. */
export const AMBIGUOUS_CATEGORY_WORDS: Record<string, { ids: string[]; why: string }> = {
  gas: { ids: ["fuel", "energy"], why: "fuel is pump prices (petrol, diesel, LPG); energy is household gas and electricity bills" },
  housing: { ids: ["rent", "home-sales"], why: "rent is a monthly rent; home-sales is a purchase price" },
  homes: { ids: ["rent", "home-sales"], why: "rent is a monthly rent; home-sales is a purchase price" },
  property: { ids: ["rent", "home-sales"], why: "rent is a monthly rent; home-sales is a purchase price" },
};

/** "/api/v1/Home_Sales/" -> "home-sales"; "pricepaid_home_sales" -> "pricepaid-home-sales". */
export function categoryKey(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\/?(api\/v1\/)?/, "")
    .replace(/\/+$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

function names(c: CategoryPlugin): string[] {
  const tool = categoryKey(c.tool);
  return [categoryKey(c.id), categoryKey(c.restPath), tool, tool.replace(/^pricepaid-/, "")];
}

/** The same word in singular and plural ("grocery" / "groceries", "medicine" / "medicines", "hotels" / "hotel"). */
function plurals(key: string): string[] {
  const out = [key + "s"];
  if (key.endsWith("y")) out.push(key.slice(0, -1) + "ies");
  if (key.endsWith("ies")) out.push(key.slice(0, -3) + "y");
  if (key.endsWith("s")) out.push(key.slice(0, -1));
  return out;
}

export type CategoryLookup =
  | { category: CategoryPlugin; via: "name" | "word" }
  | { category: null; key: string; choices: CategoryPlugin[]; why: string | null };

/** Find the category a caller meant. Exact id, REST path or tool name first, then singular/plural, then an everyday word. */
export function findCategory(categories: CategoryPlugin[], raw: unknown): CategoryLookup {
  const key = categoryKey(raw);
  if (!key) return { category: null, key, choices: [], why: null };
  const exact = categories.find((c) => names(c).includes(key));
  if (exact) return { category: exact, via: "name" };
  const forms = plurals(key);
  const plural = categories.find((c) => names(c).some((n) => forms.includes(n)));
  if (plural) return { category: plural, via: "name" };
  const ambiguous = AMBIGUOUS_CATEGORY_WORDS[key];
  if (ambiguous) {
    const choices = ambiguous.ids.map((id) => categories.find((c) => c.id === id)).filter((c): c is CategoryPlugin => Boolean(c));
    if (choices.length > 1) return { category: null, key, choices, why: ambiguous.why };
    if (choices.length === 1) return { category: choices[0], via: "word" };
  }
  for (const [id, words] of Object.entries(CATEGORY_WORDS)) {
    if (!words.includes(key)) continue;
    const cat = categories.find((c) => c.id === id);
    if (cat) return { category: cat, via: "word" };
  }
  return { category: null, key, choices: [], why: null };
}

/** The first words of the error when a category name was given but not understood (empty when none was given). */
export function categoryProblem(lookup: CategoryLookup, raw: unknown): string {
  if (lookup.category) return "";
  const given = String(raw ?? "").trim();
  if (!given) return "";
  if (lookup.choices.length > 1) {
    return `category "${given}" could mean ${lookup.choices.map((c) => c.id).join(" or ")} (${lookup.why}): send one of those. `;
  }
  return `category "${given}" is not one ProofPrice knows. `;
}
