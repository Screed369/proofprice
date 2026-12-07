// Tool: official regulated prices of medicines sold in pharmacies. Sources plug in by declaring category "medicines".
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "medicines",
  tool: "pricepaid_medicine_prices",
  restPath: "medicines",
  cacheSeconds: 86400,
  title: "Official pharmacy prices of medicines",
  noun: "Medicine prices",
  description: (places) =>
    "Official pharmacy prices of reimbursable medicines per box, and how much of the price insurance reimburses. " + coversLine(places) + " Returns the median and typical range (10th-90th percentile) of the legally fixed price per box across pack sizes and strengths sold under that name, the number of packs, the period, a confidence label, source and licence. Regulated (posted) prices, not market transactions. Not for over-the-counter products with free prices. " + SEE_COVERAGE,
  params: {
    medicine: z.string().describe("Medicine brand or active-substance name, e.g. 'doliprane' or 'paracetamol'. Only the first word is used."),
  },
  required: ["medicine"],
});
