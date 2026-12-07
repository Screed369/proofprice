// Manifest: United States wages by occupation and area (BLS Occupational Employment and Wage Statistics, May estimates). Logic lives in ./source.ts.
// The daily collector (harvest) copies the national, state and metro tables into the price library; requests are answered from the library.
import { defineSource, str } from "../../lib/plugin";
import { INFO, oewsHarvest, oewsHistoryKey, usWages } from "./source";

export default defineSource({
  info: INFO,
  category: "wages",
  countries: ["US"],
  countryHelp: "US = United States (Bureau of Labor Statistics OEWS: wages for about 830 occupations, national, every state and territory, and the 50 largest metro areas)",
  placeName: "the United States",
  status: "live",
  paramNotes: {
    occupation: "US: matched to BLS (SOC 2018) titles; the answer names the occupation used and other close ones.",
    area: "US: a state or territory ('CA', 'Texas'), one of the 50 largest metro areas ('Chicago', 'San Jose', or CBSA code '41860'), or leave out for the U.S.",
    measure: "US: some occupations are published only per year (teachers, pilots) or only per hour (actors, musicians).",
  },
  examples: [
    { params: { country: "US", occupation: "software developer" } },
    { params: { country: "US", occupation: "registered nurse", area: "CA" }, smoke: false },
    { params: { country: "US", occupation: "electrician", area: "Chicago", measure: "hourly" }, smoke: false },
  ],
  method:
    "United States (wages): the Bureau of Labor Statistics' Occupational Employment and Wage Statistics, the median and 10th to 90th percentile of employees' straight-time pay per occupation from its employer survey, " +
    "for the U.S., every state and territory and the 50 largest metro areas. We copy the BLS tables once a day and pass the published figures on unchanged; BLS gives no response count, so there is no sample size.",
  nominalCounts: true,
  referenceDates: true,
  staleMaxDays: 45,
  harvest: () => oewsHarvest(),
  historyKey: (p) => oewsHistoryKey({ occupation: p.occupation, area: str(p.area), measure: p.measure }),
  handle: (p, ctx) => usWages({ occupation: String(p.occupation ?? ""), area: str(p.area), measure: p.measure, baseUrl: ctx.baseUrl }),
});
