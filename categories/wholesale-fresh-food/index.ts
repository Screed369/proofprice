// Tool: wholesale prices of fresh food that is not vegetables and fruit: livestock, poultry, fish, eggs (and some vegetables). Sources plug in by declaring category "wholesale-fresh-food".
// The tool name pricepaid_wholesale_fresh_food_prices is public once released: never rename it.
// Not shop prices and not paid prices: a government department publishes the reference prices that wholesalers report for the day.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "wholesale-fresh-food",
  tool: "pricepaid_wholesale_fresh_food_prices",
  restPath: "wholesale-fresh-food",
  cacheSeconds: 21600,
  title: "Wholesale prices of live animals, fish, eggs and fresh food",
  noun: "Wholesale fresh food prices",
  description: (places) =>
    "Wholesale reference prices of live animals, fish, eggs and other fresh food, per kilogram or per egg. " + coversLine(places) + " Returns the newest daily or weekly average reference price the government publishes, the day it applies to, the change on the previous published day, the recent days, source and licence. Posted reference prices reported by wholesalers (price_type posted_price): not paid prices; range fields are null and there is no sample size. Not for shop prices, the price one farm received, restaurant prices or futures. " + SEE_COVERAGE,
  params: {
    product: z
      .string()
      .describe("The food in plain words, e.g. 'live pig', 'chicken', 'eggs', 'grass carp', 'tomato'. The list for each country is in the tool notes."),
  },
  required: ["product"],
  prepare: (p) => {
    const product = (str(p.product) ?? "").trim();
    if (!product) throw new InputError("product is required, for example 'live pig', 'chicken', 'eggs' or 'tomato'.");
    if (product.length > 60) throw new InputError("product is too long: use a word or two such as 'live pig' or 'eggs'.");
    return { ...p, product };
  },
});
