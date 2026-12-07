// Interest rates charged on NEW loans in the euro area: the ECB's MFI interest rate statistics (MIR), from the ECB Data Portal SDMX REST API.
//   GET https://data-api.ecb.europa.eu/service/data/MIR/<series key>?format=csvdata&lastNObservations=<n>
// Series key (10 dimensions): FREQ.REF_AREA.BS_REP_SECTOR.BS_ITEM.MATURITY_NOT_IRATE.DATA_TYPE_MIR.AMOUNT_CAT.BS_COUNT_SECTOR.CURRENCY_TRANS.IR_BUS_COV
//   e.g. M.IT.B.A2C.A.R.A.2250.EUR.N = monthly, Italy, banks (MFIs), lending for house purchase, all fixation periods, annualised agreed rate,
//   all amounts, households (S.14+S.15), euro, NEW business.
// Keys and format checked live on 2026-12-07 from this workspace (curl, ECB answered 200) and with the GitHub probe (lr-mir-*): every key below was
// listed by the API for all 21 euro countries and U2 (euro area), newest month 2026-10, except where the ECB publishes no figure (IE house purchase
// fixed over 10 years, IE other-household loans by fixation, a few small-country business cells marked OBS_STATUS M with no value).
// The csvdata answer is CRLF CSV with a header row; TITLE and TITLE_COMPL hold commas inside quotes; a missing figure has an empty OBS_VALUE.
// A series the ECB does not publish answers HTTP 404 (JSON problem body), which we turn into a no_matches answer.
//
// What the ECB publishes: one average rate per country, month and loan category (weighted by the volume of new loans), compiled by the national
// central banks from the banks' reports. No count of loans or borrowers is published, so the answer is an official statistic (value, no range,
// sample_size null) and the collector stores it with n NO_COUNT. Figures are passed on exactly as published.

import { buildStatisticAnswer, PriceAnswer } from "../../lib/answer";
import { InputError, SourceError } from "../../lib/http";
import type { DailyRow, HarvestResult, SourceInfo } from "../../lib/plugin";
import { NO_COUNT } from "../../lib/stats";
import type { Fixation, LoanType } from "../../categories/loan-rates";
import { normaliseFixation, normaliseLoanType } from "../../categories/loan-rates";

export const API = "https://data-api.ecb.europa.eu/service/data/MIR/";

export const INFO: SourceInfo = {
  id: "eu-ecb-mir",
  country: "Euro area (21 countries and the euro area as a whole)",
  category: "loan-rates (interest rates on new loans: mortgages, consumer credit, business loans)",
  name: "MFI interest rate statistics (MIR), new business, ECB Data Portal",
  publisher: "European Central Bank (ECB), compiled with the national central banks of the euro area",
  what_is_recorded:
    "For each euro-area country, month and loan category: the average annualised agreed interest rate that banks charged on loans newly agreed in that month " +
    "(house purchase, consumer credit, other household loans, loans to non-financial companies by size and initial rate fixation), weighted by the amounts lent, " +
    "as reported by the banks to their national central bank. One published average per series; no count of loans is published.",
  price_type: "official_statistic",
  freshness: "Monthly, published by the ECB about five weeks after the month ends; each answer states its reference month, and the newest month the ECB holds is returned",
  licence:
    "ESCB policy on the reuse of statistics: the ESCB provides its statistics free of charge as a public good irrespective of any subsequent commercial or non-commercial use; " +
    "they may be reused free of charge on condition that the source is quoted and the statistics (including metadata) are not modified.",
  licence_url: "https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html",
  attribution: "Source: ECB statistics",
  homepage: "https://data.ecb.europa.eu/data/datasets/MIR",
  limits:
    "An average across all banks and all new loans of that kind in a country, not an offer, not one bank's rate and not the rate any one borrower will get (that depends on the borrower, " +
    "the loan size, the collateral and the bank). Rates on new business only (not on existing loans). No fees: the annualised agreed rate excludes charges. " +
    "National figures only (no regions). Business loan size bands (up to / over EUR 1 million) stand in for small and large firms. Recent months can be revised.",
};

/** ISO code -> [ECB REF_AREA, name]. EZ (the ISO reserved code for the eurozone) is the euro area as a whole (ECB U2). */
export const AREAS: Record<string, [string, string]> = {
  AT: ["AT", "Austria"], BE: ["BE", "Belgium"], BG: ["BG", "Bulgaria"], CY: ["CY", "Cyprus"], DE: ["DE", "Germany"], EE: ["EE", "Estonia"],
  ES: ["ES", "Spain"], FI: ["FI", "Finland"], FR: ["FR", "France"], GR: ["GR", "Greece"], HR: ["HR", "Croatia"], IE: ["IE", "Ireland"],
  IT: ["IT", "Italy"], LT: ["LT", "Lithuania"], LU: ["LU", "Luxembourg"], LV: ["LV", "Latvia"], MT: ["MT", "Malta"], NL: ["NL", "Netherlands"],
  PT: ["PT", "Portugal"], SI: ["SI", "Slovenia"], SK: ["SK", "Slovakia"], EZ: ["U2", "the euro area"],
};
const ISO_OF = new Map(Object.entries(AREAS).map(([iso, [ecb]]) => [ecb, iso]));

/** One loan category: the MIR dimensions that are fixed for it, and the MATURITY_NOT_IRATE code of each fixation period it is published for. */
export interface LoanDef {
  item: string; // BS_ITEM
  sector: string; // BS_COUNT_SECTOR: 2250 households, 2240 non-financial corporations
  amount: string; // AMOUNT_CAT: A all, 0 up to EUR 1M, 1 over EUR 1M
  label: string;
  fixations: Partial<Record<Fixation, string>>;
}
export const LOANS: Record<LoanType, LoanDef> = {
  house_purchase: { item: "A2C", sector: "2250", amount: "A", label: "loans to households for house purchase (mortgages)", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", "5_to_10y": "O", over_10y: "P" } },
  consumer: { item: "A2B", sector: "2250", amount: "A", label: "consumer credit to households", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", over_5y: "J" } },
  other_household: { item: "A2D", sector: "2250", amount: "A", label: "loans to households for other purposes (including sole traders)", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", over_5y: "J" } },
  business: { item: "A2A", sector: "2240", amount: "A", label: "loans to non-financial companies (all sizes)", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", over_5y: "J", "5_to_10y": "O", over_10y: "P" } },
  business_small: { item: "A2A", sector: "2240", amount: "0", label: "loans to non-financial companies of up to EUR 1 million", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", over_5y: "J" } },
  business_large: { item: "A2A", sector: "2240", amount: "1", label: "loans to non-financial companies of over EUR 1 million", fixations: { any: "A", variable_or_up_to_1y: "F", "1_to_5y": "I", over_5y: "J", "5_to_10y": "O", over_10y: "P" } },
};
export const FIXATION_LABEL: Record<Fixation, string> = {
  any: "all initial rate fixation periods",
  variable_or_up_to_1y: "floating rate or fixed for up to 1 year",
  "1_to_5y": "rate fixed for over 1 and up to 5 years",
  "5_to_10y": "rate fixed for over 5 and up to 10 years",
  over_10y: "rate fixed for over 10 years",
  over_5y: "rate fixed for over 5 years",
};
/** The ECB's composite cost-of-borrowing indicator for house purchase (MATURITY_NOT_IRATE AM), shown beside the "any" mortgage rate. */
export const COST_OF_BORROWING = "AM";

export function seriesKey(area: string, def: LoanDef, maturity: string): string {
  return `M.${area}.B.${def.item}.${maturity}.R.${def.amount}.${def.sector}.EUR.N`;
}

// ---------- reading the csvdata answer (pure) ----------

/** RFC 4180 CSV (quotes, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

export interface MirObs {
  area: string; // ECB REF_AREA
  item: string;
  maturity: string;
  amount: string;
  sector: string;
  period: string; // YYYY-MM
  /** The published figure as written by the ECB (e.g. "3.7"), kept to prove it was not changed. */
  raw: string;
  value: number;
  status: string | null; // OBS_STATUS (A normal, P provisional, E estimated, B break ...) when the answer carries attributes
  title: string | null;
}

/** Every monthly new-business observation with a figure. Throws if the answer is not the MIR csvdata we expect. */
export function parseMir(text: string): MirObs[] {
  const rows = parseCsv(text);
  const head = rows[0] ?? [];
  const col = (n: string) => head.indexOf(n);
  const need = ["REF_AREA", "BS_ITEM", "MATURITY_NOT_IRATE", "AMOUNT_CAT", "BS_COUNT_SECTOR", "IR_BUS_COV", "TIME_PERIOD", "OBS_VALUE"];
  if (need.some((n) => col(n) < 0)) throw new SourceError("The ECB Data Portal answer is not the MIR CSV we expect (columns missing).");
  const [ia, ii, im, iam, is, ib, it, iv] = need.map(col);
  const ist = col("OBS_STATUS");
  const iti = col("TITLE");
  const out: MirObs[] = [];
  for (const r of rows.slice(1)) {
    if (r[ib] !== "N" || !/^\d{4}-\d{2}$/.test(r[it] ?? "")) continue;
    const raw = (r[iv] ?? "").trim();
    const value = Number(raw);
    if (raw === "" || !Number.isFinite(value)) continue;
    out.push({
      area: r[ia], item: r[ii], maturity: r[im], amount: r[iam], sector: r[is], period: r[it], raw, value,
      status: ist >= 0 && r[ist] ? r[ist] : null,
      title: iti >= 0 && r[iti] ? r[iti] : null,
    });
  }
  return out;
}

export function shiftMonth(month: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month)!;
  const idx = Number(m[1]) * 12 + (Number(m[2]) - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function monthWords(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : month;
}

export interface Point {
  period: string;
  rate_percent: number;
  status: string | null;
}
export interface Reading {
  latest: Point;
  previous: Point | null;
  yearAgo: Point | null;
  /** Newest first. */
  history: Point[];
  title: string | null;
  costOfBorrowing: Point | null;
}

/** Pick one series (area + loan + maturity) out of parsed observations. Null when the ECB holds no figure for it. Pure. */
export function readSeries(obs: MirObs[], q: { area: string; def: LoanDef; maturity: string }): Reading | null {
  const pick = (mat: string) =>
    obs
      .filter((o) => o.area === q.area && o.item === q.def.item && o.maturity === mat && o.amount === q.def.amount && o.sector === q.def.sector)
      .sort((a, b) => (a.period < b.period ? 1 : -1));
  const mine = pick(q.maturity);
  if (!mine.length) return null;
  const pt = (o: MirObs): Point => ({ period: o.period, rate_percent: o.value, status: o.status });
  const latest = mine[0];
  const at = (p: string) => mine.find((o) => o.period === p);
  const prev = at(shiftMonth(latest.period, -1));
  const year = at(shiftMonth(latest.period, -12));
  const cob = q.maturity === "A" && q.def.item === "A2C" ? pick(COST_OF_BORROWING).find((o) => o.period === latest.period) : undefined;
  return {
    latest: pt(latest),
    previous: prev ? pt(prev) : null,
    yearAgo: year ? pt(year) : null,
    history: mine.map(pt),
    title: latest.title,
    costOfBorrowing: cob ? pt(cob) : null,
  };
}

// ---------- the answer (pure) ----------

export const UNIT = "percent per year";
export const CURRENCY = "PERCENT";

const METHOD =
  "The ECB's MFI interest rate statistics (MIR): every month each euro-area national central bank collects from its banks the annualised agreed rate on all loans newly agreed in the month, " +
  "and the ECB publishes the average weighted by the amounts lent, per country and loan category (house purchase, consumer credit, other household loans, company loans by size) and initial rate fixation period. " +
  "ProofPrice asks the ECB Data Portal for the newest month and passes the published rate on unchanged, with the month before and the same month a year earlier. One published average: no range and no count of loans.";

const STATUS_NOTE: Record<string, string> = { P: "provisional", E: "estimated", B: "a break in the series" };

export interface MirQuery {
  country: string;
  loan_type: LoanType;
  fixation: Fixation;
  months: number;
  baseUrl?: string;
  apiUrl?: string;
}

function changeWords(now: number, then: Point | null, ref: string): string | null {
  if (!then) return null;
  const d = Math.round((now - then.rate_percent) * 100) / 100;
  if (d === 0) return `unchanged on ${ref} (${then.rate_percent}%)`;
  return `${Math.abs(d)} percentage points ${d > 0 ? "higher" : "lower"} than ${ref} (${then.rate_percent}%)`;
}

function changeSentence(now: number, r: Reading): string {
  const parts = [changeWords(now, r.previous, "the month before"), changeWords(now, r.yearAgo, "a year earlier")].filter((x): x is string => !!x);
  return parts.length ? ` That is ${parts.join(" and ")}.` : "";
}

export function mirAnswer(reading: Reading | null, q: MirQuery): PriceAnswer {
  const def = LOANS[q.loan_type];
  const [ecbArea, name] = AREAS[q.country];
  const query = { country: q.country, loan_type: q.loan_type, fixation: q.fixation, ...(q.months !== 13 ? { months: q.months } : {}) };
  const base = { source: INFO, query, measure: "average" as const, currency: CURRENCY, unit: UNIT, method: METHOD, baseUrl: q.baseUrl };
  const what = `${def.label} (${FIXATION_LABEL[q.fixation]})`;
  if (!reading) {
    const none = buildStatisticAnswer({ ...base, value: null, period: { from: null, to: null }, reference_period: "", describe: () => "" });
    const others = Object.keys(def.fixations).filter((f) => f !== q.fixation && f !== "any");
    return {
      ...none,
      summary:
        `The ECB publishes no rate on new ${what} for ${name}. ` +
        (q.fixation !== "any" ? `Try fixation "any" or one of: ${others.join(", ")}; the ECB does not split every country's figure by every fixation period.` : "Try another loan_type."),
      extra: { country_name: name, ecb_series_key: seriesKey(ecbArea, def, def.fixations[q.fixation] ?? "?"), available_fixations: Object.keys(def.fixations) },
    };
  }
  const r = reading;
  const l = r.latest;
  const [y, m] = l.period.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const notes: string[] = ["Average rate on new loans across all banks in the country, not an offer and not the rate any one borrower will get."];
  if (l.status && STATUS_NOTE[l.status]) notes.push(`The ECB marks this figure as ${STATUS_NOTE[l.status]}.`);
  const pub = (p: Point | null, label: string) => (p ? { period: p.period, rate_percent: p.rate_percent, label } : null);
  return buildStatisticAnswer({
    ...base,
    value: l.rate_percent,
    period: { from: `${l.period}-01`, to: `${l.period}-${String(last).padStart(2, "0")}` },
    reference_period: l.period,
    note: notes.join(" "),
    describe: (v) =>
      `In ${monthWords(l.period)} banks in ${name} charged an average of ${v}% a year on new ${def.label} (${FIXATION_LABEL[q.fixation]}).` +
      changeSentence(v, r) +
      " Source: ECB statistics.",
    extra: {
      country_name: name,
      loan_type: q.loan_type,
      loan_type_label: def.label,
      fixation: q.fixation,
      fixation_label: FIXATION_LABEL[q.fixation],
      rate_percent: l.rate_percent,
      rate_kind: "annualised agreed rate (AAR) on new business, weighted by new loan volumes; fees excluded",
      reference_period_label: monthWords(l.period),
      previous_month: pub(r.previous, "published figure for the month before"),
      year_earlier: pub(r.yearAgo, "published figure for the same month a year earlier"),
      ...(r.costOfBorrowing
        ? {
            ecb_cost_of_borrowing: {
              period: r.costOfBorrowing.period,
              rate_percent: r.costOfBorrowing.rate_percent,
              label: "ECB composite cost-of-borrowing indicator for house purchase (published figure; weights by a moving average of volumes)",
            },
          }
        : {}),
      history: r.history.slice(0, q.months).map((h) => ({ period: h.period, rate_percent: h.rate_percent, ...(h.status && h.status !== "A" ? { status: h.status } : {}) })),
      ecb_series_key: `MIR.${seriesKey(ecbArea, def, def.fixations[q.fixation]!)}`,
      ...(r.title ? { ecb_series_title: r.title } : {}),
      dataset: { code: "MIR", title: "MFI Interest Rate Statistics", url: INFO.homepage },
      ...(q.apiUrl ? { ecb_api_url: q.apiUrl } : {}),
    },
  });
}

// ---------- the request ----------

const UA = "ProofPrice/1.0 (+https://proofprice.com; hello@proofprice.com)";

async function getText(url: string, timeoutMs: number): Promise<string | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/csv,*/*" }, signal: ctl.signal });
    if (res.status === 404) return null; // the ECB answers 404 for a series it does not publish
    if (!res.ok) throw new SourceError(`ECB Data Portal answered HTTP ${res.status}`, undefined, res.status);
    return await res.text();
  } catch (err: any) {
    if (err instanceof SourceError) throw err;
    if (err?.name === "AbortError") throw new SourceError("ECB Data Portal timed out", url);
    throw new SourceError("Could not reach the ECB Data Portal", String(err?.cause?.code ?? err?.message ?? err));
  } finally {
    clearTimeout(t);
  }
}

export interface MirInput {
  country: string;
  loan_type?: unknown;
  fixation?: unknown;
  months?: unknown;
  baseUrl?: string;
}

export function resolve(input: MirInput): MirQuery & { url: string; def: LoanDef; maturity: string } {
  const country = String(input.country ?? "").trim().toUpperCase();
  if (!AREAS[country]) throw new InputError(`ECB loan rates are available for ${Object.keys(AREAS).join(", ")} (EZ = the euro area as a whole). Not yet: ${input.country}.`);
  const loan_type = normaliseLoanType(input.loan_type);
  const fixation = normaliseFixation(input.fixation);
  const def = LOANS[loan_type];
  const maturity = def.fixations[fixation];
  if (!maturity) {
    throw new InputError(`fixation "${fixation}" is not published for loan_type ${loan_type}: use one of ${Object.keys(def.fixations).join(", ")}.`);
  }
  const months = input.months === undefined || input.months === null || input.months === "" ? 13 : Number(input.months);
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new InputError("months must be a whole number from 1 to 120.");
  const area = AREAS[country][0];
  const mats = maturity === "A" && def.item === "A2C" ? `A+${COST_OF_BORROWING}` : maturity;
  const url = `${API}${seriesKey(area, def, mats)}?format=csvdata&lastNObservations=${Math.max(13, months)}`;
  return { country, loan_type, fixation, months, baseUrl: input.baseUrl, url, def, maturity };
}

export async function ecbLoanRates(input: MirInput, o: { load?: (url: string) => Promise<string | null> } = {}): Promise<PriceAnswer> {
  const q = resolve(input);
  const load = o.load ?? ((u: string) => getText(u, 15000));
  const text = await load(q.url);
  const reading = text === null ? null : readSeries(parseMir(text), { area: AREAS[q.country][0], def: q.def, maturity: q.maturity });
  return mirAnswer(reading, { ...q, apiUrl: q.url });
}

// ---------- the collector ----------

/** One request for every loan category, fixation and country, the last 13 months, figures only (no titles). */
export const HARVEST_URL =
  `${API}M..B.A2A+A2B+A2C+A2D.A+F+I+J+O+P.R.A+0+1.2240+2250.EUR.N?format=csvdata&detail=dataonly&lastNObservations=13`;

/** Library item key for a request: "<loan_type>/<fixation>|rate" (the part after | is a tag, the stale notice names the area label). */
export const itemKey = (loan: LoanType, fix: Fixation) => `${loan}/${fix}|rate`;

/** Pure: one library row per country and published series for the newest month in the answer. Rows are dated by that month (referenceDates). */
export function harvestFromObs(obs: MirObs[], o: { minAreas?: number; minRows?: number } = {}): HarvestResult {
  let month = "";
  for (const o of obs) if (o.period > month) month = o.period;
  if (!month) throw new SourceError("The ECB MIR answer holds no usable monthly figure.");
  const rows: DailyRow[] = [];
  for (const [iso, [area]] of Object.entries(AREAS)) {
    for (const [loan, def] of Object.entries(LOANS) as [LoanType, LoanDef][]) {
      for (const [fix, mat] of Object.entries(def.fixations) as [Fixation, string][]) {
        const hit = obs.find((o) => o.area === area && o.item === def.item && o.maturity === mat && o.amount === def.amount && o.sector === def.sector && o.period === month);
        if (!hit || !(hit.value > 0)) continue;
        const v = hit.value;
        rows.push({ area: iso, item: itemKey(loan, fix), n: NO_COUNT, median: v, low: v, high: v, min: v, max: v });
      }
    }
  }
  const countries = new Set(rows.map((r) => r.area)).size;
  if (countries < (o.minAreas ?? 15) || rows.length < (o.minRows ?? 200)) {
    throw new SourceError(`Only ${rows.length} ECB loan-rate figures for ${countries} areas found for ${month}; refusing to store a partial copy.`);
  }
  return {
    date: `${month}-01`,
    currency: CURRENCY,
    unit: UNIT,
    rows,
    note: `ECB MFI interest rate statistics (new business) for ${monthWords(month)}: one published average rate per country, loan type and fixation period (no count of loans is published). Source: ECB statistics.`,
  };
}

export async function ecbHarvest(o: { load?: (url: string) => Promise<string | null> } = {}): Promise<HarvestResult> {
  const load = o.load ?? ((u: string) => getText(u, 120000));
  const text = await load(HARVEST_URL);
  if (text === null) throw new SourceError("The ECB Data Portal answered 404 for the MIR bulk request.");
  return harvestFromObs(parseMir(text));
}

/** Where a request lives in the library. */
export function ecbHistoryKey(p: { country?: unknown; loan_type?: unknown; fixation?: unknown }): { area: string; item: string; label: string } | null {
  const country = String(p.country ?? "").toUpperCase();
  if (!AREAS[country]) return null;
  let loan: LoanType;
  let fix: Fixation;
  try {
    loan = normaliseLoanType(p.loan_type);
    fix = normaliseFixation(p.fixation);
  } catch {
    return null;
  }
  if (!LOANS[loan].fixations[fix]) return null;
  return { area: country, item: itemKey(loan, fix), label: `average rate on new ${LOANS[loan].label} in ${AREAS[country][1]} (${FIXATION_LABEL[fix]})` };
}
