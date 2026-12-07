// Tool: car-related prices actually paid (the right to own a car, sale and auction results). Sources plug in by declaring category "cars".
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "cars",
  tool: "pricepaid_car_prices",
  restPath: "cars",
  cacheSeconds: 86400,
  title: "Car-related prices actually paid",
  noun: "Car prices",
  description: (places) =>
    "Prices people actually paid for the right to own or buy a car: entitlement certificate (quota) auction results and sales. " + coversLine(places) + " Returns the median winning price, a typical range (10th-90th percentile), the number of bidding rounds or sales, the period, a confidence label, source and licence. Not for asking prices or dealer listings. " + SEE_COVERAGE,
  params: {
    product: z.enum(["coe"]).optional().describe("Which price. 'coe' = Certificate of Entitlement bidding results (the country notes say where it exists). Default 'coe'."),
    months: z.number().int().min(1).max(60).optional().describe("How many recent months to include. Default 12."),
  },
});
