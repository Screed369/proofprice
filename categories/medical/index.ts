// Tool: what public health insurance allowed or paid for doctors' services and hospital stays (official statistics). Sources plug in by declaring category "medical".
// The tool name pricepaid_medical_prices is public: never rename it.
import { z } from "zod";
import { defineCategory } from "../../lib/plugin";
import { joinOr, freshnessList, coversLine, SEE_COVERAGE } from "../../lib/text";

export default defineCategory({
  id: "medical",
  tool: "pricepaid_medical_prices",
  restPath: "medical",
  cacheSeconds: 86400,
  title: "Doctor and hospital prices paid",
  noun: "Doctor and hospital prices",
  description: (places) =>
    "What medical services and hospital stays cost or were paid, for example an office visit, MRI, physical therapy, knee replacement, hospital stay or care-home week. " + coversLine(places) + " Returns the official average or tariff amount the public insurer or regulator allowed or paid per service or stay, with counts where published, the national average, the data year, source and licence. Public-insurance rates or published tariffs (price_type official_statistic): not private-insurance or cash prices (usually higher) and not a quote; range fields are null. Facility figures are the doctor's fee only. Not for what one hospital or doctor charges, private cover or drug prices. " + SEE_COVERAGE,
  params: {
    service: z
      .string()
      .min(2)
      .describe("The medical service: plain words ('office visit', 'MRI lower back', 'knee replacement'), a billing code or a hospital-stay group code, as the country notes list them. Required."),
    state: z.string().min(2).optional().describe("A state or territory, where the source publishes one (the country notes say how to write it). Leave out for the national average."),
    setting: z
      .enum(["office", "facility", "inpatient"])
      .optional()
      .describe("office = a doctor's office (whole service); facility = hospital outpatient or surgery centre (doctor's fee only); inpatient = a hospital stay. Leave out to use the usual setting for the service."),
  },
  required: ["service"],
});
