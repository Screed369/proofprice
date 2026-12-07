// Manifest: interest rates charged on new loans in every euro-area country and the euro area (ECB MFI interest rate statistics). Logic lives in ./source.ts.
import { defineSource } from "../../lib/plugin";
import { AREAS, INFO, ecbHarvest, ecbHistoryKey, ecbLoanRates } from "./source";

export default defineSource({
  info: INFO,
  category: "loan-rates",
  countries: Object.keys(AREAS),
  countryHelp:
    "Euro-area countries, as ISO codes (GR for Greece), plus EZ for the euro area as a whole: " +
    Object.entries(AREAS).map(([c, [, n]]) => `${c} = ${n.replace(/^the /, "")}`).join(", "),
  placeName: "the euro-area countries and the euro area as a whole (ECB)",
  status: "live",
  paramNotes: {
    loan_type: "Euro area: all six loan types are published for every country.",
    fixation:
      "Euro area: house_purchase splits into variable_or_up_to_1y, 1_to_5y, 5_to_10y, over_10y; consumer, other_household and business_small into variable_or_up_to_1y, 1_to_5y, over_5y; business and business_large into all of these. A few small countries leave some cells unpublished.",
  },
  examples: [
    { params: { country: "IT", loan_type: "mortgage" } },
    { params: { country: "FR", loan_type: "mortgage" }, smoke: false },
    { params: { country: "ES", loan_type: "mortgage" }, smoke: false },
    { params: { country: "IE", loan_type: "mortgage" }, smoke: false },
    { params: { country: "DE", loan_type: "consumer" }, smoke: false },
  ],
  method:
    "Euro area (loan rates): the ECB's MFI interest rate statistics, the average annualised agreed rate banks charged on loans newly agreed in the month, per country, loan type and initial rate fixation period, compiled by the national central banks. We pass on the published rate for the newest month with the month before and a year earlier; it is an average across banks, not an offer.",
  handle: (p, ctx) => ecbLoanRates({ country: String(p.country), loan_type: p.loan_type, fixation: p.fixation, months: p.months, baseUrl: ctx.baseUrl }),
  harvest: () => ecbHarvest(),
  historyKey: (p) => ecbHistoryKey(p),
  referenceDates: true,
  nominalCounts: true,
});
