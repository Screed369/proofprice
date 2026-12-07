/** The parts of a ProofPrice answer this kit reads. Everything else in an answer is passed through untouched. */

export interface GuardCeiling {
  label: string;
  percentile: 75 | 90;
  value: number;
}

export interface PriceGuardBlock {
  status: "ceiling" | "none";
  currency: string | null;
  unit: string | null;
  ceilings: GuardCeiling[];
  n: number | null;
  period: { from: string | null; to: string | null } | null;
  text: string;
  reason: string | null;
}

export interface PriceAnswerLike {
  status: "ok" | "insufficient_data" | "no_matches" | (string & {});
  price?: { currency: string; unit: string; median: number | null; typical_low: number | null; typical_high: number | null } | null;
  sample_size?: number | null;
  period?: { from: string | null; to: string | null };
  price_type?: string;
  reliability?: string;
  data_age_days?: number | null;
  as_of?: string;
  source?: { id?: string; name?: string; publisher?: string; licence?: string; attribution?: string };
  extra?: { price_guard?: PriceGuardBlock; stale?: boolean; [k: string]: unknown };
  [k: string]: unknown;
}

/** The result of a price check (the body of GET /api/v1/check, or structuredContent of pricepaid_check_price). */
export interface CheckResultLike {
  verdict: string;
  summary: string;
  answer: PriceAnswerLike;
  notice?: string;
  [k: string]: unknown;
}

export interface Quote {
  price: number;
  /** ISO currency code such as EUR. When given it must match the evidence: ProofPrice never converts. */
  currency?: string;
  /** Unit such as "per month". When given it must match the evidence. */
  unit?: string;
}

export type Decision = "pay" | "ask_human" | "refuse";

export interface Policy {
  /** Highest ceiling you pay without asking anyone. Default "p75". */
  payUpTo?: "p75" | "p90";
  /** What to do above the 90th percentile. Default "refuse". "ask_human" lets a person decide. */
  aboveP90?: "refuse" | "ask_human";
  /** Fewer records than this counts as thin evidence and goes to a human. Default 20. */
  minSampleSize?: number;
  /** Data older than this many days counts as stale and goes to a human. Default 400. */
  maxDataAgeDays?: number;
}

export interface Judgement {
  decision: Decision;
  reason: string;
  /** The figures the decision rests on, when there were any. */
  evidence: {
    p75: number | null;
    p90: number | null;
    n: number | null;
    currency: string | null;
    unit: string | null;
    period: { from: string | null; to: string | null } | null;
    source: string | null;
  };
}
