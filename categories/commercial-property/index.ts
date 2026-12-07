// Tool: commercial property and land sale prices actually paid. Sources plug in by declaring category "commercial-property".
// The tool name pricepaid_commercial_property is public: never rename it.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

const TYPE_ALIASES: Record<string, "commercial" | "land"> = {
  commercial: "commercial", shop: "commercial", shops: "commercial", office: "commercial", offices: "commercial", retail: "commercial",
  industrial: "commercial", warehouse: "commercial", premises: "commercial", "commercial premises": "commercial", "commercial property": "commercial",
  land: "land", plot: "land", plots: "land", "building plot": "land", "building land": "land", lot: "land", "land plot": "land",
};

export default defineCategory({
  id: "commercial-property",
  tool: "pricepaid_commercial_property",
  restPath: "commercial-property",
  cacheSeconds: 86400,
  title: "Commercial property and land sale prices actually paid",
  noun: "Commercial property and land sales",
  description: (places) =>
    "Prices people actually paid for shops, offices, workshops, warehouses, other commercial premises and non-farm building plots, per square metre, in a town or postcode. " + coversLine(places) + " Returns the median price per m2, a typical range (10th-90th percentile), the number of sales, the period, a confidence label, source and licence, from government sale records (prices paid, not asking prices). Not for homes, farmland, rents, listings or the value of one building. " + SEE_COVERAGE,
  params: {
    town: z.string().min(2).optional().describe("Town or city."),
    postcode: z.string().optional().describe("Postcode, for a precise area."),
    property_type: z.enum(["commercial", "land"]).optional().describe("commercial = shops, offices, workshops and other commercial or industrial premises (default); land = building plots and other non-farm land sold without a building."),
    months: z.number().int().min(1).max(36).optional().describe("How many recent months to include. Default 24."),
  },
  prepare: (p) => {
    const t = str(p.property_type);
    if (t === undefined) return p;
    const v = TYPE_ALIASES[t.toLowerCase().replace(/[_\s]+/g, " ").trim()];
    if (!v) throw new InputError('property_type must be "commercial" (shops, offices, workshops) or "land" (building plots).');
    return { ...p, property_type: v };
  },
});
