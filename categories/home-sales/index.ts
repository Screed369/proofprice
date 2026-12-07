// Tool: home sale prices actually paid. Sources plug in by declaring category "home-sales".
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "home-sales",
  tool: "pricepaid_home_sales",
  restPath: "home-sales",
  cacheSeconds: 86400,
  title: "Home sale prices actually paid",
  noun: "Home sales",
  description: (places) =>
    "Prices people actually paid for homes in a town or area, from government sale records. " + coversLine(places) + " Returns the median sale price, a typical range (10th-90th percentile), the number of sales, the period, a confidence label, source and licence. Where a country publishes only an official index or average, the answer says so. Not for rents, asking prices or commercial property. " + SEE_COVERAGE,
  params: {
    town: z.string().min(2).optional().describe("Town or city."),
    postcode: z.string().optional().describe("Postcode, for a precise area."),
    property_type: z.enum(["any"]).optional().describe("Kind of home. Default 'any'."),
    months: z.number().int().min(1).max(36).optional().describe("How many recent months to include. Default 12."),
  },
  history: {
    tool: "pricepaid_home_sales_history",
    title: "Home sale price history",
    description:
      "How prices people actually paid for homes changed over time in a place. " +
      "Returns the median and typical range (10th-90th percentile) of prices paid and the change over the period: monthly figures over many years (months up to 360) " +
      "where a source has loaded long history, otherwise recent daily snapshots (days). Aggregates of official sale records only. " +
      "Not for the current price, rents or asking prices.",
    minDays: 7,
    // items: "<type>:<N>m" (rolling N months), "<type>/month" (monthly), or "<type>:total:<N>m" (Taiwan: total price, rolling N months)
    itemLabel: (item) => {
      if (item === "house-price-index") return "House price index (2015 = 100, an index not a price in money), latest published quarter";
      if (item === "dwelling-stock-mean") return "Whole dwelling stock, mean price, latest published quarter";
      const parts = item.split(/[:/]/);
      const type = parts[0];
      const win = parts[parts.length - 1];
      const KINDS: Record<string, string> = {
        new: "New homes", "second-hand": "Second-hand homes", apartment: "Apartments", house: "Houses",
        "high-rise": "High-rise flats", "mid-rise": "Mid-rise flats", "walk-up": "Walk-up flats",
      };
      const kind = KINDS[type] ?? "Homes";
      if (parts.length === 1) return `${kind}, latest published annual figure`;
      return win === "month" ? `${kind}, monthly` : `${kind}, rolling ${win?.replace("m", "") ?? ""} months`;
    },
  },
});
