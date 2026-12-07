// Tool: interest rates actually charged on new loans (mortgages, consumer credit, business loans). Sources plug in by declaring category "loan-rates".
// The tool name pricepaid_loan_rates is public once shipped: never rename it. Approved by Simon on 7 Dec 2026 (categories/APPROVED.json).
// Answers are average rates on new business published by a central bank or statistics office (official statistics): never an offer,
// never one bank's quote, never a forecast and never a recommendation.
import { z } from "zod";
import { defineCategory, str, num } from "../../lib/plugin";
import { InputError } from "../../lib/http";
import { freshnessList, joinAnd, joinOr } from "../../lib/text";

export const LOAN_TYPES = ["house_purchase", "consumer", "other_household", "business", "business_small", "business_large"] as const;
export type LoanType = (typeof LOAN_TYPES)[number];
export const FIXATIONS = ["any", "variable_or_up_to_1y", "1_to_5y", "5_to_10y", "over_10y", "over_5y"] as const;
export type Fixation = (typeof FIXATIONS)[number];

const k = (s: string) => s.toLowerCase().replace(/[_\-\s]+/g, " ").trim();

const LOAN_ALIASES: Record<string, LoanType> = {
  mortgage: "house_purchase", mortgages: "house_purchase", "home loan": "house_purchase", "home loans": "house_purchase", "housing loan": "house_purchase",
  "house purchase": "house_purchase", house: "house_purchase", home: "house_purchase", "housing": "house_purchase", "property": "house_purchase",
  consumer: "consumer", "consumer credit": "consumer", "consumer loan": "consumer", "consumer loans": "consumer", "personal loan": "consumer",
  "personal loans": "consumer", "car loan": "consumer", "car loans": "consumer", consumption: "consumer",
  "other household": "other_household", "other households": "other_household", "other purposes": "other_household", other: "other_household",
  business: "business", businesses: "business", corporate: "business", company: "business", companies: "business", corporations: "business",
  "business loan": "business", "business loans": "business", firms: "business",
  "business small": "business_small", "small business": "business_small", sme: "business_small", smes: "business_small", "small loans": "business_small",
  "business large": "business_large", "large business": "business_large", "large loans": "business_large", "big business": "business_large",
};

const FIX_ALIASES: Record<string, Fixation> = {
  any: "any", all: "any", total: "any",
  "variable or up to 1y": "variable_or_up_to_1y", variable: "variable_or_up_to_1y", floating: "variable_or_up_to_1y", "up to 1y": "variable_or_up_to_1y",
  "up to 1 year": "variable_or_up_to_1y", "up to one year": "variable_or_up_to_1y", tracker: "variable_or_up_to_1y", "short term": "variable_or_up_to_1y",
  "1 to 5y": "1_to_5y", "1 5y": "1_to_5y", "1 to 5 years": "1_to_5y", "fixed 1 to 5 years": "1_to_5y", "fixed 1 5y": "1_to_5y",
  "5 to 10y": "5_to_10y", "5 10y": "5_to_10y", "5 to 10 years": "5_to_10y", "fixed 5 to 10 years": "5_to_10y", "fixed 5 10y": "5_to_10y",
  "over 10y": "over_10y", "over 10 years": "over_10y", "10y plus": "over_10y", "fixed over 10 years": "over_10y", "long term fixed": "over_10y",
  "over 5y": "over_5y", "over 5 years": "over_5y", "fixed over 5 years": "over_5y",
};

/** Normalise a loan type word (pure). Throws InputError for an unknown word. */
export function normaliseLoanType(raw: unknown): LoanType {
  const s = str(raw);
  if (s === undefined) return "house_purchase";
  const hit = (LOAN_TYPES as readonly string[]).includes(s) ? (s as LoanType) : LOAN_ALIASES[k(s)];
  if (!hit) {
    throw new InputError(
      'loan_type must be one of: "house_purchase" (same as "mortgage"), "consumer", "other_household", "business", "business_small" (loans up to EUR 1 million) or "business_large" (over EUR 1 million).',
    );
  }
  return hit;
}

/** Normalise a fixation word (pure). Throws InputError for an unknown word. */
export function normaliseFixation(raw: unknown): Fixation {
  const s = str(raw);
  if (s === undefined) return "any";
  const hit = (FIXATIONS as readonly string[]).includes(s) ? (s as Fixation) : FIX_ALIASES[k(s)];
  if (!hit) throw new InputError(`fixation must be one of: ${FIXATIONS.map((f) => `"${f}"`).join(", ")}.`);
  return hit;
}

export default defineCategory({
  id: "loan-rates",
  tool: "pricepaid_loan_rates",
  restPath: "loan-rates",
  cacheSeconds: 21600,
  title: "Loan and mortgage rates charged",
  noun: "Loan and mortgage rates",
  description: (places) => {
    const where = joinOr(places.map((p) => `${p.place} (country ${p.code})`));
    return (
      "Use this when a user asks about interest rates actually charged on new loans (mortgages, consumer credit, business loans): what mortgage rate, personal loan rate or business loan rate people or firms are actually paying now, " +
      `or how rates compare between countries or with a year ago, in ${where}. ` +
      "Each answer is the average annual interest rate that banks agreed on NEW loans in the latest month, as published in official statistics (price_type official_statistic): one published figure per country, loan type and initial rate fixation period, so there is no range and no sample size. " +
      "Unit: percent per year (annualised agreed rate). The answer gives the reference month, the previous month and the same month a year earlier where published, the official source and its licence. " +
      `Loan types: ${joinAnd([...LOAN_TYPES])}; fixation: ${joinAnd([...FIXATIONS])} where the publisher splits the figure that way. ` +
      `How fresh: ${freshnessList(places)}. ` +
      "Do not use for loan offers, a quote from a particular bank, the rate for one borrower, rates on existing (old) loans, savings or deposit rates, forecasts of future rates, or advice on which loan to choose; it is not a recommendation."
    );
  },
  params: {
    loan_type: z
      .enum(["house_purchase", "mortgage", "consumer", "other_household", "business", "business_small", "business_large"])
      .optional()
      .describe(
        "Kind of loan: house_purchase (same as mortgage, the default), consumer (consumer credit such as personal and car loans), other_household (other loans to households, e.g. sole traders), business (all loans to non-financial companies), business_small (company loans up to EUR 1 million, a common stand-in for small firms) or business_large (over EUR 1 million).",
      ),
    fixation: z
      .enum(["any", "variable_or_up_to_1y", "1_to_5y", "5_to_10y", "over_10y", "over_5y"])
      .optional()
      .describe(
        "Initial period for which the rate is fixed: any (all new loans together, the default), variable_or_up_to_1y (floating or fixed up to 1 year), 1_to_5y, 5_to_10y, over_10y, or over_5y (consumer and small-business loans are split only up to 'over 5 years').",
      ),
    months: z.number().int().min(1).max(120).optional().describe("How many recent months of the published series to include in extra.history (default 13)."),
  },
  prepare: (p) => {
    const out: Record<string, unknown> = { ...p };
    out.loan_type = normaliseLoanType(p.loan_type);
    out.fixation = normaliseFixation(p.fixation);
    if (p.months !== undefined && p.months !== null && p.months !== "") {
      const m = num(p.months);
      if (m === undefined || !Number.isInteger(m) || m < 1 || m > 120) throw new InputError("months must be a whole number from 1 to 120.");
      out.months = m;
    }
    return out;
  },
});
