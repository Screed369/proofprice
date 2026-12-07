// Tool: monthly prices that farmers receive for crops and livestock, from national statistics offices outside the EU. Sources plug in by
// declaring category "farm-gate-prices". The tool name pricepaid_farm_gate_prices is public once released: never rename it.
// (EU member states are in "farm-prices"; annual FAOSTAT figures are in "producer-prices".)
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "farm-gate-prices",
  tool: "pricepaid_farm_gate_prices",
  restPath: "farm-gate-prices",
  cacheSeconds: 86400,
  title: "Farm-gate prices received by farmers (monthly)",
  noun: "Farm-gate prices",
  description: (places) =>
    "Monthly prices farmers received for crops and animal products (wheat, barley, canola, corn, potatoes, cattle, hogs, milk, eggs) by region. " + coversLine(places) + " Returns the newest monthly price in the statistics office's own unit, its month, the change on the previous month and a year earlier, the last 12 months, other regions, source and licence. A published average (price_type official_statistic): range fields are null and there is no sample size. Not for shop or wholesale-market prices, one farm, farmland, futures or EU member states. " + SEE_COVERAGE,
  params: {
    product: z
      .string()
      .describe("The crop or animal product, e.g. 'wheat', 'barley', 'oats', 'canola', 'soybeans', 'corn', 'potatoes', 'cattle', 'hogs', 'lambs', 'chickens', 'milk', 'eggs'. The full list is in the tool notes."),
    region: z
      .string()
      .optional()
      .describe("Region inside the country, as the statistics office publishes it (for example a province or state). Some countries publish no national figure, so the answer then asks for a region."),
  },
  required: ["product"],
  prepare: (p) => {
    const product = (str(p.product) ?? "").trim();
    if (!product) throw new InputError("product is required, for example 'wheat', 'canola', 'hogs', 'milk' or 'eggs'.");
    if (product.length > 80) throw new InputError("product is too long: use a few words such as 'wheat' or 'milk'.");
    const { region: _ignored, ...rest } = p;
    const region = str(p.region);
    return { ...rest, product, ...(region ? { region } : {}) };
  },
});
