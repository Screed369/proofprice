// Tool: official average shop prices of everyday groceries (and a few drinks). Sources plug in by declaring category "groceries".
// The tool name pricepaid_grocery_prices is public: never rename it.
// These are NOT receipts: national statistics offices send price collectors into shops (and use scanner data) to record shelf
// prices for the consumer price index, and publish averages or medians for standard items. Sources give the exact item definition.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "groceries",
  tool: "pricepaid_grocery_prices",
  restPath: "groceries",
  cacheSeconds: 86400,
  title: "Grocery and everyday prices",
  noun: "Grocery prices",
  description: (places) =>
    "Shop prices of everyday grocery items (milk, bread, eggs, butter, cheese, chicken, bananas, potatoes, sugar, coffee, beer, wine) and how they changed over the year. " + coversLine(places) + " Returns the official average or median shop price for a standard item, from official shelf-price records (a statistics office's consumer price index collection or a regulator's shelf-price file; not receipts, not what one shopper paid), with the exact item definition, the unit, the reference month, the change on a year earlier where the publisher gives one, source and licence. A published average: range fields can be null. Not for one supermarket or online shop, loyalty or special-offer prices, restaurant meals or fuel. " + SEE_COVERAGE,
  params: {
    item: z
      .string()
      .describe("Everyday item in plain words, e.g. 'milk', 'white bread', 'eggs', 'butter', 'coffee', 'bananas', 'beer'. Each country measures its own standard pack or cut; the answer names it and lists other definitions."),
    region: z
      .string()
      .optional()
      .describe("Region inside the country, only where the statistics office publishes regional averages. Leave out for the national average."),
  },
  history: {
    tool: "pricepaid_grocery_price_history",
    title: "Grocery price history",
    description:
      "How the shop price of an everyday grocery item (eggs, milk, bread, coffee, beef...) changed over time. " +
      "Returns the official average price by month over many years (months up to 360) where a source has loaded long history, otherwise recent snapshots, with the change over the period. " +
      "Published national statistics, not receipts. Not for today's price or a particular supermarket.",
    minDays: 7,
    itemLabel: (item) => item,
  },
  required: ["item"],
  prepare: (p) => {
    const item = str(p.item);
    if (!item) throw new InputError("item is required: an everyday item in plain words such as 'milk', 'white bread', 'eggs' or 'coffee'.");
    if (item.length > 80) throw new InputError("item is too long: use a few words such as 'milk' or 'white bread'.");
    const { region: _ignored, ...rest } = p;
    const region = str(p.region);
    return { ...rest, item, ...(region ? { region } : {}) };
  },
});
