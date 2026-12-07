// Tool: mobile and fixed broadband prices (posted offers, published as official statistics). Sources plug in by declaring category "broadband".
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "broadband",
  tool: "pricepaid_broadband_prices",
  restPath: "broadband",
  cacheSeconds: 86400,
  title: "Mobile and broadband prices",
  noun: "Mobile and broadband prices",
  description: (places) =>
    "Monthly prices of home internet (fixed broadband by speed, with or without phone and TV) and mobile data plans. " + coversLine(places) + " Returns the official figure for a standard offer in the latest year, the previous year and the change, and the country's other offers, with source and licence. Posted offers of the largest operators, not prices customers actually paid: range fields are null and there is no sample size. Not for one provider's quote or business lines. " + SEE_COVERAGE,
  params: {
    offer: z
      .string()
      .optional()
      .describe("Which standard offer. Friendly names such as fixed_100_200 (fixed internet 100-200 Mbps, the default), fixed_30_100, fixed_1gbps, mobile_10gb, mobile_unlimited, or a publisher code. The country notes list them."),
  },
});
