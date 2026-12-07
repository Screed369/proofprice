// Manifest: United Kingdom pay by occupation and region (ONS Annual Survey of Hours and Earnings, Tables 14 and 15). Logic lives in ./source.ts.
// The daily collector (harvest) copies the full-time annual and hourly pay tables into the price library; requests are answered from the library.
import { defineSource, str } from "../../lib/plugin";
import { INFO, asheHarvest, asheHistoryKey, gbWages } from "./source";

export default defineSource({
  info: INFO,
  category: "wages",
  countries: ["GB"],
  countryHelp: "GB = United Kingdom (ONS Annual Survey of Hours and Earnings: full-time employees' pay for about 400 occupations, UK and 11 regions of work)",
  placeName: "the United Kingdom",
  status: "live",
  paramNotes: {
    occupation: "GB: matched to ONS SOC 2020 titles (4-digit codes such as '5241', or a broader 1- to 3-digit group).",
    area: "GB: a region of work (London, Scotland, Wales, North West, South East ...; a large city maps to its region), or leave out for the UK. Regions give the median only.",
  },
  examples: [
    { params: { country: "GB", occupation: "electrician" } },
    { params: { country: "GB", occupation: "software developer", area: "London" }, smoke: false },
    { params: { country: "GB", occupation: "care worker", measure: "hourly" }, smoke: false },
  ],
  method:
    "United Kingdom (wages): the ONS Annual Survey of Hours and Earnings, the median and 10th to 90th percentile of full-time employees' gross annual and hourly pay per occupation (SOC 2020) " +
    "for the UK and each region of work, from a 1% sample of jobs in HMRC PAYE records. We copy the ONS tables once a day and pass the published figures on unchanged; ONS states no sample count, so there is no sample size.",
  nominalCounts: true,
  referenceDates: true,
  staleMaxDays: 45,
  harvest: () => asheHarvest(),
  historyKey: (p) => asheHistoryKey({ occupation: p.occupation, area: str(p.area), measure: p.measure }),
  handle: (p, ctx) => gbWages({ occupation: String(p.occupation ?? ""), area: str(p.area), measure: p.measure, baseUrl: ctx.baseUrl }),
});
