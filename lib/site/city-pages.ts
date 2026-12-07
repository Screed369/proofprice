// City pages: /prices/<country>/<city> for a short list of big cities (Dublin, London, Madrid, Paris, Milan ...).
//
// One page per city, built at deploy time from the price library that ships with the deployment (library/<source>/daily, newest day),
// never from a live upstream call. Each page holds up to five sections, each only where we really hold the figure:
//   homes (recorded sales, or appraisals where that is all there is), rents, fuel, groceries, loan and mortgage rates.
//
// Rules this file enforces (CLAUDE.md data-honesty rules):
//  - a figure built from records needs at least MIN_PUBLISH (5) records behind it, otherwise it is dropped, never shown thin;
//  - a published official statistic (no record count) is shown as an official statistic, never as "paid";
//  - posted pump prices are labelled posted, not receipts; an appraisal is labelled an appraisal, not a price paid;
//  - a section with no usable figure is left out (not shown empty), and a city with fewer than MIN_SECTIONS sections gets no page;
//  - every figure carries its period, its source, its licence and the library day it is "as of"; no number is typed in here.
//
// Pure functions: the library comes in as an argument (CityLibrary), so the rules are unit-tested with fake data.

import { fmtMoney } from "../answer";
import { FUEL_LABEL, type Fuel } from "../fuels";
import { readLatestDay, readMeta } from "../library/store";
import type { SourceInfo } from "../plugin";
import { PRICE_TYPE_BASIS } from "../price-types";
import { SOURCE_PLUGINS } from "../registry";
import { MIN_PUBLISH, confidenceLabel, hasCount } from "../stats";
import { noFullStop, pageSourceOf, shortPublisher, type PageSource } from "./answer-pages";
import { countryName } from "./areas";
import { int, longDate, monthsBefore, moneyFixed } from "./format";

// ---------- what a city page is made of ----------

export type SectionId = "homes" | "rent" | "fuel" | "groceries" | "loans";
export const SECTION_ORDER: SectionId[] = ["homes", "rent", "fuel", "groceries", "loans"];
export type FigureKind = "paid" | "statistic" | "posted";

/** A city needs at least this many sections of real data to get a page. */
export const MIN_SECTIONS = 2;

export type PeriodKind = "window12m" | "completions" | "month" | "quarter" | "day" | "week";

export interface FigureSpec {
  id: string;
  label: string;
  sourceId: string;
  /** Library key of the area. */
  area: string;
  /** Library key of the item. */
  item: string;
  /** Said after the value: "per home", "per month", "per litre", "a year". */
  unit: string;
  period: PeriodKind;
  /** Decimals for the money value (fuel 3). */
  digits?: number;
  /** A published figure: "median" or "average". Figures built from records are always medians. */
  measure?: "median" | "average";
  /** What the record count counts: "recorded sales", "stations". */
  noun?: string;
  /** The value is a percentage (loan rates). */
  percent?: boolean;
  /** Library item holding the published change on a year earlier, in percent. */
  yoyItem?: string;
  /** A short caveat printed with the figure. */
  caveat?: string;
}

export interface SectionSpec {
  id: SectionId;
  /** Where the figure applies, in words: "County Dublin", "Ireland (national average)". */
  scope: string;
  heading?: string;
  /** The words of the FAQ question for this section, with the city name filled in. */
  question?: string;
  figures: FigureSpec[];
}

export interface CityDef {
  slug: string;
  name: string;
  /** Other common spelling, shown in the intro ("Milano"). */
  local?: string;
  country: string; // ISO alpha-2
  /** "Dublin, Ireland": how the city reads in a title. */
  place: string;
  /** How the place is written in a price-check sentence when the bare name does not tell the check which country it is in ("Milan, Italy"). */
  checkPlace?: string;
  sections: SectionSpec[];
  /** Why a section is missing, where a specific reason helps ("London is published by borough"). */
  absent?: Partial<Record<SectionId, string>>;
}

// ---------- the city list (which library keys answer for each city) ----------

const IE_FUEL: SectionSpec = {
  id: "fuel",
  scope: "Ireland, national average (the EU Weekly Oil Bulletin publishes no city figure)",
  figures: [
    { id: "diesel", label: "Diesel", sourceId: "eu-oil-bulletin", area: "IE", item: "diesel", unit: "per litre", period: "week", digits: 3, measure: "average" },
    { id: "petrol95", label: "Unleaded 95", sourceId: "eu-oil-bulletin", area: "IE", item: "petrol95", unit: "per litre", period: "week", digits: 3, measure: "average" },
  ],
};

const gbFuel: SectionSpec = {
  id: "fuel",
  scope: "United Kingdom, national average (DESNZ publishes no city figure)",
  figures: [
    { id: "diesel", label: "Diesel", sourceId: "gb-desnz-fuel", area: "ALL", item: "diesel", unit: "per litre", period: "week", digits: 3, measure: "average" },
    { id: "petrol95", label: "Unleaded 95", sourceId: "gb-desnz-fuel", area: "ALL", item: "petrol95", unit: "per litre", period: "week", digits: 3, measure: "average" },
  ],
};

const GB_GROCERIES: SectionSpec = {
  id: "groceries",
  scope: "United Kingdom, shelf prices across the UK (no city figure is published)",
  figures: [
    { id: "milk", label: "Semi-skimmed milk, 2 pints (1,136 ml)", sourceId: "gb-ons-price-levels", area: "ALL", item: "MILK - COW'S (SEMI-SKIMMED, FRESH)|1136 ml", unit: "per pack", period: "month", measure: "median" },
    { id: "bread", label: "Sliced white bread, 800 g", sourceId: "gb-ons-price-levels", area: "ALL", item: "BREAD - SLICED WHITE|800 g", unit: "per loaf", period: "month", measure: "median" },
    { id: "eggs", label: "Free-range eggs, 12 pack", sourceId: "gb-ons-price-levels", area: "ALL", item: "EGGS - FREE-RANGE|12 pack", unit: "per pack", period: "month", measure: "median" },
    { id: "bananas", label: "Bananas, 1 kg", sourceId: "gb-ons-price-levels", area: "ALL", item: "BANANAS|1000 g", unit: "per kg", period: "month", measure: "median" },
    { id: "chicken", label: "Whole chicken, 1 kg", sourceId: "gb-ons-price-levels", area: "ALL", item: "CHICKEN - WHOLE|1000 g", unit: "per kg", period: "month", measure: "median" },
  ],
};

const FR_GROCERIES: SectionSpec = {
  id: "groceries",
  scope: "Metropolitan France, national average (INSEE publishes no city figure)",
  figures: [
    { id: "apples", label: "Apples", sourceId: "fr-insee-grocery-prices", area: "ALL", item: "000641367", unit: "per kg", period: "month", measure: "average" },
    { id: "potatoes", label: "Ware potatoes", sourceId: "fr-insee-grocery-prices", area: "ALL", item: "000641360", unit: "per kg", period: "month", measure: "average" },
    { id: "carrots", label: "Carrots", sourceId: "fr-insee-grocery-prices", area: "ALL", item: "000641422", unit: "per kg", period: "month", measure: "average" },
    { id: "beef", label: "Beef, T-bone steak (entrecôte)", sourceId: "fr-insee-grocery-prices", area: "ALL", item: "000442435", unit: "per kg", period: "month", measure: "average" },
  ],
};

const loans = (code: string, country: string): SectionSpec => ({
  id: "loans",
  scope: `${country}, national average of loans newly agreed (the ECB publishes no city figure)`,
  heading: `Mortgage and loan rates in ${country}`,
  question: `What mortgage rate are banks charging in ${country}?`,
  figures: [
    { id: "mortgage", label: "Mortgage, any rate fixation", sourceId: "eu-ecb-mir", area: code, item: "house_purchase/any|rate", unit: "a year", period: "month", percent: true, measure: "average" },
    { id: "mortgage-variable", label: "Mortgage, variable or fixed up to 1 year", sourceId: "eu-ecb-mir", area: code, item: "house_purchase/variable_or_up_to_1y|rate", unit: "a year", period: "month", percent: true, measure: "average" },
    { id: "mortgage-1-5", label: "Mortgage, fixed 1 to 5 years", sourceId: "eu-ecb-mir", area: code, item: "house_purchase/1_to_5y|rate", unit: "a year", period: "month", percent: true, measure: "average" },
    { id: "mortgage-5-10", label: "Mortgage, fixed 5 to 10 years", sourceId: "eu-ecb-mir", area: code, item: "house_purchase/5_to_10y|rate", unit: "a year", period: "month", percent: true, measure: "average" },
    { id: "mortgage-10", label: "Mortgage, fixed over 10 years", sourceId: "eu-ecb-mir", area: code, item: "house_purchase/over_10y|rate", unit: "a year", period: "month", percent: true, measure: "average" },
    { id: "consumer", label: "Consumer loan, any rate fixation", sourceId: "eu-ecb-mir", area: code, item: "consumer/any|rate", unit: "a year", period: "month", percent: true, measure: "average" },
  ],
});

const ieHomes = (area: string, scope: string): SectionSpec => ({
  id: "homes",
  scope,
  figures: [
    {
      id: "any",
      label: "All homes",
      sourceId: "ie-ppr",
      area,
      item: "any:12m",
      unit: "per home",
      period: "window12m",
      noun: "recorded sales",
      caveat: "Full-market-price sales as recorded in the Property Price Register. New homes are usually recorded without 13.5% VAT.",
    },
  ],
});

const ieRent = (area: string, scope: string): SectionSpec => ({
  id: "rent",
  scope,
  figures: [
    { id: "all", label: "All rented homes", sourceId: "ie-rtb-rents", area, item: "all/all", unit: "per month", period: "quarter", measure: "average" },
    { id: "bed1", label: "1 bedroom", sourceId: "ie-rtb-rents", area, item: "all/1", unit: "per month", period: "quarter", measure: "average" },
    { id: "bed2", label: "2 bedrooms", sourceId: "ie-rtb-rents", area, item: "all/2", unit: "per month", period: "quarter", measure: "average" },
    { id: "bed3", label: "3 bedrooms", sourceId: "ie-rtb-rents", area, item: "all/3", unit: "per month", period: "quarter", measure: "average" },
  ],
});

const gbRent = (area: string, scope: string): SectionSpec => ({
  id: "rent",
  scope,
  figures: [
    { id: "all", label: "All rented homes", sourceId: "gb-ons-rents", area, item: "all", unit: "per month", period: "month", measure: "average", yoyItem: "all:yoy" },
    { id: "bed1", label: "1 bedroom", sourceId: "gb-ons-rents", area, item: "bed1", unit: "per month", period: "month", measure: "average", yoyItem: "bed1:yoy" },
    { id: "bed2", label: "2 bedrooms", sourceId: "gb-ons-rents", area, item: "bed2", unit: "per month", period: "month", measure: "average", yoyItem: "bed2:yoy" },
    { id: "bed3", label: "3 bedrooms", sourceId: "gb-ons-rents", area, item: "bed3", unit: "per month", period: "month", measure: "average", yoyItem: "bed3:yoy" },
  ],
});

const gbHomes = (area: string, scope: string): SectionSpec => ({
  id: "homes",
  scope,
  figures: [
    {
      id: "any",
      label: "All homes",
      sourceId: "gb-hmlr-ppd",
      area,
      item: "any/month",
      unit: "per home",
      period: "completions",
      noun: "recorded sales",
      caveat: "One month of standard-price sales (the newest whole month held back for late registration), so it moves from month to month.",
    },
  ],
});

const esHomes = (name: string, muni: string, scope: string): SectionSpec => ({
  id: "homes",
  scope,
  heading: "What homes are valued at",
  question: `What are homes in ${name} valued at?`,
  figures: [
    {
      id: "appraised",
      label: "Average appraised value of free housing",
      sourceId: "es-appraised-homes",
      area: muni,
      item: "all:q",
      unit: "per m²",
      period: "quarter",
      measure: "average",
      caveat: "An appraised value from mortgage valuations, not a price paid. Spain's recorded sale prices are not in the ProofPrice library yet.",
    },
  ],
});

const fuelPosted = (sourceId: string, area: string, scope: string, fuels: Fuel[]): SectionSpec => ({
  id: "fuel",
  scope,
  figures: fuels.map((f) => ({
    id: f,
    label: FUEL_LABEL[f],
    sourceId,
    area,
    item: f,
    unit: "per litre",
    period: "day" as PeriodKind,
    digits: 3,
    noun: "stations",
  })),
});

export const CITIES: CityDef[] = [
  {
    slug: "dublin",
    name: "Dublin",
    country: "IE",
    place: "Dublin, Ireland",
    sections: [ieHomes("dublin", "County Dublin"), ieRent("Dublin", "County Dublin"), IE_FUEL, loans("IE", "Ireland")],
  },
  {
    slug: "cork",
    name: "Cork",
    country: "IE",
    place: "Cork, Ireland",
    sections: [ieHomes("cork", "County Cork, including Cork city"), ieRent("Cork City", "Cork city"), IE_FUEL, loans("IE", "Ireland")],
  },
  {
    slug: "london",
    name: "London",
    country: "GB",
    place: "London, England",
    sections: [gbRent("E12000007 London", "Greater London"), gbFuel, GB_GROCERIES],
    absent: {
      homes:
        "Home sale prices are held by London borough (HM Land Registry), not for the whole city, so no single London figure is shown. Ask for a borough, for example district=Camden, through the home sales tool.",
      loans: "The only loan rate source in the price library is the ECB's, which covers euro-area countries, not the United Kingdom.",
    },
  },
  {
    slug: "manchester",
    name: "Manchester",
    country: "GB",
    place: "Manchester, England",
    sections: [gbHomes("manchester", "Manchester local authority"), gbRent("E08000003 Manchester", "Manchester local authority"), gbFuel, GB_GROCERIES],
    absent: { loans: "The only loan rate source in the price library is the ECB's, which covers euro-area countries, not the United Kingdom." },
  },
  {
    slug: "bristol",
    name: "Bristol",
    country: "GB",
    place: "Bristol, England",
    sections: [gbHomes("city-of-bristol", "City of Bristol local authority"), gbRent("E06000023 Bristol, City of", "City of Bristol local authority"), gbFuel, GB_GROCERIES],
    absent: { loans: "The only loan rate source in the price library is the ECB's, which covers euro-area countries, not the United Kingdom." },
  },
  {
    slug: "madrid",
    name: "Madrid",
    country: "ES",
    place: "Madrid, Spain",
    sections: [
      esHomes("Madrid", "m-madrid-madrid", "Madrid municipality"),
      fuelPosted("es-fuel", "28", "Madrid province", ["diesel", "petrol95"]),
      loans("ES", "Spain"),
    ],
    absent: { rent: "The only Spanish rent source in the price library covers Catalonia, so there is no rent figure for Madrid yet." },
  },
  {
    slug: "barcelona",
    name: "Barcelona",
    country: "ES",
    place: "Barcelona, Spain",
    sections: [
      esHomes("Barcelona", "m-barcelona-barcelona", "Barcelona municipality"),
      {
        id: "rent",
        scope: "Barcelona municipality, new leases lodged with INCASOL",
        figures: [
          {
            id: "new-leases",
            label: "New home leases",
            sourceId: "es-cat-rents",
            area: "barcelona",
            item: "new-leases",
            unit: "per month",
            period: "quarter",
            measure: "average",
            caveat: "The average of leases newly lodged in the quarter, not of every rent in the city.",
          },
        ],
      },
      fuelPosted("es-fuel", "08", "Barcelona province", ["diesel", "petrol95"]),
      loans("ES", "Spain"),
    ],
  },
  {
    slug: "malaga",
    name: "Málaga",
    country: "ES",
    place: "Málaga, Spain",
    sections: [esHomes("Málaga", "m-malaga-malaga", "Málaga municipality"), fuelPosted("es-fuel", "29", "Málaga province", ["diesel", "petrol95"]), loans("ES", "Spain")],
    absent: { rent: "The only Spanish rent source in the price library covers Catalonia, so there is no rent figure for Málaga yet." },
  },
  {
    slug: "paris",
    name: "Paris",
    country: "FR",
    place: "Paris, France",
    sections: [
      {
        id: "homes",
        scope: "City of Paris (all 20 arrondissements)",
        figures: [{ id: "any", label: "All homes (single-home sales)", sourceId: "fr-dvf", area: "75056", item: "any:12m", unit: "per home", period: "window12m", noun: "recorded sales" }],
      },
      {
        id: "rent",
        scope: "Paris intra-muros (the city itself)",
        figures: [
          {
            id: "all",
            label: "All rented homes (observed leases)",
            sourceId: "fr-anil-rents",
            area: "Paris intra-muros",
            item: "Tous",
            unit: "per month",
            period: "quarter",
            measure: "median",
            noun: "observed leases",
          },
        ],
      },
      fuelPosted("fr-fuel", "75", "Paris (department 75)", ["diesel", "petrol95", "e10"]),
      FR_GROCERIES,
      loans("FR", "France"),
    ],
  },
  {
    slug: "lyon",
    name: "Lyon",
    country: "FR",
    place: "Lyon, France",
    sections: [
      {
        id: "homes",
        scope: "City of Lyon (all 9 arrondissements)",
        figures: [{ id: "any", label: "All homes (single-home sales)", sourceId: "fr-dvf", area: "69123", item: "any:12m", unit: "per home", period: "window12m", noun: "recorded sales" }],
      },
      fuelPosted("fr-fuel", "69", "Rhône (department 69), which includes Lyon", ["diesel", "petrol95", "e10"]),
      FR_GROCERIES,
      loans("FR", "France"),
    ],
    absent: { rent: "The French rent observatories in the price library do not cover Lyon, so there is no rent figure for Lyon yet." },
  },
  {
    slug: "milan",
    name: "Milan",
    local: "Milano",
    country: "IT",
    place: "Milan, Italy",
    checkPlace: "Milan, Italy",
    sections: [fuelPosted("it-fuel", "MI", "Province of Milan", ["diesel", "petrol95"]), loans("IT", "Italy")],
  },
  {
    slug: "rome",
    name: "Rome",
    local: "Roma",
    country: "IT",
    place: "Rome, Italy",
    checkPlace: "Rome, Italy",
    sections: [fuelPosted("it-fuel", "RM", "Province of Rome", ["diesel", "petrol95"]), loans("IT", "Italy")],
  },
];

// ---------- the view model ----------

export interface CityFigure {
  id: string;
  label: string;
  kind: FigureKind;
  /** "Paid (recorded sales)", "Official statistic", "Posted pump price (not a receipt)". */
  kindLabel: string;
  measure: "median" | "average";
  valueText: string;
  unit: string;
  rangeText: string | null;
  /** Records behind the figure: always 5 or more; null for an official statistic without a published count. */
  n: number | null;
  nounText: string | null;
  /** "from 14,094 recorded sales", or "official statistic: the publisher gives no sample size". */
  sampleText: string;
  confidence: "high" | "medium" | "low" | null;
  /** "12 months to 27 November 2026". */
  periodText: string;
  /** ISO day of the library snapshot the figure comes from. */
  asOf: string;
  changeText: string | null;
  caveat: string | null;
  /** One quotable sentence, with value, period, sample and kind. */
  sentence: string;
}

export interface CitySection {
  id: SectionId;
  heading: string;
  scope: string;
  question: string;
  /** The FAQ answer: the figures' sentences with the source and as-of date. */
  answer: string;
  source: PageSource;
  basis: string;
  figures: CityFigure[];
  asOf: string;
  /** ISO 8601 date or interval for the dataset. */
  temporal: string;
  /** An example price-check sentence built from the first figure (null where the check does not cover the category). */
  checkQuestion: string | null;
  checkPath: string | null;
}

export interface CityPage {
  slug: string;
  name: string;
  local: string | null;
  country: string;
  countrySlug: string;
  countryName: string;
  path: string;
  place: string;
  h1: string;
  title: string;
  description: string;
  /** The topics of the page as a phrase: "home sale prices, rents and fuel prices". */
  topics: string;
  asOf: string;
  sections: CitySection[];
  /** Sections left out and why. */
  notShown: { id: SectionId; heading: string; why: string }[];
}

export interface CitySkipped {
  slug: string;
  name: string;
  reason: string;
  found: SectionId[];
  missing: { id: SectionId; why: string }[];
}

export interface CityBuild {
  pages: CityPage[];
  skipped: CitySkipped[];
}

// ---------- reading the library ----------

export interface CityRow {
  area: string;
  item: string;
  n: number;
  median: number;
  low: number;
  high: number;
}

export interface CityLibrary {
  day(sourceId: string): { date: string; rows: CityRow[] } | null;
  currency(sourceId: string): string | null;
  source(sourceId: string): { info: SourceInfo; nominalCounts: boolean } | null;
}

/** The library that ships with this deployment. Memoised: it cannot change inside one build. */
export function shippedLibrary(): CityLibrary {
  const days = new Map<string, { date: string; rows: CityRow[] } | null>();
  return {
    day(sourceId) {
      if (!days.has(sourceId)) {
        try {
          days.set(sourceId, readLatestDay(sourceId));
        } catch {
          days.set(sourceId, null);
        }
      }
      return days.get(sourceId) ?? null;
    },
    currency: (sourceId) => readMeta(sourceId)?.currency ?? null,
    source(sourceId) {
      const s = SOURCE_PLUGINS.find((x) => x.info.id === sourceId);
      return s ? { info: s.info, nominalCounts: !!s.nominalCounts } : null;
    },
  };
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthYear = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m && MONTHS_EN[Number(m[2]) - 1] ? `${MONTHS_EN[Number(m[2]) - 1]} ${m[1]}` : iso;
};
const quarterOf = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `Q${Math.ceil(Number(m[2]) / 3)} ${m[1]}` : iso;
};

/** The period a figure covers, as a phrase that completes "... in <phrase>" or "... <phrase>". */
export function periodText(kind: PeriodKind, date: string): string {
  switch (kind) {
    case "window12m":
      return `the 12 months to ${longDate(date)}`;
    case "completions":
      return `sales completed in ${monthYear(date)}`;
    case "month":
      return monthYear(date);
    case "quarter":
      return quarterOf(date);
    case "day":
      return longDate(date);
    case "week":
      return `the week of ${longDate(date)}`;
  }
}

const PREPOSITION: Record<PeriodKind, string> = {
  window12m: "in",
  completions: "for",
  month: "in",
  quarter: "in",
  day: "on",
  week: "in",
};

function moneyText(v: number, currency: string, spec: FigureSpec): string {
  if (spec.percent) return `${v.toFixed(2)}%`;
  return spec.digits ? moneyFixed(v, currency, spec.digits) : fmtMoney(v, currency);
}

const KIND_LABEL: Record<FigureKind, string> = {
  paid: "Paid (recorded sales)",
  statistic: "Official statistic",
  posted: "Posted pump price (not a receipt)",
};

function kindOf(info: SourceInfo): FigureKind {
  return info.price_type === "transaction" ? "paid" : info.price_type === "posted_pump_price" ? "posted" : "statistic";
}

function sentenceFor(f: Omit<CityFigure, "sentence">, spec: FigureSpec): string {
  const when = `${PREPOSITION[spec.period]} ${f.periodText}`;
  const value = `${f.valueText}${spec.percent ? ` ${f.unit}` : ` ${f.unit}`}`;
  if (f.kind === "statistic") {
    const sample = f.n !== null ? `from ${int(f.n)} ${f.nounText ?? "records"} as counted by the publisher` : "the publisher gives no sample size";
    const change = f.changeText ? `, ${f.changeText}` : "";
    return `${f.label}: ${f.measure} ${value} ${when}${change}. An official statistic (${sample}).`;
  }
  const range = f.rangeText ? `, typical range ${f.rangeText} (10th to 90th percentile)` : "";
  const sample = `${f.n !== null ? `${int(f.n)} ${f.nounText ?? "records"}` : "no count"}`;
  if (f.kind === "posted") return `${f.label}: median posted price ${value} ${when}${range}, across ${sample}. Posted prices, not receipts.`;
  return `${f.label}: median ${value} ${when}${range}, from ${sample}. Prices paid, from recorded sales. Confidence: ${f.confidence}.`;
}

/** One figure from the library, or null when the library does not hold a figure we may show. Pure. */
export function buildFigure(spec: FigureSpec, lib: CityLibrary): CityFigure | null {
  const day = lib.day(spec.sourceId);
  const src = lib.source(spec.sourceId);
  const currency = lib.currency(spec.sourceId);
  if (!day || !src || !currency) return null;
  const row = day.rows.find((r) => r.area === spec.area && r.item === spec.item);
  if (!row || !finite(row.median) || row.median <= 0) return null;
  const kind = kindOf(src.info);
  // A source with nominal counts stores a placeholder, never a real count: treat it as having none.
  const counted = !src.nominalCounts && hasCount(row.n);
  const n = counted ? row.n : null;
  if (n !== null && n < MIN_PUBLISH) return null; // never a figure from fewer than 5 records
  // A paid or posted price is a figure built from records: it must state its count. Only a published statistic may go without.
  if (kind !== "statistic" && n === null) return null;
  const fromRecords = kind !== "statistic";
  const hasRange = fromRecords && finite(row.low) && finite(row.high) && row.low > 0 && row.low <= row.high;
  const confidence = fromRecords && n !== null ? (confidenceLabel(n) as CityFigure["confidence"]) : null;
  let changeText: string | null = null;
  if (spec.yoyItem) {
    const y = day.rows.find((r) => r.area === spec.area && r.item === spec.yoyItem);
    if (y && finite(y.median)) {
      const v = Math.round(y.median * 10) / 10;
      changeText = v === 0 ? "unchanged on a year earlier" : `${v > 0 ? "up" : "down"} ${Math.abs(v)}% on a year earlier (as published)`;
    }
  }
  const base: Omit<CityFigure, "sentence"> = {
    id: spec.id,
    label: spec.label,
    kind,
    kindLabel: spec.id !== "appraised" ? KIND_LABEL[kind] : "Official statistic (an appraisal, not a price paid)",
    measure: fromRecords ? "median" : (spec.measure ?? "average"),
    valueText: moneyText(row.median, currency, spec),
    unit: spec.unit,
    rangeText: hasRange ? `${moneyText(row.low, currency, spec)} to ${moneyText(row.high, currency, spec)}` : null,
    n,
    nounText: n !== null ? (spec.noun ?? "records") : null,
    sampleText:
      n !== null ? `from ${int(n)} ${spec.noun ?? "records"}` : "official statistic: the publisher gives no sample size",
    confidence,
    periodText: periodText(spec.period, day.date),
    asOf: day.date,
    changeText,
    caveat: spec.caveat ?? null,
  };
  return { ...base, sentence: sentenceFor(base, spec) };
}

// ---------- sections and pages ----------

const HEADING: Record<SectionId, string> = {
  homes: "What homes sold for",
  rent: "Rents",
  fuel: "Fuel prices",
  groceries: "Groceries",
  loans: "Loan and mortgage rates",
};

const SECTION_WORD: Record<SectionId, string> = {
  homes: "home sale prices",
  rent: "rents",
  fuel: "fuel prices",
  groceries: "grocery prices",
  loans: "loan and mortgage rates",
};

const newest = (a: string, b: string) => (a > b ? a : b);

/** The plain question a section answers (also the FAQ question). */
function questionFor(city: CityDef, sec: SectionSpec): string {
  if (sec.question) return sec.question;
  switch (sec.id) {
    case "homes":
      return `What do homes sell for in ${city.name}?`;
    case "rent":
      return `What is the average rent in ${city.name}?`;
    case "fuel":
      return `How much does fuel cost in ${city.name}?`;
    case "groceries":
      return `What do everyday groceries cost in ${city.name}?`;
    case "loans":
      return `What mortgage rate are banks charging near ${city.name}?`;
  }
}

/** A plain-sentence example for the price check (/api/v1/check?question=...): it uses today's figure as the price, to be replaced by
 *  the price the reader was quoted. Only for categories the sentence check reads (home sales, rent, fuel, loan rates). */
export function checkQuestionFor(city: CityDef, sec: SectionSpec, first: CityFigure, spec: FigureSpec, value: number, currency: string): string | null {
  const where = city.checkPlace ?? city.name;
  if (sec.id === "homes" && first.kind === "paid") return `Is ${fmtMoney(Math.round(value), currency)} a fair price for a home in ${where}?`;
  if (sec.id === "rent") return `Is ${fmtMoney(Math.round(value), currency)} a month a fair rent in ${where}?`;
  if (sec.id === "fuel" && (spec.item === "diesel" || spec.item === "petrol95")) {
    const fuel = spec.item === "diesel" ? "diesel" : "unleaded 95 petrol";
    return `Is ${moneyFixed(value, currency, 3)} a litre a fair price for ${fuel} in ${where}?`;
  }
  if (sec.id === "loans" && spec.id === "mortgage") return `Is ${value.toFixed(2)}% a fair mortgage rate in ${countryName(city.country)}?`;
  return null;
}

export const CHECK_PATH = "/api/v1/check";

function buildSection(city: CityDef, sec: SectionSpec, lib: CityLibrary): { section: CitySection | null; why: string } {
  const figures: CityFigure[] = [];
  const used: FigureSpec[] = [];
  for (const spec of sec.figures) {
    const f = buildFigure(spec, lib);
    if (f) {
      figures.push(f);
      used.push(spec);
    }
  }
  if (!figures.length) return { section: null, why: "The price library holds no figure we may show here (missing, or fewer than 5 records behind it)." };
  const srcId = used[0].sourceId;
  const src = lib.source(srcId);
  if (!src) return { section: null, why: "The source is not registered." };
  const asOf = figures.reduce((a, f) => newest(a, f.asOf), "");
  const first = figures[0];
  const firstSpec = used[0];
  const day = lib.day(srcId)!;
  const row = day.rows.find((r) => r.area === firstSpec.area && r.item === firstSpec.item)!;
  const checkQuestion = checkQuestionFor(city, sec, first, firstSpec, row.median, lib.currency(srcId)!);
  const question = questionFor(city, sec);
  const source = pageSourceOf(src.info);
  const answer =
    `${figures.map((f) => f.sentence).join(" ")} ` +
    `Scope: ${sec.scope}. Source: ${noFullStop(shortPublisher(source.publisher))}. Figures as of ${longDate(asOf)}.`;
  const temporal = firstSpec.period === "window12m" ? `${monthsBefore(first.asOf, 12)}/${first.asOf}` : first.asOf;
  const homesAppraised = sec.id === "homes" && first.id === "appraised";
  return {
    section: {
      id: sec.id,
      heading: sec.heading ?? (homesAppraised ? "What homes are valued at" : HEADING[sec.id]),
      scope: sec.scope,
      question,
      answer,
      source,
      basis: PRICE_TYPE_BASIS[src.info.price_type] ?? "",
      figures,
      asOf,
      temporal,
      checkQuestion,
      checkPath: checkQuestion ? `${CHECK_PATH}?question=${encodeURIComponent(checkQuestion)}` : null,
    },
    why: "",
  };
}

const orList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Builds every city page from a library, and says which cities were skipped and why. Pure. */
export function buildCityPages(lib: CityLibrary = shippedLibrary(), cities: CityDef[] = CITIES, minSections = MIN_SECTIONS): CityBuild {
  const pages: CityPage[] = [];
  const skipped: CitySkipped[] = [];
  for (const city of cities) {
    const sections: CitySection[] = [];
    const missing: { id: SectionId; why: string }[] = [];
    for (const id of SECTION_ORDER) {
      const spec = city.sections.find((s) => s.id === id);
      if (!spec) {
        missing.push({ id, why: city.absent?.[id] ?? `No source in the ProofPrice library covers ${SECTION_WORD[id]} for ${city.name} yet.` });
        continue;
      }
      const res = buildSection(city, spec, lib);
      if (res.section) sections.push(res.section);
      else missing.push({ id, why: res.why });
    }
    if (sections.length < minSections) {
      skipped.push({
        slug: city.slug,
        name: city.name,
        reason: `Only ${sections.length} section${sections.length === 1 ? "" : "s"} of real data (${minSections} needed)`,
        found: sections.map((s) => s.id),
        missing,
      });
      continue;
    }
    const countrySlug = city.country.toLowerCase();
    const asOf = sections.reduce((a, s) => newest(a, s.asOf), "");
    const names = sections.map((s) => SECTION_WORD[s.id]);
    const head = sections[0].figures[0];
    pages.push({
      slug: city.slug,
      name: city.name,
      local: city.local ?? null,
      country: city.country,
      countrySlug,
      countryName: countryName(city.country),
      path: `/prices/${countrySlug}/${city.slug}`,
      place: city.place,
      h1: `What people actually pay in ${city.name}`,
      title: `Prices in ${city.name}: ${orList(names.slice(0, 3))}`,
      topics: orList(names),
      description:
        `${city.name} prices from official data: ${orList(names)}. Each figure shows its source, licence, period and sample size, ` +
        `labelled as paid, official statistic or posted. First figure: ${head.label} ${head.valueText} ${head.unit} (${head.kind === "statistic" ? "official statistic" : head.kind}).`,
      asOf,
      sections,
      notShown: missing.map((m) => ({ id: m.id, heading: HEADING[m.id], why: m.why })),
    });
  }
  return { pages, skipped };
}

let cache: CityBuild | null = null;

/** The city pages of this deployment. Memoised: the library cannot change inside one build. */
export function loadCityPages(): CityBuild {
  return (cache ??= buildCityPages());
}

export function cityPages(): CityPage[] {
  return loadCityPages().pages;
}

export function findCityPage(countrySlug: string, slug: string): CityPage | undefined {
  return cityPages().find((p) => p.countrySlug === countrySlug && p.slug === slug);
}

export function cityPagesIn(countrySlug: string): CityPage[] {
  return cityPages().filter((p) => p.countrySlug === countrySlug);
}

/** Every city page path, for the sitemap and llms-full.txt. */
export function cityPagePaths(): string[] {
  return cityPages().map((p) => p.path);
}

/** The newest library day behind a city page (sitemap lastmod). */
export function newestCityDay(): string | null {
  return cityPages().reduce<string | null>((a, p) => (a && a > p.asOf ? a : p.asOf), null);
}
