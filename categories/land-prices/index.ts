// Tool: farmland prices and rents per hectare (official statistics). Sources plug in by declaring category "land-prices".
// The tool name pricepaid_land_prices is public: never rename it.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

const MEASURE_ALIASES: Record<string, "price" | "rent"> = {
  price: "price", prices: "price", sale: "price", "sale price": "price", purchase: "price", buy: "price", value: "price",
  rent: "rent", rents: "rent", rental: "rent", renting: "rent", lease: "rent", leasing: "rent",
};

export default defineCategory({
  id: "land-prices",
  tool: "pricepaid_land_prices",
  restPath: "land-prices",
  cacheSeconds: 86400,
  title: "Farmland prices and rents",
  noun: "Farmland prices and rents",
  description: (places) =>
    "Farmland prices and rents per hectare (arable, permanent grassland, other land types), by country or region. " + coversLine(places) + " Returns the official average price or rent per hectare for the latest year, the previous year and the change, the history, other land types, regions, source and licence. A published average (price_type official_statistic): range fields are null and there is no sample size; the data run about two years behind, so the year matters. Not for one field or farm, building land or listings. " + SEE_COVERAGE,
  params: {
    measure: z.enum(["price", "rent"]).describe("price = what agricultural land sells for per hectare; rent = what it costs to rent per hectare for one year."),
    land_type: z.string().optional().describe("Land type, e.g. 'arable', 'permanent grassland', 'arable or grassland' (rent only), 'irrigable arable' (price only). Leave out for the usual one."),
    region: z.string().optional().describe("Optional region code for a regional figure, where the source publishes one (the country notes say which codes). Leave out for the whole country."),
  },
  required: ["measure"],
  prepare: (p) => {
    const measure = MEASURE_ALIASES[(str(p.measure) ?? "").toLowerCase().replace(/[\s_-]+/g, " ")];
    if (!measure) throw new InputError('measure must be "price" (what farmland sells for per hectare) or "rent" (what it costs to rent per hectare for a year).');
    return { ...p, measure };
  },
});
