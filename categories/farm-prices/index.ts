// Tool: farm and wholesale food prices (official statistics). Sources plug in by declaring category "farm-prices".
// The tool name pricepaid_farm_prices is public: never rename it.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "farm-prices",
  tool: "pricepaid_farm_prices",
  restPath: "farm-prices",
  cacheSeconds: 86400,
  title: "Farm and wholesale food prices",
  noun: "Farm and wholesale food prices",
  description: (places) =>
    "Farm-gate and wholesale prices of food commodities (cereals, meat, eggs, milk, dairy, olive oil, fruit and vegetables). " + coversLine(places) + " Returns the latest official price per tonne or 100 kg and per kg, the week or month it applies to, the supply-chain stage quoted, the change on the previous period and a year earlier, the last 12 months, source and licence. A published price (price_type official_statistic): range fields are null and there is no sample size; old quotes are flagged. Not for shop prices, one farm, farmland, fuel or futures. " + SEE_COVERAGE,
  params: {
    product: z
      .string()
      .describe("The product, e.g. 'wheat', 'barley', 'beef', 'pig', 'lamb', 'chicken', 'eggs', 'milk', 'butter', 'olive oil', 'tomatoes', 'apples'. The full list is in the tool notes."),
  },
  required: ["product"],
  prepare: (p) => {
    const product = (str(p.product) ?? "").trim();
    if (!product) throw new InputError("product is required, for example 'wheat', 'pig', 'milk', 'olive oil' or 'tomatoes'.");
    return { ...p, product };
  },
});
