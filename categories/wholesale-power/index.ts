// Tool: wholesale (day-ahead) electricity prices. Sources plug in by declaring category "wholesale-power".
// These are exchange prices per MWh, not what a household pays: the household tariff tool is pricepaid_energy_prices.
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "wholesale-power",
  tool: "pricepaid_wholesale_power_prices",
  restPath: "wholesale-power",
  cacheSeconds: 1800,
  title: "Wholesale (day-ahead) electricity prices",
  noun: "Wholesale electricity prices",
  description: (places) =>
    "Wholesale (day-ahead exchange) electricity prices, and wholesale gas where a source lists it: the recent median, the typical range across hours, the cheapest and dearest hour, the latest hour and the number of negative-price hours. " + coversLine(places) + " Prices are in euro per MWh (the answer also gives cents per kWh), built from the hourly auction prices of recent days, with source and licence. Exchange prices: not what households or businesses pay on bills. Not for retail tariffs or fuel. " + SEE_COVERAGE,
  params: {
    commodity: z.enum(["electricity", "gas"]).optional().describe("electricity (default) or gas. gas returns wholesale natural-gas hub prices where a country has them (see the country notes); prices are per GJ or MWh as the answer states."),
    market: z.enum(["day-ahead"]).optional().describe("Which wholesale market. Only day-ahead (the next-day hourly auction) is available."),
    lookback_days: z.number().int().min(1).max(14).optional().describe("How many recent days of hourly prices to include. Default 7, at most 14."),
  },
  history: {
    tool: "pricepaid_wholesale_power_price_history",
    title: "Wholesale electricity price history",
    description:
      "How wholesale electricity prices changed over recent days or weeks in a country. " +
      "Returns the daily median and typical range of hourly day-ahead prices in euro per MWh, with the change over the period, from our daily snapshots of official data. " +
      "Not for household bills.",
    minDays: 7,
    itemLabel: () => "Day-ahead wholesale power",
    unit: () => "per MWh",
  },
});
