// Tool: wages actually paid, by occupation and area, from official earnings statistics. Sources plug in by declaring category "wages".
// The tool name pricepaid_wages is public once shipped: never rename it. Approved by Simon on 7 Dec 2026 (categories/APPROVED.json).
// Answers are what a statistics office publishes from its employer survey (median and percentiles of pay): never a job advert or an
// asking salary, never one employer's pay, never a forecast and never career or pay advice.
import { z } from "zod";
import { defineCategory, str } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { coversLine, SEE_COVERAGE } from "../../lib/text";

export const MEASURES = ["annual", "hourly"] as const;
export type Measure = (typeof MEASURES)[number];

const MEASURE_ALIASES: Record<string, Measure> = {
  annual: "annual", annually: "annual", year: "annual", yearly: "annual", "per year": "annual", salary: "annual", a: "annual",
  hourly: "hourly", hour: "hourly", "per hour": "hourly", rate: "hourly", h: "hourly",
};

/** Normalise the measure word (pure). Undefined when left out: each source picks its own default. Throws InputError for an unknown word. */
export function normaliseMeasure(raw: unknown): Measure | undefined {
  const s = str(raw);
  if (s === undefined) return undefined;
  const hit = MEASURE_ALIASES[s.toLowerCase().replace(/[_-]+/g, " ").trim()];
  if (!hit) throw new InputError('measure must be "annual" (pay per year) or "hourly" (pay per hour).');
  return hit;
}

export default defineCategory({
  id: "wages",
  tool: "pricepaid_wages",
  restPath: "wages",
  cacheSeconds: 86400,
  title: "Wages paid",
  noun: "Wages paid",
  description: (places) =>
    "Pay people actually earn in an occupation and area, from official earnings statistics based on employer surveys: what a software developer, nurse or electrician is paid here. " +
    coversLine(places) +
    " Each answer is the published median wage with the 10th to 90th percentile range (price_type official_statistic), per year or per hour, for the occupation, the survey period, source and licence; " +
    "sample_size only where the publisher states a count. Occupations are matched from plain words or an official occupation code; areas are the country, a state or region, or a large metro area. " +
    "Not for job adverts or asking salaries, one employer's pay, the self-employed, forecasts or pay advice. " +
    SEE_COVERAGE,
  params: {
    occupation: z
      .string()
      .describe("The job in plain words, e.g. 'software developer', 'registered nurse', 'electrician', 'truck driver', or an official occupation code (US SOC such as '15-1252')."),
    area: z
      .string()
      .optional()
      .describe("Optional place inside the country: a state or region (code or name) or a large metro area by name or code. Leave out for the whole country."),
    measure: z.enum(["annual", "hourly"]).optional().describe("Pay per year (annual, the default) or per hour (hourly)."),
  },
  required: ["occupation"],
  prepare: (p) => {
    const occupation = (str(p.occupation) ?? "").trim();
    if (!occupation) throw new InputError("occupation is required: a job in plain words such as 'software developer', 'registered nurse' or 'electrician', or an occupation code such as '15-1252'.");
    const area = str(p.area);
    const measure = normaliseMeasure(p.measure);
    const { occupation: _o, area: _a, measure: _m, ...rest } = p;
    return { ...rest, occupation, ...(area ? { area } : {}), ...(measure ? { measure } : {}) };
  },
});
