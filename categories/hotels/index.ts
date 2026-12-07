// Tool: what hotel rooms cost per night, from official hotel statistics. Sources plug in by declaring category "hotels".
// The tool name pricepaid_hotel_prices is public: never rename it.
// These are NOT booking prices or quotes: statistics offices survey hotels and publish the average price actually charged per occupied room.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "hotels",
  tool: "pricepaid_hotel_prices",
  restPath: "hotels",
  cacheSeconds: 86400,
  title: "Hotel room prices",
  noun: "Hotel room prices",
  description: (places) =>
    "Average hotel room price per night (average daily rate) in a country, region, province or city, and the change on a year earlier. " + coversLine(places) + " Returns the official average price actually charged per occupied room per night, from the national hotel survey, with its month or year, the change where published, source and licence. A published average over all hotels (price_type official_statistic): range fields are null and there is no sample size. Not for one named hotel, a booking for dates, holiday rentals or hostels. " + SEE_COVERAGE,
  params: {
    area: z
      .string()
      .optional()
      .describe("Region, province or city inside the country, in plain words (for example 'Madrid', 'Andalucia', 'Benidorm'). Leave out for the national average."),
    stars: z
      .number()
      .int()
      .min(1)
      .max(5)
      .optional()
      .describe("Hotel star category (1 to 5), for sources that publish it. Only national figures are split by stars; do not combine with area."),
  },
  prepare: (p) => {
    const area = str(p.area);
    const { area: _a, ...rest } = p;
    return { ...rest, ...(area ? { area } : {}) };
  },
});
