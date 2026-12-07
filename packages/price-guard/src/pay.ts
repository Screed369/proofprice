import type { CheckResultLike, Judgement, Policy, PriceAnswerLike, Quote } from "./types.js";

export const DEFAULT_POLICY: Required<Policy> = {
  payUpTo: "p75",
  aboveP90: "refuse",
  minSampleSize: 20,
  maxDataAgeDays: 400,
};

const money = (v: number, currency: string | null) => `${v.toLocaleString("en-GB", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;

function answerOf(x: CheckResultLike | PriceAnswerLike): PriceAnswerLike {
  const inner = (x as CheckResultLike).answer;
  return inner && typeof inner === "object" ? inner : (x as PriceAnswerLike);
}

/**
 * Decide what an agent should do with a quoted price, given a ProofPrice check made with guard=true.
 *
 *  - pay        the quote is at or under the ceiling you pay without asking (default: the 75th percentile of recorded prices);
 *  - ask_human  between that ceiling and the 90th percentile, or when the evidence cannot settle it: thin (few records),
 *               stale, a different currency or unit, or no ceiling at all;
 *  - refuse     above the 90th percentile (unless policy.aboveP90 is "ask_human").
 *
 * Pure and deterministic. It never converts currencies and never invents a ceiling. Evidence, not advice.
 */
export function shouldPay(quote: Quote, answerOrCheck: CheckResultLike | PriceAnswerLike, policy: Policy = {}): Judgement {
  const p: Required<Policy> = { ...DEFAULT_POLICY, ...Object.fromEntries(Object.entries(policy).filter(([, v]) => v !== undefined)) };
  const answer = answerOf(answerOrCheck);
  const guard = answer.extra?.price_guard;
  const p75 = guard?.ceilings?.find((c) => c.percentile === 75)?.value ?? null;
  const p90 = guard?.ceilings?.find((c) => c.percentile === 90)?.value ?? null;
  const currency = guard?.currency ?? answer.price?.currency ?? null;
  const unit = guard?.unit ?? answer.price?.unit ?? null;
  const n = guard?.n ?? answer.sample_size ?? null;
  const evidence: Judgement["evidence"] = {
    p75,
    p90,
    n: typeof n === "number" ? n : null,
    currency,
    unit,
    period: guard?.period ?? answer.period ?? null,
    source: answer.source?.name ? `${answer.source.name}${answer.source.publisher ? `, ${answer.source.publisher}` : ""}` : null,
  };
  const out = (decision: Judgement["decision"], reason: string): Judgement => ({ decision, reason, evidence });

  if (typeof quote.price !== "number" || !Number.isFinite(quote.price) || quote.price < 0) {
    return out("ask_human", "The quoted price is not a usable number, so it cannot be compared with anything.");
  }
  if (answer.status !== "ok") {
    return out("ask_human", `ProofPrice found no usable evidence for this question (status: ${answer.status}), so there is nothing to compare the quote with.`);
  }
  if (!guard) {
    return out("ask_human", "The check was not made with guard=true, so there is no ceiling to compare the quote with.");
  }
  if (guard.status !== "ceiling" || p90 === null) {
    return out("ask_human", `ProofPrice gave no ceiling: ${guard.reason ?? "the evidence cannot give one"}`);
  }
  if (quote.currency && currency && quote.currency.toUpperCase() !== currency.toUpperCase()) {
    return out("ask_human", `The quote is in ${quote.currency} but the evidence is in ${currency}. ProofPrice never converts currencies.`);
  }
  if (quote.unit && unit && quote.unit.trim().toLowerCase() !== unit.trim().toLowerCase()) {
    return out("ask_human", `The quote is "${quote.unit}" but the evidence is "${unit}". The units differ, so the figures cannot be compared.`);
  }
  if (answer.extra?.stale === true) {
    return out("ask_human", "The official source was not answering, so the evidence is ProofPrice's own older copy. A person should decide.");
  }
  if (typeof n === "number" && n < p.minSampleSize) {
    return out("ask_human", `Only ${n} records stand behind the ceiling (your policy wants at least ${p.minSampleSize}). Thin evidence goes to a person.`);
  }
  if (typeof answer.data_age_days === "number" && answer.data_age_days > p.maxDataAgeDays) {
    return out("ask_human", `The newest data behind the ceiling is ${answer.data_age_days} days old (your policy allows ${p.maxDataAgeDays}). Stale evidence goes to a person.`);
  }
  if (answer.reliability === "stale" || answer.reliability === "thin") {
    return out("ask_human", `ProofPrice marks this evidence as ${answer.reliability}. A person should decide.`);
  }

  const payCeiling = p.payUpTo === "p90" || p75 === null ? p90 : p75;
  const payLabel = p.payUpTo === "p90" || p75 === null ? "90th" : "75th";
  const basis = `${n ?? "?"} recorded prices${evidence.period?.from ? `, ${evidence.period.from} to ${evidence.period.to}` : ""}`;
  if (p75 === null && p.payUpTo === "p75") {
    // No 75th percentile in the evidence: paying up to the 90th would be looser than the policy asked for, so a person decides.
    return quote.price <= p90
      ? out("ask_human", `The evidence has no 75th percentile to pay under; the quote ${money(quote.price, currency)} is within the 90th percentile ceiling of ${money(p90, currency)} (${basis}).`)
      : aboveP90(quote.price, p90, currency, basis, p, out);
  }
  if (quote.price <= payCeiling) {
    return out("pay", `The quote ${money(quote.price, currency)} is at or under the ${payLabel} percentile ceiling of ${money(payCeiling, currency)} (${basis}).`);
  }
  if (quote.price <= p90) {
    return out("ask_human", `The quote ${money(quote.price, currency)} is above the ${payLabel} percentile (${money(payCeiling, currency)}) but within the 90th percentile ceiling of ${money(p90, currency)} (${basis}).`);
  }
  return aboveP90(quote.price, p90, currency, basis, p, out);
}

function aboveP90(
  price: number,
  p90: number,
  currency: string | null,
  basis: string,
  p: Required<Policy>,
  out: (d: Judgement["decision"], r: string) => Judgement,
): Judgement {
  const text = `The quote ${money(price, currency)} is above the 90th percentile of ${money(p90, currency)} (${basis}).`;
  return p.aboveP90 === "ask_human" ? out("ask_human", `${text} Your policy sends this to a person.`) : out("refuse", `${text} Nine in ten recorded prices were lower.`);
}
