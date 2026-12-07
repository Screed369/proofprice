// United Kingdom: pay by occupation and region from the ONS Annual Survey of Hours and Earnings (ASHE), 2026 provisional (released Oct 2026).
// Format checked on 2026-12-07 from this workspace (curl, ONS answered 200):
//   dataset pages https://www.ons.gov.uk/employmentandlabourmarket/peopleinwork/earningsandworkinghours/datasets/occupation4digitsoc2010ashetable14
//             and .../datasets/regionbyoccupation4digitsoc2010ashetable15 (the "soc2010" in the address is ONS's; the tables are SOC 2020)
//   each lists its editions as /file?uri=.../<year>provisional/ashetable14<year>provisional.zip (and <year>revised a year later).
//   Table 14 zip (9.7 MB): "PROV - Occupation  SOC20 (4) Table 14.7a   Annual pay - Gross 2026.xlsx", "... Table 14.5a   Hourly Pay - Gross 2026.xlsx" ...
//   Table 15 zip (67 MB): "Table 15 (4)/Work Region Occupation SOC20 (4) Table 15.7a   Annual pay - Gross 2026.xlsx", "... 15.5a ..." (and a (3) folder).
// Each workbook has sheets All, Male, Female, Full-Time, Part-Time ...; a header row "Description, Code, (thousand), Median, change, Mean, change,
// 10, 20, 25, 30, 40, 60, 70, 75, 80, 90" (the numbers are percentiles); codes are written with a leading apostrophe ("'5241"); Table 15
// descriptions start with the region ("London, Electricians and electrical fitters"). "x" = unreliable or suppressed, ":" = not applicable.
// In the 2026 provisional Table 15 ONS publishes no percentiles for regions (all "x"), so regional answers carry the median only.
//
// We use the Full-Time sheets (ONS's headline basis): gross annual pay (table .7a; employees in the same job for at least a year, tax year
// ending 5 April) and gross hourly pay (.5a; April). The daily collector stores, for the UK and each region, the published median and
// 10th and 90th percentile per occupation in the price library (aggregates only); requests are answered from that copy. ONS states the
// number of jobs (thousands, "for indicative purposes only"), not the survey sample behind a figure, so sample_size is null (n NO_COUNT).

import { buildStatisticAnswer, fmtMoney, PriceAnswer } from "../../lib/answer";
import { SourceError } from "../../lib/http";
import { readMeta, readRowsOnDates } from "../../lib/library/store";
import type { DailyRow, HarvestResult, SourceInfo } from "../../lib/plugin";
import { NO_COUNT } from "../../lib/stats";
import { readXlsx, unzipAll, type Cell } from "../../categories/rent/xlsx";
import { normaliseMeasure, type Measure } from "../../categories/wages";
import { matchOccupationIn, words, type OccMatch, type Occupation } from "../../categories/wages/match";
import { OCCUPATIONS } from "./lists";

export const INFO: SourceInfo = {
  id: "gb-ons-ashe",
  country: "GB (United Kingdom)",
  category: "wages (pay by occupation and region)",
  name: "Annual Survey of Hours and Earnings (ASHE), 2026 provisional, Tables 14 and 15 (occupation SOC 2020, 4-digit)",
  publisher: "Office for National Statistics (ONS)",
  what_is_recorded:
    "For each occupation (Standard Occupational Classification 2020) in the UK and in each region of work: the median, mean and percentiles of employees' gross pay that ONS estimates " +
    "from a 1% sample of employee jobs taken from HMRC PAYE records, as reported by employers for the April reference date. Group estimates only; never one employer or one employee.",
  price_type: "official_statistic",
  freshness: "Yearly: ONS publishes provisional April figures in late October and revises them a year later; our copy is refreshed daily and each answer states its edition and reference month",
  licence:
    "Open Government Licence v3.0. The ONS terms say: \"Most content on this website is subject to Crown copyright protection and is published under the Open Government Licence (OGL). " +
    "Some content is exempt from the OGL – check the list of exemptions. Reproduction of information is subject to the terms of the OGL and the UK Government Licensing Framework.\" " +
    "The OGL v3.0 lets you \"exploit the Information commercially and non-commercially for example, by combining it with other Information, or by including it in your own product or application\", " +
    "and asks that you acknowledge the source, by default with: \"Contains public sector information licensed under the Open Government Licence v3.0.\" The dataset pages declare the OGL v3.0.",
  licence_url: "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  attribution:
    "Contains public sector information licensed under the Open Government Licence v3.0. Source: Office for National Statistics, Annual Survey of Hours and Earnings (ASHE) 2026 provisional, Tables 14 and 15, " +
    "https://www.ons.gov.uk/employmentandlabourmarket/peopleinwork/earningsandworkinghours . Figures are passed on as published; ProofPrice is not endorsed by the ONS.",
  homepage: "https://www.ons.gov.uk/employmentandlabourmarket/peopleinwork/earningsandworkinghours/datasets/occupation4digitsoc2010ashetable14",
  limits:
    "Survey estimates of what employers pay full-time employees, not job adverts or offers and not what any one person earns; the self-employed are not covered. Annual pay covers employees in the same job for at least a year. " +
    "Provisional figures are revised a year later. Regions are regions of work (England's nine regions, Wales and Scotland; Northern Ireland is not in the regional table) and carry the median only, because ONS publishes no regional percentiles " +
    "for 4-digit occupations; many small cells are suppressed (x). ONS says its job counts are indicative only. Part-time pay, weekly pay and paid hours are in the ONS tables but not here.",
  method_version: "1",
};

export const T14_PAGE = "https://www.ons.gov.uk/employmentandlabourmarket/peopleinwork/earningsandworkinghours/datasets/occupation4digitsoc2010ashetable14";
export const T15_PAGE = "https://www.ons.gov.uk/employmentandlabourmarket/peopleinwork/earningsandworkinghours/datasets/regionbyoccupation4digitsoc2010ashetable15";
export const ONS_USER_AGENT = "ProofPrice/1.0 (+https://proofprice.com; hello@proofprice.com)";
export const CURRENCY = "GBP";
export const UNIT: Record<Measure, string> = { annual: "per year", hourly: "per hour" };
export const DEFAULT_MEASURE: Measure = "annual";
export const NATIONAL = "UK";
export const SHEET = "Full-Time";

/** Region of work as ONS names it in Table 15 -> [library key (ITL1 code), name, everyday words and cities in it]. */
export const REGIONS: Record<string, [string, string, string[]]> = {
  "North East": ["TLC", "the North East", ["newcastle", "sunderland", "durham", "middlesbrough", "north east england"]],
  "North West": ["TLD", "the North West", ["manchester", "liverpool", "preston", "lancashire", "cumbria", "cheshire", "north west england"]],
  "Yorkshire and The Humber": ["TLE", "Yorkshire and The Humber", ["yorkshire", "leeds", "sheffield", "bradford", "hull", "york"]],
  "East Midlands": ["TLF", "the East Midlands", ["nottingham", "leicester", "derby", "lincoln", "northampton"]],
  "West Midlands": ["TLG", "the West Midlands", ["birmingham", "coventry", "wolverhampton", "stoke"]],
  East: ["TLH", "the East of England", ["east of england", "cambridge", "norwich", "ipswich", "essex", "norfolk", "suffolk"]],
  London: ["TLI", "London", ["greater london", "city of london"]],
  "South East": ["TLJ", "the South East", ["brighton", "oxford", "southampton", "portsmouth", "reading", "kent", "surrey", "south east england"]],
  "South West": ["TLK", "the South West", ["bristol", "plymouth", "exeter", "bath", "cornwall", "devon", "south west england"]],
  Wales: ["TLL", "Wales", ["cardiff", "swansea", "newport"]],
  Scotland: ["TLM", "Scotland", ["edinburgh", "glasgow", "aberdeen", "dundee"]],
};
const REGION_BY_KEY = new Map(Object.values(REGIONS).map(([k, n]) => [k, n]));

// ---------- reading the tables (pure) ----------

export interface AsheRecord {
  area: string; // "UK" or an ITL1 code
  code: string;
  title: string;
  median: number | null;
  mean: number | null;
  p10: number | null;
  p90: number | null;
  jobsThousand: number | null;
}

/** A published figure: a number. "x" (unreliable or suppressed), ":" (not applicable), blanks and text are null. */
export function asheCell(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) && c > 0 ? c : null;
  if (typeof c === "string" && /^\d+(\.\d+)?$/.test(c.trim())) return Number(c.trim());
  return null;
}

/** Every coded occupation row of one ASHE Table 14 or 15 sheet. Throws if the header row is not found. */
export function parseAsheSheet(rows: Cell[][], o: { regional: boolean }): AsheRecord[] {
  const h = rows.findIndex((r) => String(r?.[0] ?? "").trim() === "Description" && String(r?.[1] ?? "").trim() === "Code");
  if (h < 0) throw new SourceError("The ONS ASHE table is not in the format we expect (no Description / Code header row).");
  const head = rows[h].map((c) => (typeof c === "number" ? String(c) : String(c ?? "").trim()));
  const iMed = head.indexOf("Median");
  const iMean = head.indexOf("Mean");
  const i10 = head.indexOf("10");
  const i90 = head.indexOf("90");
  if (iMed < 0 || i10 < 0 || i90 < 0) throw new SourceError("The ONS ASHE table is not in the format we expect (Median or percentile columns missing).");
  const out: AsheRecord[] = [];
  for (const r of rows.slice(h + 1)) {
    const code = String(r?.[1] ?? "").trim().replace(/^'/, "");
    if (!/^\d{1,4}$/.test(code)) continue;
    let desc = String(r[0] ?? "").replace(/\s+/g, " ").trim();
    let area = NATIONAL;
    if (o.regional) {
      const cut = desc.indexOf(", ");
      const region = cut > 0 ? REGIONS[desc.slice(0, cut)] : undefined;
      if (!region) continue;
      area = region[0];
      desc = desc.slice(cut + 2).trim();
    }
    out.push({ area, code, title: desc, median: asheCell(r[iMed]), mean: iMean >= 0 ? asheCell(r[iMean]) : null, p10: asheCell(r[i10]), p90: asheCell(r[i90]), jobsThousand: asheCell(r[2]) });
  }
  return out;
}

/** Library item key: "<SOC 2020 code>|<measure>". */
export const itemKey = (code: string, measure: Measure) => `${code}|${measure}`;

/** One library row per area, occupation and measure with a published median (0 = percentile not published). n NO_COUNT. */
export function libraryRows(parts: { measure: Measure; records: AsheRecord[] }[]): DailyRow[] {
  const seen = new Set<string>();
  const rows: DailyRow[] = [];
  for (const { measure, records } of parts) {
    for (const r of records) {
      if (r.median === null) continue;
      const key = `${r.area}|${itemKey(r.code, measure)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const low = r.p10 ?? 0;
      const high = r.p90 ?? 0;
      rows.push({ area: r.area, item: itemKey(r.code, measure), n: NO_COUNT, median: r.median, low, high, min: low, max: high });
    }
  }
  return rows;
}

// ---------- matching (pure) ----------

const RANK: Record<number, number> = { 4: 0, 3: 1, 2: 2, 1: 3 };
export const OCC_LIST: Occupation[] = OCCUPATIONS.map(([code, title, digits, jobs]) => ({ code, title, level: `${digits}-digit`, rank: RANK[digits] ?? 4, size: jobs }));

/** Everyday words that do not appear in ONS titles (or would pick a different group first). */
const OCC_ALIASES: Record<string, string> = {
  "software developer": "2134", "software engineer": "2134", developer: "2134", programmer: "2134", "web developer": "2134",
  nurse: "223", rn: "223", "registered nurse": "223", "staff nurse": "223", doctor: "221", gp: "2211", "family doctor": "2211",
  electrician: "5241", sparky: "5241", teacher: "231", "primary teacher": "2314", "secondary teacher": "2313", "high school teacher": "2313",
  "lorry driver": "8211", "hgv driver": "8211", "truck driver": "8211", trucker: "8211", "police officer": "3312", cop: "3312",
  carer: "6135", "care worker": "6135", "care assistant": "6135", mechanic: "5231", "car mechanic": "5231", lawyer: "2412", attorney: "2412",
};

export function matchOccupation(raw: string): OccMatch {
  const code = /^\d{1,4}$/.exec(raw.trim())?.[0] ?? null;
  return matchOccupationIn(OCC_LIST, raw, { code, aliases: OCC_ALIASES });
}

export interface AreaMatch {
  key: string | null;
  name: string;
  kind: "national" | "region" | "none";
  /** Set when the words named a city or county inside a region. */
  via?: string;
  suggestions: string[];
}

const NATIONAL_WORDS = new Set(["", "uk", "gb", "united kingdom", "great britain", "britain", "national", "nationwide", "all", "whole country"]);

export function matchArea(raw: string | undefined): AreaMatch {
  const text = (raw ?? "").trim();
  const low = text.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
  if (NATIONAL_WORDS.has(low)) return { key: NATIONAL, name: "the United Kingdom", kind: "national", suggestions: [] };
  for (const [ons, [key, name, extra]] of Object.entries(REGIONS)) {
    const names = [ons.toLowerCase(), name.toLowerCase(), name.toLowerCase().replace(/^the /, ""), key.toLowerCase()];
    if (names.includes(low)) return { key, name, kind: "region", suggestions: [] };
    if (extra.includes(low)) return { key, name, kind: "region", via: text, suggestions: [] };
  }
  if (low === "england") return { key: null, name: text, kind: "none", suggestions: Object.keys(REGIONS).slice(0, 9) };
  const q = words(low);
  const close = Object.entries(REGIONS)
    .filter(([ons, [, , extra]]) => q.some((w) => w.length >= 3 && [...words(ons), ...extra.flatMap(words)].some((x) => x.startsWith(w) || w.startsWith(x))))
    .map(([ons]) => ons);
  return { key: null, name: text, kind: "none", suggestions: close.slice(0, 5) };
}

// ---------- the answer (pure) ----------

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthWords = (ym: string) => {
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ym;
};

const METHOD =
  "The ONS Annual Survey of Hours and Earnings: employers report the pay and hours of a 1% sample of employee jobs drawn from HMRC PAYE records for the April reference date; ONS weights the results and publishes, " +
  "per occupation (SOC 2020) for the UK (Table 14) and per region of work (Table 15), the median, mean and percentiles of gross pay. ProofPrice copies the full-time tables of gross annual and gross hourly pay once a day " +
  "and passes on the published median and 10th to 90th percentile unchanged. ONS states job counts as indicative only and not the sample behind a figure, so there is no sample size.";

export interface Figure {
  median: number;
  p10: number | null;
  p90: number | null;
}

export interface AsheReading {
  date: string; // YYYY-MM-DD the library dates the edition by (April of the survey year)
  edition: string | null; // e.g. "2026 provisional"
  figure: Figure | null;
  national: Figure | null;
}

export interface AsheQuery {
  occupation: string;
  area?: string;
  measure: Measure;
  baseUrl?: string;
}

const occBrief = (o: Occupation) => ({ code: o.code, title: o.title, level: o.level });
const queryOf = (q: AsheQuery) => ({ country: "GB", occupation: q.occupation, ...(q.area ? { area: q.area } : {}), measure: q.measure });

function noMatch(q: AsheQuery, summary: string, extra: Record<string, unknown>): PriceAnswer {
  const none = buildStatisticAnswer({
    source: INFO, query: queryOf(q), value: null, measure: "median", currency: CURRENCY, unit: UNIT[q.measure], method: METHOD,
    period: { from: null, to: null }, reference_period: "", describe: () => "", baseUrl: q.baseUrl,
  });
  return { ...none, summary, extra };
}

export function asheAnswer(q: AsheQuery, occ: OccMatch, area: AreaMatch, reading: AsheReading | null): PriceAnswer {
  if (!occ.match) {
    const close = occ.others.map((o) => `${o.title} (${o.code})`);
    return noMatch(
      q,
      `No ONS occupation matches "${q.occupation}". ` +
        (close.length ? `Closest titles: ${close.join("; ")}. Ask again with one of these titles or codes.` : "Try a common job title such as 'electrician', 'nurse' or 'care worker', or a SOC 2020 code such as '5241'."),
      { close_matches: occ.others.map(occBrief) },
    );
  }
  const o = occ.match;
  if (!area.key) {
    return noMatch(
      q,
      `"${area.name}" is not an area ONS publishes pay for by occupation: give a region of work (London, Scotland, Wales, North West, South East ...) or a large city in one, or leave area out for the whole UK.` +
        (area.suggestions.length ? ` Close matches: ${area.suggestions.join("; ")}.` : ""),
      { occupation_code: o.code, occupation_title: o.title, area_suggestions: area.suggestions },
    );
  }
  const where = area.kind === "national" ? "the United Kingdom" : area.name;
  if (!reading || !reading.figure) {
    const extra = { occupation_code: o.code, occupation_title: o.title, area_name: where, other_matches: occ.others.map(occBrief) };
    if (area.kind === "region" && o.code.length < 4) {
      const units = OCC_LIST.filter((x) => x.rank === 0 && x.code.startsWith(o.code)).sort((a, b) => b.size - a.size).slice(0, 5);
      return noMatch(
        q,
        `ONS publishes pay by region only for 4-digit occupations, and ${o.title} (${o.code}) is a broader group. ` +
          `Ask for one of: ${units.map((x) => `${x.title} (${x.code})`).join("; ")}, or leave area out for the UK figure.`,
        { ...extra, unit_groups: units.map(occBrief) },
      );
    }
    const parent = o.code.length > 1 ? OCC_LIST.find((x) => x.code === o.code.slice(0, o.code.length - 1)) : undefined;
    return noMatch(
      q,
      `ONS publishes no ${q.measure} pay figure for full-time ${o.title} (${o.code}) in ${where}: the estimate is suppressed as unreliable (too few sampled jobs).` +
        (area.kind !== "national"
          ? " Try the whole UK (leave area out)."
          : parent
            ? ` Try the broader group ${parent.title} (${parent.code}).`
            : ""),
      extra,
    );
  }
  const f = reading.figure;
  const ref = reading.date.slice(0, 7);
  const year = ref.slice(0, 4);
  const cur = CURRENCY;
  const per = q.measure === "annual" ? "a year" : "an hour";
  const notes = [
    q.measure === "annual"
      ? `Gross annual pay of full-time employees who were in the same job for at least a year (tax year ending 5 April ${year}).`
      : `Gross hourly pay of full-time employees in April ${year}.`,
    reading.edition && /provisional/i.test(reading.edition) ? "Provisional figures: ONS revises them a year later." : "",
  ].filter(Boolean);
  if (occ.how === "words" || occ.how === "alias") notes.push(`"${q.occupation}" was matched to the ONS occupation ${o.title} (${o.code}).`);
  if (area.via) notes.push(`${area.via} is in ${area.name}: ONS publishes pay by occupation for regions, not towns.`);
  if (area.kind === "region") notes.push("ONS publishes no percentiles for occupations by region, so there is no range.");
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
    period: { from: `${ref}-01`, to: `${ref}-30` },
    reference_period: ref,
    sample_size: null,
    note: notes.join(" "),
    method: METHOD,
    baseUrl: q.baseUrl,
    describe: (v) =>
      `In ${monthWords(ref)} (ASHE ${reading.edition ?? year}), full-time ${o.title} in ${where} were paid a median of ${fmtMoney(v, cur)} ${per} before tax.` +
      (f.p10 !== null && f.p90 !== null
        ? ` The middle 80% earned between ${fmtMoney(f.p10, cur)} and ${fmtMoney(f.p90, cur)}.`
        : f.p10 !== null
          ? ` The lowest-paid 10% earned under ${fmtMoney(f.p10, cur)}; ONS does not publish the 90th percentile here (not reliable enough).`
          : "") +
      (nat && area.kind !== "national" ? ` The UK median for this occupation was ${fmtMoney(nat.median, cur)}.` : ""),
    extra: {
      occupation_code: o.code,
      occupation_title: o.title,
      occupation_level: o.level,
      classification: "SOC 2020",
      matched_by: occ.how,
      ...(occ.others.length ? { other_matches: occ.others.map(occBrief) } : {}),
      area_key: area.key,
      area_name: where,
      area_kind: area.kind,
      measure: q.measure,
      basis: "full-time employees, gross pay",
      percentiles: { p10: f.p10, p50: f.median, p90: f.p90 },
      ...(nat && area.kind !== "national" ? { uk_median: nat.median, uk_percentiles: { p10: nat.p10, p50: nat.median, p90: nat.p90 } } : {}),
      ...(reading.edition ? { edition: reading.edition } : {}),
      dataset: { title: "ASHE Table 14 (UK) and Table 15 (region of work), occupation by 4-digit SOC 2020", url: INFO.homepage },
    },
  });
}

// ---------- the request ----------

let cache: { stamp: string; rows: Map<string, { median: number; low: number; high: number }> } | null = null;

function editionRows(date: string, stamp: string) {
  if (cache?.stamp === stamp) return cache.rows;
  const rows = new Map<string, { median: number; low: number; high: number }>();
  for (const r of readRowsOnDates(INFO.id, [date])) if (r.date === date) rows.set(`${r.area}|${r.item}`, { median: r.median, low: r.low, high: r.high });
  cache = { stamp, rows };
  return rows;
}

const figureOf = (r: { median: number; low: number; high: number } | undefined): Figure | null =>
  r && r.median > 0 ? { median: r.median, p10: r.low > 0 ? r.low : null, p90: r.high > 0 ? r.high : null } : null;

export interface AsheInput {
  occupation: string;
  area?: string;
  measure?: unknown;
  baseUrl?: string;
}

export async function gbWages(input: AsheInput): Promise<PriceAnswer> {
  const measure = normaliseMeasure(input.measure) ?? DEFAULT_MEASURE;
  const q: AsheQuery = { occupation: input.occupation.trim(), area: input.area?.trim() || undefined, measure, baseUrl: input.baseUrl };
  const occ = matchOccupation(q.occupation);
  const area = matchArea(q.area);
  if (!occ.match || !area.key) return asheAnswer(q, occ, area, null);
  const meta = readMeta(INFO.id);
  if (!meta?.last_date) throw new SourceError("Not yet available: ProofPrice copies the ONS ASHE tables daily; data appears after the next collection.");
  const rows = editionRows(meta.last_date, `${meta.last_date}|${meta.last_harvest_at ?? ""}`);
  const edition = /ASHE (\d{4} (?:provisional|revised))/.exec(meta.note ?? "")?.[1] ?? null;
  return asheAnswer(q, occ, area, {
    date: meta.last_date,
    edition,
    figure: figureOf(rows.get(`${area.key}|${itemKey(occ.match.code, measure)}`)),
    national: area.key === NATIONAL ? null : figureOf(rows.get(`${NATIONAL}|${itemKey(occ.match.code, measure)}`)),
  });
}

// ---------- the collector ----------

async function download(url: string, timeoutMs: number): Promise<Buffer> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "user-agent": ONS_USER_AGENT }, signal: ctl.signal });
    if (!res.ok) throw new SourceError(`ONS answered HTTP ${res.status} for ${url}`, undefined, res.status);
    return Buffer.from(await res.arrayBuffer());
  } catch (err: any) {
    if (err instanceof SourceError) throw err;
    if (err?.name === "AbortError") throw new SourceError(`ONS timed out (${url})`, url);
    throw new SourceError("Could not reach the ONS website", String(err?.cause?.code ?? err?.message ?? err));
  } finally {
    clearTimeout(t);
  }
}

/** The newest edition's zip on a dataset page (pure): the latest year, the revised edition before the provisional one of the same year. */
export function newestZip(html: string, table: "14" | "15"): { url: string; year: string; kind: "provisional" | "revised" } | null {
  const re = new RegExp(`/file\\?uri=([^"'<>\\s]*?/(\\d{4})(provisional|revised)/ashetable${table}\\2\\3\\.zip)`, "g");
  const found = [...html.matchAll(re)].map((m) => ({ url: `https://www.ons.gov.uk/file?uri=${m[1]}`, year: m[2], kind: m[3] as "provisional" | "revised" }));
  found.sort((a, b) => b.year.localeCompare(a.year) || (a.kind === "revised" ? -1 : 1) - (b.kind === "revised" ? -1 : 1));
  return found[0] ?? null;
}

/** The entry names of the four tables we read in a zip's file list (pure); null for any not found. Table 15 uses its 4-digit folder. */
export function pickEntries(names: string[], table: "14" | "15"): Record<Measure, string | null> {
  const find = (n: string) =>
    names.find((x) => !/ CV\.xlsx$/i.test(x) && new RegExp(`Table ${table}\\.${n}a\\s`, "i").test(x) && (table === "14" || /SOC20 \(4\)/.test(x))) ?? null;
  return { annual: find("7"), hourly: find("5") };
}

/** Read the Full-Time sheet of the annual and hourly tables in one ASHE zip (pure). */
export function readAsheZip(zip: Buffer, table: "14" | "15"): { measure: Measure; records: AsheRecord[] }[] {
  const files = unzipAll(zip);
  const entries = pickEntries([...files.keys()], table);
  return (["annual", "hourly"] as Measure[]).map((measure) => {
    const name = entries[measure];
    if (!name) throw new SourceError(`The ONS Table ${table} zip has no ${measure} pay workbook.`);
    const sheet = readXlsx(files.get(name)!).find((s) => s.name.trim() === SHEET);
    if (!sheet) throw new SourceError(`${name} has no "${SHEET}" sheet.`);
    return { measure, records: parseAsheSheet(sheet.rows, { regional: table === "15" }) };
  });
}

/** Pure: the library day for one edition, with checks that both tables are there. */
export function harvestResult(year: string, edition: string, parts: { measure: Measure; records: AsheRecord[] }[], o: { minNational?: number; minRegions?: number } = {}): HarvestResult {
  const rows = libraryRows(parts);
  const national = rows.filter((r) => r.area === NATIONAL).length;
  const regions = new Set(rows.filter((r) => r.area !== NATIONAL).map((r) => r.area)).size;
  if (national < (o.minNational ?? 600) || regions < (o.minRegions ?? 11)) {
    throw new SourceError(`Only ${national} UK rows and ${regions} regions in ASHE ${edition}; refusing to store a partial copy.`);
  }
  return {
    date: `${year}-04-01`,
    currency: CURRENCY,
    unit: "per year (items ending |annual) or per hour (items ending |hourly)",
    rows,
    note: `ONS ASHE ${edition}, full-time employees: median and 10th and 90th percentile gross pay per occupation (SOC 2020) for the UK and ${regions} regions of work (no sample count is published; 0 = percentile not published). Source: Office for National Statistics.`,
  };
}

export async function asheHarvest(o: { load?: (url: string) => Promise<Buffer> } = {}): Promise<HarvestResult> {
  const load = o.load ?? ((u: string) => download(u, 240000));
  const z14 = newestZip((await load(T14_PAGE)).toString("utf8"), "14");
  const z15 = newestZip((await load(T15_PAGE)).toString("utf8"), "15");
  if (!z14 || !z15) throw new SourceError("The ONS dataset pages list no ASHE Table 14 or 15 zip.");
  if (z14.year !== z15.year || z14.kind !== z15.kind) {
    throw new SourceError(`ASHE Table 14 (${z14.year} ${z14.kind}) and Table 15 (${z15.year} ${z15.kind}) are different editions; waiting for ONS to publish both.`);
  }
  const parts = [...readAsheZip(await load(z14.url), "14"), ...readAsheZip(await load(z15.url), "15")];
  return harvestResult(z14.year, `${z14.year} ${z14.kind}`, parts);
}

export function asheHistoryKey(p: { occupation?: unknown; area?: unknown; measure?: unknown }): { area: string; item: string; label: string } | null {
  const occ = matchOccupation(String(p.occupation ?? ""));
  const area = matchArea(p.area === undefined || p.area === null ? undefined : String(p.area));
  if (!occ.match || !area.key) return null;
  let measure: Measure = DEFAULT_MEASURE;
  try {
    measure = normaliseMeasure(p.measure) ?? DEFAULT_MEASURE;
  } catch {
    return null;
  }
  return { area: area.key, item: itemKey(occ.match.code, measure), label: `${measure} median pay of full-time ${occ.match.title} in ${REGION_BY_KEY.get(area.key) ?? "the United Kingdom"}` };
}
