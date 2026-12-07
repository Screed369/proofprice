// Price guard (lead developer order, 7 Dec 2026, piece 1). Opt-in: `guard=true` on the price check.
// It restates evidence the answer already holds as "a ceiling a shopper could sign into a spending mandate": the 75th and 90th
// percentile of recorded prices, with the sample size and period. Pure and deterministic. It never invents a figure: no records
// (an official average or median, a thin sample) means no ceiling, and it says so. Evidence, not advice, and never "fair".

import { fmtMoney } from "./answer";
import type { PriceAnswer } from "./answer";
import { MIN_PUBLISH } from "./stats";

export interface GuardCeiling {
  label: string;
  percentile: 75 | 90;
  value: number;
}

export interface PriceGuard {
  /** ceiling = at least one ceiling is given; none = the evidence cannot give one (see reason). */
  status: "ceiling" | "none";
  currency: string | null;
  unit: string | null;
  ceilings: GuardCeiling[];
  n: number | null;
  period: { from: string | null; to: string | null } | null;
  /** The plain sentence to quote, or the reason there is no ceiling. */
  text: string;
  reason: string | null;
}

const none = (answer: PriceAnswer, reason: string): PriceGuard => ({
  status: "none",
  currency: answer.price?.currency ?? null,
  unit: answer.price?.unit ?? null,
  ceilings: [],
  n: answer.sample_size ?? null,
  period: answer.period ?? null,
  text: `No price ceiling: ${reason}`,
  reason,
});

/** Build the guard block from an evidence answer. Never throws; a missing basis gives status "none" with the reason. */
export function buildGuard(answer: PriceAnswer): PriceGuard {
  const p = answer.price;
  if (answer.status !== "ok" || !p) return none(answer, "the check found no usable evidence for this question.");
  const n = answer.sample_size;
  if (p.median === null || p.typical_high === null || p.typical_low === null) {
    return none(answer, "the evidence is one official figure, not a set of recorded prices, so it has no range to take a ceiling from.");
  }
  if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_PUBLISH) {
    return none(answer, `fewer than ${MIN_PUBLISH} records stand behind the figure, too few to publish a ceiling.`);
  }
  const ceilings: GuardCeiling[] = [];
  const p75 = answer.extra?.p75;
  if (typeof p75 === "number" && Number.isFinite(p75) && p75 > 0) {
    ceilings.push({ label: "75th percentile: three in four recorded prices were at or below this", percentile: 75, value: p75 });
  }
  ceilings.push({ label: "90th percentile (top of the typical range): nine in ten recorded prices were at or below this", percentile: 90, value: p.typical_high });
  const m = (v: number) => `${fmtMoney(v, p.currency)} ${p.unit}`; // formatted like the summaries: £550,000 per home
  const period = answer.period.from ? `${answer.period.from} to ${answer.period.to}` : "the period shown";
  const posted = answer.price_type === "posted_price" || answer.price_type === "posted_pump_price";
  const top = ceilings[ceilings.length - 1];
  const text =
    `A ceiling a shopper could sign into a mandate: ${m(top.value)} (90th percentile of ${n} recorded prices, ${period}; typical range ${m(p.typical_low)} to ${m(p.typical_high)}). ` +
    `Source: ${answer.source.name}, ${answer.source.publisher}. ${posted ? "The evidence is posted (displayed) prices, not prices paid. " : ""}Evidence, not advice.`;
  return { status: "ceiling", currency: p.currency, unit: p.unit, ceilings, n, period: answer.period, text, reason: null };
}
