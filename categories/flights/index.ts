// Tool: average airfares actually paid on domestic routes (official statistics). Sources plug in by declaring category "flights".
// The tool name pricepaid_airfare_prices is public: never rename it.
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "flights",
  tool: "pricepaid_airfare_prices",
  restPath: "airfares",
  cacheSeconds: 86400,
  title: "Airfares paid",
  noun: "Airfares paid",
  description: (places) =>
    "Average airfares people paid between two cities or airports, and the average fare out of a city. " + coversLine(places) + " Returns the official average fare per passenger each way for the latest period, passengers per day and largest-carrier share where published, the change on a year earlier, the last few quarters, source and licence. A published average of fares paid (price_type official_statistic): range fields are null and there is no sample size. Not for today's fare, a date, airline or cabin, bookings, price alerts, hotels or routes outside the covered countries. " + SEE_COVERAGE,
  params: {
    from: z.string().min(2).describe("Where the flight starts: an airport code (JFK, LAX) or a city (Chicago, 'Portland, OR'). Required."),
    to: z.string().min(2).optional().describe("Where it ends: an airport code or a city. Leave out to get the average fare over the busiest routes out of the 'from' city."),
    quarters: z.number().int().min(1).max(20).optional().describe("How many recent quarters to include in the trend (default 4, at most 20). The headline figure is always the latest quarter."),
  },
  required: ["from"],
});
