// Tool: how expensive a country is compared with the OECD average (or the USA or the EU), for everyday spending groups. Sources plug in by declaring category "price-levels".
// The tool name pricepaid_price_levels is public once released: never rename it.
// This is NOT a shop price: it is a price level index from the purchasing power parity (PPP) surveys of statistics offices, so there is no range and no sample size.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "price-levels",
  tool: "pricepaid_price_levels",
  restPath: "price-levels",
  cacheSeconds: 86400,
  title: "Price levels: how expensive a country is compared with others",
  noun: "Price level",
  description: (places) =>
    "How expensive a country is compared with others: price level indices and purchasing power parity for food, housing, transport, health, clothing, restaurants and total spending. " + coversLine(places) + " Returns the index (100 = the comparison average), the PPP rate in national currency, the year, recent years, the rank among countries surveyed, source and licence. An index from official or international price surveys (price_type official_statistic), not a shop price or a range: no sample size. Not for one product, a town or market exchange rates. " + SEE_COVERAGE,
  params: {
    measure: z
      .enum(["price_level", "inflation"])
      .optional()
      .describe("price_level (default): how expensive the country is against an average. inflation: how consumer prices changed over time (index, monthly and yearly change), only where the country notes list it."),
    spend: z
      .string()
      .optional()
      .describe("What kind of spending: leave out for all household consumption, or give 'food', 'meat', 'dairy', 'bread and cereals', 'fruit', 'vegetables', 'alcohol', 'tobacco', 'clothing', 'housing' (rent, water, energy), 'furnishings', 'health', 'transport', 'cars', 'communication', 'recreation', 'education', 'restaurants and hotels', 'goods' or 'services'."),
    compare_to: z
      .string()
      .optional()
      .describe("What the index is measured against, as a short name of a comparison area. Leave out for the default; the allowed values are listed in the notes for the country."),
  },
  prepare: (p) => {
    const { spend: _s, compare_to: _c, measure: _m, ...rest } = p;
    const measure = str(p.measure)?.toLowerCase();
    if (measure && measure !== "price_level" && measure !== "inflation") throw new InputError("measure must be price_level (default) or inflation.");
    const spend = str(p.spend);
    const cmp = str(p.compare_to);
    if (spend && spend.length > 80) throw new InputError("spend is too long: use a few words such as 'food' or 'housing'.");
    if (cmp && cmp.length > 20) throw new InputError("compare_to must be OECD, USA or EU.");
    return { ...rest, ...(measure ? { measure } : {}), ...(spend ? { spend } : {}), ...(cmp ? { compare_to: cmp } : {}) };
  },
});
