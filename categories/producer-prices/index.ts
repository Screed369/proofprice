// Tool: annual farm-gate producer prices from FAOSTAT (official statistics) for countries outside the EU. Sources plug in by declaring category "producer-prices".
// The tool name pricepaid_producer_prices is public once released: never rename it.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "producer-prices",
  tool: "pricepaid_producer_prices",
  restPath: "producer-prices",
  cacheSeconds: 86400,
  title: "Farm-gate producer prices (annual)",
  noun: "Farm-gate producer prices",
  description: (places) =>
    "Annual prices farmers received at the farm gate for crops and animal products (FAOSTAT), by country. " + coversLine(places) + " Returns the newest annual price per tonne in local currency (and US dollars where available) and per kg, the year, the change on the previous year, whether FAO marks it as estimated, related products, source and licence. A published official statistic: range fields are null and there is no sample size; the newest year is often one to two years old. Not for weekly or daily quotes, shop prices, one farm, farmland, fuel or futures. " + SEE_COVERAGE,
  params: {
    product: z
      .string()
      .describe("The crop or animal product, e.g. 'wheat', 'maize', 'rice', 'soybeans', 'potatoes', 'tomatoes', 'apples', 'bananas', 'beef', 'pork', 'chicken', 'eggs', 'milk', 'coffee', 'cotton'."),
  },
  required: ["product"],
  prepare: (p) => {
    const product = (str(p.product) ?? "").trim();
    if (!product) throw new InputError("product is required, for example 'wheat', 'maize', 'rice', 'soybeans', 'beef' or 'milk'.");
    return { ...p, product };
  },
});
