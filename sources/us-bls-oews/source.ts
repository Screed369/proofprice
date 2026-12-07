// United States: wages by occupation and area from the BLS Occupational Employment and Wage Statistics (OEWS), May 2025 estimates
// (released May 2026). Format checked on 2026-12-07 from this workspace (curl, BLS answered 200) and with the GitHub probe (wg-oews-*):
//   https://www.bls.gov/oes/tables.htm                       lists the newest edition's files (special-requests/oesmYYnat.zip ...)
//   https://www.bls.gov/oes/special-requests/oesm25nat.zip   280 KB: oesm25nat/national_M2025_dl.xlsx (U.S., every occupation level)
//   https://www.bls.gov/oes/special-requests/oesm25st.zip    7.6 MB: oesm25st/state_M2025_dl.xlsx (50 states, DC, GU, PR, VI)
//   https://www.bls.gov/oes/special-requests/oesm25ma.zip     40 MB: oesm25ma/MSA_M2025_dl.xlsx (393 metro areas; BOS_ file = nonmetro, unused)
// Each workbook's first sheet has one row per area and occupation with the columns AREA, AREA_TITLE, AREA_TYPE, PRIM_STATE, ..., OCC_CODE,
// OCC_TITLE, O_GROUP, TOT_EMP, ..., H_MEAN, A_MEAN, MEAN_PRSE, H_PCT10, H_PCT25, H_MEDIAN, H_PCT75, H_PCT90, A_PCT10 ... A_PCT90, ANNUAL, HOURLY.
// BLS marks "*" for a wage estimate that is not available and "#" for a wage at or above its top-code (the figure is not published);
// ANNUAL = TRUE means only annual wages are released (teachers, pilots ...), HOURLY = TRUE only hourly ones (actors, musicians ...).
//
// We never download the files per request. The daily collector (harvest, on GitHub Actions) reads the three files and keeps, for the U.S.,
// every state and territory and the 50 largest metro areas, the published median and 10th and 90th percentile of every occupation, per
// year and per hour, in the price library (aggregates only: BLS itself publishes only area-occupation estimates). Requests are answered
// from that copy. BLS states employment (TOT_EMP), not the number of survey responses behind a wage, so sample_size is null and the
// library stores n NO_COUNT.

import { buildStatisticAnswer, fmtMoney, PriceAnswer } from "../../lib/answer";
import { SourceError } from "../../lib/http";
import { readMeta, readRowsOnDates } from "../../lib/library/store";
import type { DailyRow, HarvestResult, SourceInfo } from "../../lib/plugin";
import { NO_COUNT } from "../../lib/stats";
import { readXlsx, unzipAll, type Cell } from "../../categories/rent/xlsx";
import { normaliseMeasure, type Measure } from "../../categories/wages";
import { METROS, OCCUPATIONS, STATES } from "./lists";

export const INFO: SourceInfo = {
  id: "us-bls-oews",
  country: "US (United States)",
  category: "wages (pay by occupation and area)",
  name: "Occupational Employment and Wage Statistics (OEWS), May 2025 estimates",
  publisher: "U.S. Bureau of Labor Statistics (BLS)",
  what_is_recorded:
    "For each area (the U.S., a state or territory, a metropolitan area) and occupation (Standard Occupational Classification), the wage percentiles (10th, 25th, median, 75th, 90th) and mean that BLS estimates " +
    "from its semi-annual survey of about 1.1 million employer establishments, per hour and per year, with the estimated employment. Wages are straight-time gross pay before deductions, excluding overtime and most bonuses; " +
    "the self-employed and owners are not covered. Area-occupation estimates only; never one employer or one worker.",
  price_type: "official_statistic",
  freshness: "Yearly: BLS releases the May estimates the following spring (May 2025 estimates released May 2026); our copy is refreshed daily and each answer states its reference month",
  licence:
    "Public domain. BLS states: \"The Bureau of Labor Statistics (BLS) is a Federal government agency and everything that we publish, both in hard copy and electronically, is in the public domain, " +
    "except for previously copyrighted photographs and illustrations. You are free to use our public domain material without specific permission, although we do ask that you cite the Bureau of Labor Statistics as the source.\"",
  licence_url: "https://www.bls.gov/opub/copyright-information.htm",
  attribution:
    "Source: U.S. Bureau of Labor Statistics, Occupational Employment and Wage Statistics (OEWS), May 2025, https://www.bls.gov/oes/ . Public domain; BLS asks that it is cited as the source. " +
    "Figures are passed on as published. ProofPrice is not endorsed by BLS.",
  homepage: "https://www.bls.gov/oes/tables.htm",
  limits:
    "Survey estimates of what employers pay employees, not job adverts or offers and not what any one person earns. Straight-time wages only: overtime, most bonuses, tips beyond the base and benefits are not included, " +
    "and the self-employed are not covered. BLS pools six survey panels over three years and ages them to the May reference month, so they lag the market by a year or more. " +
    "Some cells are not published (too few responses, or a wage above BLS's top-code, shown as #); some occupations are published only per year (teachers, pilots) or only per hour (actors, musicians). " +
    "ProofPrice holds the U.S., every state and territory and the 50 largest metro areas; BLS's 25th and 75th percentiles and mean are in its tables. BLS warns that comparing estimates across years is limited.",
  method_version: "1",
};

export const TABLES_URL = "https://www.bls.gov/oes/tables.htm";
export const zipUrl = (yy: string, kind: "nat" | "st" | "ma") => `https://www.bls.gov/oes/special-requests/oesm${yy}${kind}.zip`;
/** BLS asks every download to carry a User-Agent with contact details. */
export const BLS_USER_AGENT = "ProofPrice/1.0 (hello@proofprice.com)";
export const CURRENCY = "USD";
export const UNIT: Record<Measure, string> = { annual: "per year", hourly: "per hour" };
export const DEFAULT_MEASURE: Measure = "annual";
export const NATIONAL = "US";

// ---------- reading the workbook rows (pure) ----------

export interface Wages {
  p10: number | null;
  p25: number | null;
  median: number | null;
  p75: number | null;
  p90: number | null;
  mean: number | null;
  /** Percentiles BLS marks "#" (at or above its top-code, not published). */
  topCoded: string[];
}

export interface OewsRecord {
  /** Library area key: "US", a postal code ("CA") or "M" + CBSA code ("M35620"). */
  area: string;
  areaCode: string;
  areaTitle: string;
  areaType: string; // 1 U.S., 2 state, 3 territory, 4 metro, 6 nonmetro
  occ: string;
  title: string;
  group: string;
  employment: number | null;
  annual: Wages | null;
  hourly: Wages | null;
}

const COLS = ["AREA", "AREA_TITLE", "AREA_TYPE", "PRIM_STATE", "OCC_CODE", "OCC_TITLE", "O_GROUP", "TOT_EMP"] as const;

/** A published wage: a number. "*" (not available), "#" (top-coded), "" and anything else are null. */
export function wageCell(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) && c > 0 ? c : null;
  if (typeof c === "string" && /^\d+(\.\d+)?$/.test(c.trim().replace(/,/g, ""))) return Number(c.trim().replace(/,/g, ""));
  return null;
}

/** Library area key for a BLS area: U.S. -> "US", state or territory -> its postal code, metro -> "M" + CBSA code. Null for other areas. */
export function areaKey(areaType: string, areaCode: string, primState: string): string | null {
  if (areaType === "1") return NATIONAL;
  if (areaType === "2" || areaType === "3") return /^[A-Z]{2}$/.test(primState) ? primState : null;
  if (areaType === "4") return /^\d{5}$/.test(areaCode) ? `M${areaCode}` : null;
  return null;
}

/** Every cross-industry area-occupation row of one OEWS workbook sheet (header row first). Throws if the columns are not the OEWS ones. */
export function parseOewsRows(rows: Cell[][]): OewsRecord[] {
  const head = (rows[0] ?? []).map((h) => String(h ?? "").trim().toUpperCase());
  const col = (n: string) => head.indexOf(n);
  const need = [...COLS, "H_MEDIAN", "A_MEDIAN", "H_PCT10", "H_PCT90", "A_PCT10", "A_PCT90"];
  const missing = need.filter((n) => col(n) < 0);
  if (missing.length) throw new SourceError(`The BLS OEWS file is not in the format we expect (columns missing: ${missing.join(", ")}).`);
  const ic = Object.fromEntries(head.map((h, i) => [h, i]));
  const naics = col("NAICS");
  const wages = (r: Cell[], p: "A" | "H"): Wages | null => {
    const get = (n: string) => (ic[n] === undefined ? null : r[ic[n]]);
    const pick = (n: string) => wageCell(get(n));
    const w: Wages = {
      p10: pick(`${p}_PCT10`), p25: pick(`${p}_PCT25`), median: pick(`${p}_MEDIAN`), p75: pick(`${p}_PCT75`), p90: pick(`${p}_PCT90`), mean: pick(`${p}_MEAN`),
      topCoded: (["PCT10", "PCT25", "MEDIAN", "PCT75", "PCT90"] as const).filter((n) => String(get(`${p}_${n}`) ?? "").trim() === "#").map((n) => n.toLowerCase()),
    };
    return w.median === null && w.topCoded.length === 0 && w.mean === null ? null : w;
  };
  const out: OewsRecord[] = [];
  for (const r of rows.slice(1)) {
    if (!r || !r.length) continue;
    if (naics >= 0 && r[naics] !== null && String(r[naics]) !== "000000") continue; // cross-industry only
    const s = (n: string) => String(r[ic[n]] ?? "").trim();
    const occ = s("OCC_CODE");
    if (!/^\d{2}-\d{4}$/.test(occ)) continue;
    const area = areaKey(s("AREA_TYPE"), s("AREA"), s("PRIM_STATE"));
    if (!area) continue;
    const emp = r[ic.TOT_EMP];
    out.push({
      area, areaCode: s("AREA"), areaTitle: s("AREA_TITLE"), areaType: s("AREA_TYPE"), occ, title: s("OCC_TITLE"), group: s("O_GROUP"),
      employment: typeof emp === "number" ? emp : null,
      annual: wages(r, "A"), hourly: wages(r, "H"),
    });
  }
  return out;
}

// ---------- the library rows (pure) ----------

/** Library item key: "<SOC code>|<measure>", e.g. "15-1252|annual". */
export const itemKey = (occ: string, measure: Measure) => `${occ}|${measure}`;

/** A metro library key ("M" + 5-digit CBSA code; state keys such as "MA" are two letters). */
export const isMetroKey = (k: string) => /^M\d{5}$/.test(k);

export const HELD_METROS = new Set(METROS.map(([code]) => `M${code}`));

/** One library row per area, occupation and measure with a published median: median, 10th and 90th percentile (0 = not published:
 *  top-coded or not available), min and max repeating the 10th and 90th percentile. n NO_COUNT (BLS gives no response count).
 *  Keeps the U.S., states and territories, and the held metro areas. A code BLS lists twice (broad and detailed) is stored once. */
export function libraryRows(records: OewsRecord[], o: { metros?: Set<string> } = {}): DailyRow[] {
  const metros = o.metros ?? HELD_METROS;
  const seen = new Set<string>();
  const rows: DailyRow[] = [];
  for (const rec of records) {
    if (isMetroKey(rec.area) && !metros.has(rec.area)) continue;
    for (const m of ["annual", "hourly"] as Measure[]) {
      const w = rec[m];
      if (!w || w.median === null) continue;
      const key = `${rec.area}::${rec.occ}::${m}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const low = w.p10 ?? 0;
      const high = w.p90 ?? 0;
      rows.push({ area: rec.area, item: itemKey(rec.occ, m), n: NO_COUNT, median: w.median, low, high, min: low, max: high });
    }
  }
  return rows;
}

// ---------- matching words to an occupation and an area (pure) ----------

export interface Occupation {
  code: string;
  title: string;
  level: string;
  employment: number;
}
export const OCC_LIST: Occupation[] = OCCUPATIONS.map(([code, title, level, employment]) => ({ code, title, level, employment }));
const OCC_BY_CODE = new Map(OCC_LIST.map((o) => [o.code, o]));

const STOP = new Set(["and", "of", "the", "a", "an", "in", "for", "or", "except", "all", "other", "job", "jobs", "pay", "salary", "wage", "wages"]);

/** Lower-case word stems: plurals folded ("nurses" -> "nurse", "secretaries" -> "secretary"), punctuation dropped. */
export function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** Everyday words that do not appear in BLS titles. */
const OCC_ALIASES: Record<string, string> = {
  "software engineer": "15-1252", developer: "15-1252", "software dev": "15-1252", programmer: "15-1251", coder: "15-1251",
  nurse: "29-1141", rn: "29-1141", lpn: "29-2061", lvn: "29-2061",
  "truck driver": "53-3032", trucker: "53-3032", "lorry driver": "53-3032", "hgv driver": "53-3032",
  "family doctor": "29-1215", "police officer": "33-3051", cop: "33-3051",
  attorney: "23-1011", solicitor: "23-1011", "teacher": "25-2021", "primary teacher": "25-2021", "high school teacher": "25-2031",
  "secondary teacher": "25-2031", "data scientist": "15-2051", "web developer": "15-1254", "it support": "15-1232",
  mechanic: "49-3023", "car mechanic": "49-3023", builder: "47-2061", "construction worker": "47-2061", carer: "31-1122", "care worker": "31-1122",
  "waiter": "35-3031", waitress: "35-3031", "bartender": "35-3011", "cleaner": "37-2011", janitor: "37-2011",
};

export interface OccMatch {
  match: Occupation | null;
  /** Other occupations the words also fit (best first), or the closest ones when nothing fits. */
  others: Occupation[];
  how: "code" | "title" | "alias" | "words" | "none";
}

const LEVEL_RANK: Record<string, number> = { detailed: 0, broad: 1, minor: 2, major: 3, total: 4 };

/** Match free text or a SOC code to one BLS occupation (pure). */
export function matchOccupation(raw: string): OccMatch {
  const text = raw.trim();
  const code = /^(\d{2})-?(\d{4})$/.exec(text.replace(/\s+/g, ""));
  if (code) {
    const hit = OCC_BY_CODE.get(`${code[1]}-${code[2]}`) ?? null;
    return { match: hit, others: hit ? [] : OCC_LIST.filter((o) => o.code.startsWith(`${code[1]}-${code[2].slice(0, 2)}`)).slice(0, 5), how: hit ? "code" : "none" };
  }
  const q = words(text);
  if (!q.length) return { match: null, others: [], how: "none" };
  const qs = q.join(" ");
  const exact = OCC_LIST.filter((o) => words(o.title).join(" ") === qs).sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
  const fits = OCC_LIST.filter((o) => {
    const t = new Set(words(o.title));
    return q.every((w) => t.has(w));
  }).sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || b.employment - a.employment);
  if (exact.length) return { match: exact[0], others: fits.filter((o) => o.code !== exact[0].code).slice(0, 5), how: "title" };
  const alias = OCC_ALIASES[qs] ?? OCC_ALIASES[text.toLowerCase().trim()];
  if (alias && OCC_BY_CODE.has(alias)) {
    const hit = OCC_BY_CODE.get(alias)!;
    return { match: hit, others: fits.filter((o) => o.code !== hit.code).slice(0, 5), how: "alias" };
  }
  if (fits.length) return { match: fits[0], others: fits.slice(1, 6), how: "words" };
  // Nothing fits every word: the closest titles by words shared (a word also counts when one is the start of the other).
  const scored = OCC_LIST.map((o) => {
    const t = words(o.title);
    const score = q.filter((w) => t.some((x) => x === w || (w.length >= 4 && (x.startsWith(w) || w.startsWith(x)) && Math.min(x.length, w.length) >= 4))).length;
    return { o, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || LEVEL_RANK[a.o.level] - LEVEL_RANK[b.o.level] || b.o.employment - a.o.employment);
  return { match: null, others: scored.slice(0, 5).map((s) => s.o), how: "none" };
}

export interface AreaMatch {
  /** Library area key, or null when nothing fits. */
  key: string | null;
  name: string;
  kind: "national" | "state" | "metro" | "none";
  /** Close metro areas or states when nothing fits. */
  suggestions: string[];
}

const NATIONAL_WORDS = new Set(["", "us", "usa", "u s", "united states", "united states of america", "america", "national", "nationwide", "whole country", "all"]);
const METRO_ALIASES: Record<string, string> = { nyc: "35620", "new york city": "35620", "los angeles": "31080", sf: "41860", "bay area": "41860", "washington dc": "47900" };

/** Match an area to the library key (pure): the U.S., a state or territory (postal code or name), or one of the held metro areas (CBSA code or name words). */
export function matchArea(raw: string | undefined): AreaMatch {
  const text = (raw ?? "").trim();
  const low = text.toLowerCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();
  if (NATIONAL_WORDS.has(low)) return { key: NATIONAL, name: "the United States", kind: "national", suggestions: [] };
  if (/^[A-Za-z]{2}$/.test(text) && text === text.toUpperCase() && STATES[text]) return { key: text, name: STATES[text][1], kind: "state", suggestions: [] };
  const byName = Object.entries(STATES).find(([, [, n]]) => n.toLowerCase() === low);
  if (byName) return { key: byName[0], name: byName[1][1], kind: "state", suggestions: [] };
  if (/^[A-Za-z]{2}$/.test(text) && STATES[text.toUpperCase()]) return { key: text.toUpperCase(), name: STATES[text.toUpperCase()][1], kind: "state", suggestions: [] };
  const metroCode = /^M?(\d{5})$/i.exec(text)?.[1] ?? METRO_ALIASES[low];
  if (metroCode) {
    const m = METROS.find(([c]) => c === metroCode);
    if (m) return { key: `M${m[0]}`, name: `the ${m[1]} metro area`, kind: "metro", suggestions: [] };
    return { key: null, name: text, kind: "none", suggestions: METROS.slice(0, 5).map(([, n]) => n) };
  }
  const q = words(low.replace(/\bmetro( area)?\b|\bmsa\b|\bcity of\b/g, " "));
  if (q.length) {
    const hit = METROS.find(([, n]) => {
      const t = new Set(words(n));
      return q.every((w) => t.has(w));
    });
    if (hit) return { key: `M${hit[0]}`, name: `the ${hit[1]} metro area`, kind: "metro", suggestions: [] };
  }
  const close = [
    ...Object.values(STATES).map(([, n]) => n),
    ...METROS.map(([, n]) => n),
  ].filter((n) => q.some((w) => w.length >= 3 && words(n).some((x) => x.startsWith(w) || w.startsWith(x))));
  return { key: null, name: text, kind: "none", suggestions: close.slice(0, 5) };
}

// ---------- the answer (pure) ----------

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function monthWords(date: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(date);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : date;
}

const METHOD =
  "The U.S. Bureau of Labor Statistics' Occupational Employment and Wage Statistics: a survey of about 1.1 million employer establishments over three years (six semi-annual panels), " +
  "aged to the May reference month, gives for each area and occupation the 10th, 25th, 50th (median), 75th and 90th percentile and the mean of employees' straight-time wages, per hour and per year. " +
  "ProofPrice copies the national, state and metro files once a day and passes on the published median and 10th to 90th percentile unchanged. BLS states employment, not the number of responses, so there is no sample size.";

export interface Figure {
  median: number;
  p10: number | null;
  p90: number | null;
}

export interface WageReading {
  date: string; // YYYY-MM-DD the library dates the edition by (the reference month)
  figure: Figure | null;
  /** The same occupation's figure for the other measure (to say "BLS publishes only annual wages for ..."). */
  otherMeasure: Figure | null;
  /** The national figure for comparison when the area is a state or metro. */
  national: Figure | null;
}

export interface WageQuery {
  occupation: string;
  area?: string;
  measure: Measure;
  baseUrl?: string;
}

function rangeWords(f: Figure, cur: string): string {
  if (f.p10 !== null && f.p90 !== null) return ` The middle 80% earned between ${fmtMoney(f.p10, cur)} and ${fmtMoney(f.p90, cur)}.`;
  if (f.p10 !== null) return ` The lowest-paid 10% earned under ${fmtMoney(f.p10, cur)}; BLS does not publish the 90th percentile here (above its top-code).`;
  return "";
}

function noMatch(q: WageQuery, summary: string, extra: Record<string, unknown>): PriceAnswer {
  const none = buildStatisticAnswer({
    source: INFO, query: queryOf(q), value: null, measure: "median", currency: CURRENCY, unit: UNIT[q.measure], method: METHOD,
    period: { from: null, to: null }, reference_period: "", describe: () => "", baseUrl: q.baseUrl,
  });
  return { ...none, summary, extra };
}

function queryOf(q: WageQuery): Record<string, unknown> {
  return { country: "US", occupation: q.occupation, ...(q.area ? { area: q.area } : {}), measure: q.measure };
}

const occBrief = (o: Occupation) => ({ code: o.code, title: o.title, level: o.level });

export function wageAnswer(q: WageQuery, occ: OccMatch, area: AreaMatch, reading: WageReading | null): PriceAnswer {
  if (!occ.match) {
    const close = occ.others.map((o) => `${o.title} (${o.code})`);
    return noMatch(
      q,
      `No BLS occupation matches "${q.occupation}". ` +
        (close.length ? `Closest titles: ${close.join("; ")}. Ask again with one of these titles or codes.` : "Try a common job title such as 'registered nurse', 'electrician' or 'software developer', or a SOC code such as '15-1252'."),
      { close_matches: occ.others.map(occBrief) },
    );
  }
  const o = occ.match;
  if (!area.key) {
    return noMatch(
      q,
      `"${area.name}" is not an area ProofPrice holds for U.S. wages: give a state or territory (code such as 'CA' or name), one of the 50 largest metro areas (name such as 'Chicago' or CBSA code), or leave area out for the whole country.` +
        (area.suggestions.length ? ` Close matches: ${area.suggestions.join("; ")}.` : ""),
      { occupation_code: o.code, occupation_title: o.title, area_suggestions: area.suggestions },
    );
  }
  const where = area.kind === "national" ? "the United States" : area.name;
  if (!reading || !reading.figure) {
    const other: Measure = q.measure === "annual" ? "hourly" : "annual";
    const why = reading?.otherMeasure
      ? `BLS publishes only ${other} wages for ${o.title} in ${where}` +
        (other === "annual"
          ? " (as it does for occupations paid by the year that work fewer than 2,080 hours, such as teachers and pilots)"
          : " (as it does for occupations paid by the hour that rarely work all year, such as actors and musicians)") +
        `: ask with measure "${other}".`
      : `BLS publishes no ${q.measure} wage for ${o.title} (${o.code}) in ${where}: the estimate is not available there (too few survey responses) or the wage is above BLS's top-code.` +
        (area.kind !== "national" ? " Try the whole country or a larger area." : "");
    return noMatch(q, why, { occupation_code: o.code, occupation_title: o.title, area_name: where, other_matches: occ.others.map(occBrief) });
  }
  const f = reading.figure;
  const ref = reading.date.slice(0, 7);
  const [y, m] = ref.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cur = CURRENCY;
  const per = q.measure === "annual" ? "a year" : "an hour";
  const notes = [
    "Employer survey estimate of employees' straight-time pay (no overtime, most bonuses or benefits; self-employed not covered), pooled over three years and aged to the reference month.",
  ];
  if (occ.how === "words" || occ.how === "alias") notes.push(`"${q.occupation}" was matched to the BLS occupation ${o.title} (${o.code}).`);
  if (f.p90 === null) notes.push("The 90th percentile is above BLS's top-code and not published.");
  const nat = reading.national;
  return buildStatisticAnswer({
    source: INFO,
    query: queryOf(q),
    value: f.median,
    measure: "median",
    currency: cur,
    unit: UNIT[q.measure],
    low: f.p10,
    high: f.p90,
    period: { from: `${ref}-01`, to: `${ref}-${String(last).padStart(2, "0")}` },
    reference_period: ref,
    sample_size: null,
    note: notes.join(" "),
    method: METHOD,
    baseUrl: q.baseUrl,
    describe: (v) =>
      `In ${monthWords(ref)}, ${o.title} in ${where} were paid a median of ${fmtMoney(v, cur)} ${per}.` +
      rangeWords(f, cur) +
      (nat && area.kind !== "national" ? ` The U.S. median for this occupation was ${fmtMoney(nat.median, cur)}.` : ""),
    extra: {
      occupation_code: o.code,
      occupation_title: o.title,
      occupation_level: o.level,
      matched_by: occ.how,
      ...(occ.others.length ? { other_matches: occ.others.map(occBrief) } : {}),
      area_key: area.key,
      area_name: where,
      area_kind: area.kind,
      measure: q.measure,
      percentiles: { p10: f.p10, p50: f.median, p90: f.p90 },
      ...(nat && area.kind !== "national" ? { us_median: nat.median, us_percentiles: { p10: nat.p10, p50: nat.median, p90: nat.p90 } } : {}),
      wage_definition: "straight-time gross pay before deductions; excludes overtime, most bonuses, benefits and the self-employed",
      reference_period_label: `${monthWords(ref)} estimates`,
      dataset: { title: "OEWS May 2025 national, state and metropolitan area tables", url: INFO.homepage },
    },
  });
}

// ---------- the request ----------

let cache: { stamp: string; rows: Map<string, { median: number; low: number; high: number }> } | null = null;

/** Every row of the newest edition in the library, keyed "area|item". Read once per deployment and kept (the library is fixed per deployment). */
function editionRows(date: string, stamp: string) {
  if (cache?.stamp === stamp) return cache.rows;
  const rows = new Map<string, { median: number; low: number; high: number }>();
  for (const r of readRowsOnDates(INFO.id, [date])) if (r.date === date) rows.set(`${r.area}|${r.item}`, { median: r.median, low: r.low, high: r.high });
  cache = { stamp, rows };
  return rows;
}

const figureOf = (r: { median: number; low: number; high: number } | undefined): Figure | null =>
  r && r.median > 0 ? { median: r.median, p10: r.low > 0 ? r.low : null, p90: r.high > 0 ? r.high : null } : null;

export interface OewsInput {
  occupation: string;
  area?: string;
  measure?: unknown;
  baseUrl?: string;
}

export async function usWages(input: OewsInput): Promise<PriceAnswer> {
  const measure = normaliseMeasure(input.measure) ?? DEFAULT_MEASURE;
  const q: WageQuery = { occupation: input.occupation.trim(), area: input.area?.trim() || undefined, measure, baseUrl: input.baseUrl };
  const occ = matchOccupation(q.occupation);
  const area = matchArea(q.area);
  if (!occ.match || !area.key) return wageAnswer(q, occ, area, null);
  const meta = readMeta(INFO.id);
  if (!meta?.last_date) throw new SourceError("Not yet available: ProofPrice copies the BLS wage tables daily; data appears after the next collection.");
  const rows = editionRows(meta.last_date, `${meta.last_date}|${meta.last_harvest_at ?? ""}`);
  const other: Measure = measure === "annual" ? "hourly" : "annual";
  const reading: WageReading = {
    date: meta.last_date,
    figure: figureOf(rows.get(`${area.key}|${itemKey(occ.match.code, measure)}`)),
    otherMeasure: figureOf(rows.get(`${area.key}|${itemKey(occ.match.code, other)}`)),
    national: area.key === NATIONAL ? null : figureOf(rows.get(`${NATIONAL}|${itemKey(occ.match.code, measure)}`)),
  };
  return wageAnswer(q, occ, area, reading);
}

// ---------- the collector ----------

async function download(url: string, timeoutMs: number): Promise<Buffer> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "user-agent": BLS_USER_AGENT }, signal: ctl.signal });
    if (!res.ok) throw new SourceError(`BLS answered HTTP ${res.status} for ${url}`, undefined, res.status);
    return Buffer.from(await res.arrayBuffer());
  } catch (err: any) {
    if (err instanceof SourceError) throw err;
    if (err?.name === "AbortError") throw new SourceError(`BLS timed out (${url})`, url);
    throw new SourceError("Could not reach BLS", String(err?.cause?.code ?? err?.message ?? err));
  } finally {
    clearTimeout(t);
  }
}

/** The newest edition's two-digit year from the tables page (pure), e.g. "25" for oesm25nat.zip. */
export function newestEdition(html: string): string | null {
  const years = [...html.matchAll(/special-requests\/oesm(\d{2})nat\.zip/g)].map((m) => m[1]).sort();
  return years.length ? years[years.length - 1] : null;
}

/** Read the OEWS data workbook inside one BLS zip (pure): the *_M<year>_dl.xlsx entry (not the BOS_ nonmetro one). */
export function readZip(zip: Buffer): { year: string; records: OewsRecord[] } {
  const files = unzipAll(zip);
  const entry = [...files.keys()].find((n) => /(^|\/)(national|state|MSA)_M\d{4}_dl\.xlsx$/i.test(n));
  if (!entry) throw new SourceError(`The BLS zip holds no OEWS data workbook (found: ${[...files.keys()].join(", ").slice(0, 200)}).`);
  const year = /_M(\d{4})_dl/i.exec(entry)![1];
  const sheets = readXlsx(files.get(entry)!);
  const sheet = sheets.find((s) => (s.rows[0] ?? []).some((c) => String(c ?? "").trim().toUpperCase() === "OCC_CODE"));
  if (!sheet) throw new SourceError(`${entry} has no sheet with an OCC_CODE column.`);
  return { year, records: parseOewsRows(sheet.rows) };
}

/** Pure: the library day for one edition, with checks that every part is there. */
export function harvestResult(year: string, parts: OewsRecord[][], o: { minNational?: number; minStates?: number; minMetros?: number } = {}): HarvestResult {
  const rows = parts.flatMap((p) => libraryRows(p));
  const national = rows.filter((r) => r.area === NATIONAL).length;
  const states = new Set(rows.filter((r) => /^[A-Z]{2}$/.test(r.area) && r.area !== NATIONAL).map((r) => r.area)).size;
  const metros = new Set(rows.filter((r) => isMetroKey(r.area)).map((r) => r.area)).size;
  if (national < (o.minNational ?? 1000) || states < (o.minStates ?? 50) || metros < (o.minMetros ?? 45)) {
    throw new SourceError(`Only ${national} national rows, ${states} states and ${metros} metro areas in the BLS OEWS ${year} files; refusing to store a partial copy.`);
  }
  return {
    date: `${year}-05-01`,
    currency: CURRENCY,
    unit: "per year (items ending |annual) or per hour (items ending |hourly)",
    rows,
    note: `BLS OEWS May ${year} estimates: median and 10th and 90th percentile wage per occupation for the U.S., ${states} states and territories and ${metros} metro areas (no response count is published; 0 = percentile not published). Source: U.S. Bureau of Labor Statistics.`,
  };
}

export async function oewsHarvest(o: { load?: (url: string) => Promise<Buffer> } = {}): Promise<HarvestResult> {
  const load = o.load ?? ((u: string) => download(u, 180000));
  let yy = "25";
  try {
    yy = newestEdition((await load(TABLES_URL)).toString("utf8")) ?? yy;
  } catch {
    // keep the last known edition: the files stay at their fixed addresses
  }
  const parts: OewsRecord[][] = [];
  let year = "";
  for (const kind of ["nat", "st", "ma"] as const) {
    const r = readZip(await load(zipUrl(yy, kind)));
    year = r.year;
    parts.push(r.records);
  }
  return harvestResult(year, parts);
}

/** Where a request lives in the library. */
export function oewsHistoryKey(p: { occupation?: unknown; area?: unknown; measure?: unknown }): { area: string; item: string; label: string } | null {
  const occ = matchOccupation(String(p.occupation ?? ""));
  const area = matchArea(p.area === undefined || p.area === null ? undefined : String(p.area));
  if (!occ.match || !area.key) return null;
  let measure: Measure = DEFAULT_MEASURE;
  try {
    measure = normaliseMeasure(p.measure) ?? DEFAULT_MEASURE;
  } catch {
    return null;
  }
  return { area: area.key, item: itemKey(occ.match.code, measure), label: `${measure} median wage of ${occ.match.title} in ${area.kind === "national" ? "the United States" : area.name}` };
}
