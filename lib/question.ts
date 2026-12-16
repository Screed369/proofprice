// The plain-sentence price check: `question` on pricepaid_check_price and GET /api/v1/check.
// "Is €2,400 a month a good rent for a 2-bed in Dublin?" or "I was quoted £350,000 for a terraced house in Bristol" is read by
// fixed rules (no model call, no network) into the fields the check already takes: price, currency, a per-period unit, category,
// country, town and a few category hints (bedrooms, kind of home, fuel). Fields the caller gave explicitly always win; the sentence
// only fills gaps. If the category, country or price cannot be worked out, the check is refused with an InputError that names exactly
// which fields to send. What was understood is echoed back in `extra.understood`. Nothing is guessed from a magnitude: a price is
// never used to decide what kind of price it is.

import { z } from "zod";
import { InputError } from "./http";
import type { CategoryPlugin, Params } from "./plugin";
import { SOURCE_PLUGINS, paramSchemas, pickSource, toolShape } from "./registry";
import { normaliseCountry } from "./countries";
import { findCategory } from "./category-names";

export const QUESTION_MAX = 600;

export interface Understood {
  category: string | null;
  country: string | null;
  price: number | null;
  currency: string | null;
  unit: string | null;
  town: string | null;
  /** Category hints taken from the sentence and accepted by the category's own validation (bedrooms, property_type, fuel ...). */
  hints: Record<string, string | number>;
  /** Fields the sentence supplied (the caller left them out). */
  filled: string[];
  /** Fields the caller gave explicitly that the sentence also said something different about, or that were left as the caller gave them. */
  explicit: string[];
  /** The words that decided the category and country. */
  matched: { category?: string; country?: string };
  /** Things in the sentence that were read but not used, and why. */
  ignored: { field: string; value: string | number; reason: string }[];
}

// ---------- reading the sentence ----------

const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Words of a sentence as lower-case, accent-free tokens (letters and digits only). */
function tokens(s: string): string[] {
  return strip(s).split(/[^a-z0-9]+/).filter(Boolean);
}

const CURRENCY_BY_SYMBOL: Record<string, string> = { "€": "EUR", "£": "GBP", "$": "USD", "us$": "USD", "a$": "AUD", "c$": "CAD", "nz$": "NZD", "hk$": "HKD", "s$": "SGD" };
const CURRENCY_CODES = ["eur", "gbp", "usd", "chf", "aud", "cad", "nzd", "sek", "nok", "dkk", "hkd", "sgd", "twd", "pln", "czk", "huf", "jpy", "brl", "mxn", "cop"];
const CURRENCY_WORDS: Record<string, string> = { euro: "EUR", euros: "EUR", pound: "GBP", pounds: "GBP", quid: "GBP", sterling: "GBP", dollar: "USD", dollars: "USD" };
/** A currency that points to exactly one country. EUR and a bare $ do not. */
const COUNTRY_BY_CURRENCY: Record<string, string> = {
  GBP: "GB", USD: "US", CHF: "CH", AUD: "AU", CAD: "CA", NZD: "NZ", SEK: "SE", NOK: "NO", DKK: "DK", HKD: "HK", SGD: "SG", TWD: "TW",
  PLN: "PL", CZK: "CZ", HUF: "HU", BRL: "BR", MXN: "MX", COP: "CO",
};
/** A bare "$" or "dollars" is the local dollar of these countries. */
const DOLLAR_OF: Record<string, string> = { US: "USD", AU: "AUD", CA: "CAD", NZ: "NZD", HK: "HKD", SG: "SGD", TW: "TWD" };

const NUM = String.raw`\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const SYM = String.raw`us\$|nz\$|hk\$|a\$|c\$|s\$|€|£|\$`;
const CODE = CURRENCY_CODES.join("|");
const WORD = Object.keys(CURRENCY_WORDS).join("|");
const BEFORE = new RegExp(String.raw`(?:(${SYM})|\b(${CODE})\b)\s?(${NUM})(?:\s?(k|m)\b)?`, "gi");
const AFTER = new RegExp(String.raw`(${NUM})(?:\s?(k|m)\b)?\s?(?:(${SYM})|\b(${CODE}|${WORD})\b)`, "gi");
const PERCENT = new RegExp(String.raw`(\d+(?:[.,]\d+)?)\s?(?:%|per\s?cent\b|percent\b|por ciento|pour cent|per cento)`, "gi");
const BEDROOM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, deux: 2, trois: 3, quatre: 4, due: 2, tre: 3, quattro: 4 };
const BED_TAIL = String.raw`(?:-|\s)?(?:beds?|bedrooms?|br|habitaciones|habitacion|dormitorios|dormitorio|chambres?|camere|camera|zimmer)\b`;
const BEDROOMS = new RegExp(String.raw`\b(\d{1,2}|${Object.keys(BEDROOM_WORDS).join("|")})${BED_TAIL}`, "i");

/** "2,400" -> 2400, "2.400" -> 2400, "1.95" and "1,95" -> 1.95, "1.234,56" -> 1234.56. */
export function parseAmount(raw: string): number {
  const s = raw.replace(/[\s  ]/g, "");
  const dot = s.lastIndexOf(".");
  const com = s.lastIndexOf(",");
  let t = s;
  if (dot >= 0 && com >= 0) {
    const d = Math.max(dot, com);
    t = `${s.slice(0, d).replace(/[.,]/g, "")}.${s.slice(d + 1)}`;
  } else if (dot >= 0 || com >= 0) {
    const sep = dot >= 0 ? "." : ",";
    const parts = s.split(sep);
    if (parts.length > 2) t = parts.join("");
    else if (parts[1].length === 3 && parts[0].length <= 3 && parts[0] !== "0") t = parts.join(""); // 2,400 / 2.400: thousands
    else t = `${parts[0]}.${parts[1]}`;
  }
  return Number(t);
}

export interface Amount {
  value: number;
  currency: string | null;
  /** "$" or "dollars" with no country letter in front: which dollar is decided by the country. */
  dollar: boolean;
  percent: boolean;
  /** The number as written, before reading it ("2,400"). */
  raw: string;
  start: number;
  end: number;
}

function currencyOf(sym: string | undefined, word: string | undefined): { currency: string | null; dollar: boolean } {
  const s = (sym ?? "").toLowerCase();
  if (s) return { currency: CURRENCY_BY_SYMBOL[s] ?? null, dollar: s === "$" };
  const w = (word ?? "").toLowerCase();
  if (CURRENCY_CODES.includes(w)) return { currency: w.toUpperCase(), dollar: false };
  return { currency: CURRENCY_WORDS[w] ?? null, dollar: w === "dollar" || w === "dollars" };
}

/** Every amount with a currency (or a percent sign) in the sentence, in order. */
export function findAmounts(text: string): Amount[] {
  const out: Amount[] = [];
  const mult = (k: string | undefined) => (k?.toLowerCase() === "k" ? 1000 : k?.toLowerCase() === "m" ? 1_000_000 : 1);
  for (const m of text.matchAll(BEFORE)) {
    const c = currencyOf(m[1], m[2]);
    out.push({ value: parseAmount(m[3]) * mult(m[4]), ...c, percent: false, raw: m[3], start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(AFTER)) {
    const c = currencyOf(m[3], m[4]);
    const start = m.index!;
    if (out.some((a) => start < a.end && start + m[0].length > a.start)) continue; // already read as "€ 2,400"
    out.push({ value: parseAmount(m[1]) * mult(m[2]), ...c, percent: false, raw: m[1], start, end: start + m[0].length });
  }
  for (const m of text.matchAll(PERCENT)) out.push({ value: parseAmount(m[1]), currency: null, dollar: false, percent: true, raw: m[1], start: m.index!, end: m.index! + m[0].length });
  return out.filter((a) => Number.isFinite(a.value) && a.value > 0).sort((a, b) => a.start - b.start);
}

/** A number with no currency, used only when the sentence has no amount with one: a decimal, or three digits and more, outside bedroom counts. */
function bareNumbers(text: string, taken: Amount[]): number[] {
  const re = new RegExp(NUM, "g");
  const bed = BEDROOMS.exec(text);
  const bedAt = bed ? [bed.index, bed.index + bed[0].length] : null;
  const out: number[] = [];
  for (const m of text.matchAll(re)) {
    const at = m.index!;
    if (taken.some((a) => at >= a.start && at < a.end)) continue;
    if (bedAt && at >= bedAt[0] && at < bedAt[1]) continue;
    const v = parseAmount(m[0]);
    if (!Number.isFinite(v) || v <= 0) continue;
    if (/[.,]\d/.test(m[0]) || v >= 100) out.push(v);
  }
  return out;
}

const PERIODS: [RegExp, string][] = [
  [/\b(?:per|a|each|every|al|par|ao)\s+(?:month|mes|mois|mese)\b|\/\s?(?:month|mo|mes|mois|mese)\b|\b(?:monthly|pcm|mensual|mensuel|mensile|al mes|al mese|par mois)\b/, "per month"],
  [/\b(?:per|a|each|every|la|par)\s+(?:week|semana|semaine|settimana)\b|\/\s?(?:week|wk)\b|\b(?:weekly|pw|semanal|hebdomadaire|settimanale)\b/, "per week"],
  [/\b(?:per|a|each|every|al|par)\s+(?:year|ano|an|anno)\b|\/\s?(?:year|yr)\b|\b(?:annual|annually|yearly|pa|anual|annuel|annuale)\b/, "per year"],
  [/\b(?:per|a|each|every|al|le|por)\s+(?:litre|liter|litro)\b|\/\s?(?:l|litre|liter)\b|\b(?:litre|liter)\s+of\b/, "per litre"],
];

export function periodHint(text: string): string | null {
  const t = strip(text);
  for (const [re, unit] of PERIODS) if (re.test(t)) return unit;
  return null;
}

// ---------- the category ----------

const RENT_WORDS = /\b(?:rent|rents|rental|rentals|renting|rented|letting|lettings|lease|leasing|pcm|tenant|tenancy|landlord|alquiler|alquilar|alquilo|alquilado|arriendo|loyer|louer|loue|affitto|affitti|affittare|affitta|miete|mieten|vermietet)\b/;
const FUEL_WORDS = /\b(?:diesel|petrol|gasoline|gas station|unleaded|fuel|gasolina|gasoleo|gazole|gasoil|essence|carburant|benzina|gasolio|sin plomo|sans plomb|e10|e85|lpg|heating oil|pump price|filling station)\b/;
const LOAN_THING = /\b(?:mortgage|mortgages|loan|loans|hipoteca|hipotecario|pret|credit immobilier|mutuo|mutui|finanziamento|prestamo)\b/;
const LOAN_RATE = /\b(?:rate|rates|interest|apr|taux|tasa|tasas|tasso|tassi|zins|zinsen)\b|%/;
/** Words that say a home is bought or sold. */
const SALE_WORDS = /\b(?:buy|buying|bought|purchase|purchasing|sale|sell|selling|sold|asking price|comprar|compra|compro|venta|vender|acheter|achat|vendre|vente|comprare|acquisto|vendere|vendita|kaufen|kauf)\b/;
/** A kind of home that is sold far more often than named in a rent sentence without a rent word: a house. Flats, apartments, rooms and studios are not here on purpose. */
const HOUSE_WORDS = /\b(?:house|houses|home|homes|terraced|detached|semi detached|semi|bungalow|villa|cottage|townhouse|maison|casa|chalet|haus|reihenhaus)\b/;
const HOME_FLAT_WORDS = /\b(?:flat|flats|apartment|apartments|condo|studio|room|piso|vivienda|apartamento|appartement|appartamento|wohnung|property)\b/;

/** The kinds of price a sentence can be read as. Any other category is sent as the category field. */
export const SENTENCE_CATEGORIES = ["rent", "home-sales", "fuel", "loan-rates"];

const first = (re: RegExp, s: string) => re.exec(s)?.[0] ?? "";

export function categoryOf(text: string): { id: string; word: string } | { id: null; reason: string } {
  const t = strip(text);
  if (LOAN_THING.test(t) && LOAN_RATE.test(t)) return { id: "loan-rates", word: `${first(LOAN_THING, t)} ${first(LOAN_RATE, t)}`.trim() };
  if (RENT_WORDS.test(t)) return { id: "rent", word: first(RENT_WORDS, t) };
  if (FUEL_WORDS.test(t)) return { id: "fuel", word: first(FUEL_WORDS, t) };
  if (SALE_WORDS.test(t)) return { id: "home-sales", word: first(SALE_WORDS, t) };
  if (HOUSE_WORDS.test(t)) return { id: "home-sales", word: first(HOUSE_WORDS, t) };
  if (HOME_FLAT_WORDS.test(t)) return { id: null, reason: `it names a ${first(HOME_FLAT_WORDS, t)} but not whether the price is a rent or a purchase` };
  return { id: null, reason: "no word in it says what kind of price this is" };
}

const FUEL_KINDS: [RegExp, string][] = [
  [/\b(?:diesel|gasoleo|gazole|gasoil|gasolio)\b/, "diesel"],
  [/\b(?:e85)\b/, "e85"],
  [/\b(?:e10)\b/, "e10"],
  [/\b(?:lpg|autogas|gpl)\b/, "lpg"],
  [/\bheating oil\b/, "heating_oil"],
  [/\b(?:98)\b/, "petrol98"],
  [/\b(?:petrol|unleaded|gasoline|gasolina|essence|benzina|sin plomo|sans plomb|95)\b/, "petrol95"],
];
export function fuelOf(text: string): string | null {
  const t = strip(text);
  for (const [re, k] of FUEL_KINDS) if (re.test(t)) return k;
  return null;
}

const HOME_KINDS: [RegExp, string][] = [
  [/\bsemi[- ]?detached\b/, "semi-detached"],
  [/\bterraced\b/, "terraced"],
  [/\bdetached\b/, "detached"],
  [/\b(?:flat|flats|apartment|apartments|piso|apartamento|appartement|appartamento|wohnung|condo)\b/, "apartment"],
  [/\b(?:house|houses|casa|maison|haus)\b/, "house"],
];

export function bedroomsOf(text: string): number | null {
  const t = strip(text);
  if (/\bstudio\b/.test(t)) return 0;
  const m = BEDROOMS.exec(t);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : BEDROOM_WORDS[m[1]];
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : null;
}

// ---------- the place ----------

/** Well-known places that are not in a source example. Registry places (every town, area or city in a source's examples) are added to these. */
const KNOWN_PLACES: Record<string, string[]> = {
  GB: ["London", "Manchester", "Bristol", "Birmingham", "Leeds", "Glasgow", "Edinburgh", "Liverpool", "Cardiff", "Sheffield", "Newcastle", "Nottingham", "Brighton", "Oxford", "Cambridge", "Hackney", "Belfast"],
  IE: ["Dublin", "Cork", "Galway", "Limerick", "Waterford", "Swords", "Kilkenny"],
  ES: ["Madrid", "Barcelona", "Malaga", "Marbella", "Valencia", "Sevilla", "Seville", "Bilbao", "Alicante", "Mijas"],
  FR: ["Paris", "Lyon", "Marseille", "Toulouse", "Bordeaux", "Nice", "Nantes", "Lille", "Strasbourg"],
  IT: ["Roma", "Rome", "Milano", "Milan", "Napoli", "Naples", "Torino", "Turin", "Firenze", "Florence", "Bologna"],
  DE: ["Berlin", "Hamburg", "München", "Munich", "Köln", "Cologne", "Frankfurt", "Stuttgart", "Düsseldorf", "Leipzig"],
  PT: ["Lisboa", "Lisbon", "Porto", "Faro"],
  NL: ["Amsterdam", "Rotterdam", "Utrecht", "Den Haag"],
  US: ["New York", "Los Angeles", "Chicago", "Seattle", "Boston", "Houston", "Miami", "San Francisco", "Austin"],
  AU: ["Sydney", "Melbourne", "Brisbane", "Perth", "Adelaide"],
  CA: ["Toronto", "Vancouver", "Montreal", "Calgary", "Ottawa"],
  NZ: ["Auckland", "Wellington", "Christchurch"],
  AT: ["Wien", "Vienna", "Graz"],
  DK: ["København", "Copenhagen", "Aarhus"],
  SE: ["Stockholm", "Göteborg", "Gothenburg", "Malmö"],
  CH: ["Zürich", "Zurich", "Geneva", "Basel", "Bern"],
};
/** The spelling a source uses, where the sentence used the English one. */
const NATIVE: Record<string, string> = { munich: "München", lisbon: "Lisboa", cologne: "Köln", vienna: "Wien", copenhagen: "København", gothenburg: "Göteborg", rome: "Roma", milan: "Milano", naples: "Napoli", turin: "Torino", florence: "Firenze", zurich: "Zürich", seville: "Sevilla" };

interface PlaceHit {
  display: string;
  /** null: the same place name occurs in more than one country. */
  country: string | null;
}
let PLACE_INDEX: Map<string, PlaceHit> | null = null;

/** Place name -> country, from the registry (every town, area, city and place in a source's examples) and the list above. */
export function placeIndex(): Map<string, PlaceHit> {
  if (PLACE_INDEX) return PLACE_INDEX;
  const idx = new Map<string, PlaceHit>();
  const add = (name: string, country: string) => {
    const display = NATIVE[strip(name)] ?? name.trim();
    const key = strip(display);
    if (key.length < 3 || /^\d+$/.test(key) || !/[a-z]/.test(key)) return;
    const have = idx.get(key);
    if (!have) idx.set(key, { display, country });
    else if (have.country !== country) idx.set(key, { display: have.display, country: null });
  };
  for (const [cc, names] of Object.entries(KNOWN_PLACES)) for (const n of names) add(n, cc);
  for (const s of SOURCE_PLUGINS) {
    for (const e of s.examples) {
      const cc = e.params.country;
      if (!cc) continue;
      for (const k of ["town", "area", "city", "place"]) {
        const v = e.params[k];
        if (!v) continue;
        add(v, cc);
        for (const part of v.split(",")) add(part, cc);
      }
    }
  }
  return (PLACE_INDEX = idx);
}

/** The first known place in the sentence (longest name first at each position), with the country it points to. */
export function findPlace(text: string): { display: string; country: string | null } | null {
  const idx = placeIndex();
  const words = tokens(text);
  const written = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      if (i + n > words.length) continue;
      if (!written.slice(i, i + n).every((w) => /^[A-Z]/.test(w))) continue; // a place is written with capital letters ("Nice" the city, not "nice")
      const hit = idx.get(words.slice(i, i + n).join(" "));
      if (hit) return hit;
    }
  }
  return null;
}

/** A place after "in", "near", "around", "at", "en", "à", "a" or "di" written with capital letters: used when the registry does not know it. */
const PLACE_AFTER = /\b(?:in|near|around|outside|at|en|dans|nel|nella|a)\s+((?:[A-ZÀ-Ý][\p{L}'’.-]+)(?:\s+(?:de|del|di|la|le|les|upon|on|le)?\s*[A-ZÀ-Ý][\p{L}'’.-]+){0,2})/u;
export function guessPlace(text: string): string | null {
  const m = PLACE_AFTER.exec(text);
  if (!m) return null;
  const name = m[1].trim();
  return name.length >= 3 && !normaliseCountry(name) ? name : null;
}

const COUNTRY_WORD_ALIASES: Record<string, string> = {
  irlanda: "IE", irlande: "IE", espagne: "ES", francia: "FR", allemagne: "DE", alemania: "DE", germania: "DE", italie: "IT", portogallo: "PT",
  "royaume uni": "GB", "reino unido": "GB", "regno unito": "GB", "etats unis": "US", "estados unidos": "US", "stati uniti": "US",
};

/** A country named in the sentence ("in Spain", "en España", "UK"). Two-letter words count only as the capitals UK and US. */
export function findCountry(text: string): { code: string; word: string } | null {
  const upper = /\bU\.?K\.?\b/.test(text) ? "GB" : /\bU\.?S\.?A?\.?\b/.test(text) ? "US" : null;
  const words = tokens(text);
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      if (i + n > words.length) continue;
      const w = words.slice(i, i + n).join(" ");
      if (w.length < 4) continue;
      const alias = COUNTRY_WORD_ALIASES[w];
      if (alias) return { code: alias, word: w };
      const c = normaliseCountry(w);
      if (c) return { code: c, word: w };
    }
  }
  return upper ? { code: upper, word: upper === "GB" ? "UK" : "US" } : null;
}

// ---------- putting it together ----------

export interface ParsedQuestion {
  category: string | null;
  categoryWord?: string;
  categoryProblem?: string;
  country: string | null;
  countryWord?: string;
  price: number | null;
  priceProblem?: string;
  currency: string | null;
  unit: string | null;
  town: string | null;
  bedrooms: number | null;
  homeKind: string | null;
  fuel: string | null;
}

/** Read one sentence. Pure and deterministic. */
export function parseQuestion(text: string): ParsedQuestion {
  const out: ParsedQuestion = { category: null, country: null, price: null, currency: null, unit: null, town: null, bedrooms: null, homeKind: null, fuel: null };
  const cat = categoryOf(text);
  if (cat.id !== null) {
    out.category = cat.id;
    out.categoryWord = "word" in cat ? cat.word : undefined;
  } else out.categoryProblem = cat.reason;

  // price
  const amounts = findAmounts(text);
  const wanted = out.category === "loan-rates" ? amounts.filter((a) => a.percent) : amounts.filter((a) => !a.percent);
  const distinct = [...new Set(wanted.map((a) => a.value))];
  let dollar = false;
  if (distinct.length === 1) {
    const a = wanted[0];
    // a pump price written with three decimals ("1.859") is not thousands
    out.price = out.category === "fuel" && /^\d[.,]\d{3}$/.test(a.raw) ? Number(a.raw.replace(",", ".")) : distinct[0];
    out.currency = a.currency;
    dollar = a.dollar;
  } else if (distinct.length > 1) {
    out.priceProblem = `it holds more than one price (${distinct.join(", ")})`;
  } else if (out.category === "loan-rates") {
    out.priceProblem = "it has no rate with a % sign";
  } else {
    const bare = [...new Set(bareNumbers(text, amounts))];
    if (bare.length === 1) out.price = bare[0];
    else out.priceProblem = bare.length > 1 ? `it holds more than one number that could be the price (${bare.join(", ")})` : "it has no price with a currency sign or code";
  }
  if (out.category === "loan-rates") out.currency = null;

  // country: a named country, then a known place, then a currency that belongs to one country only
  const named = findCountry(text);
  const place = findPlace(text);
  if (named) {
    out.country = named.code;
    out.countryWord = named.word;
  } else if (place?.country) {
    out.country = place.country;
    out.countryWord = place.display;
  } else if (out.currency && COUNTRY_BY_CURRENCY[out.currency] && !dollar) {
    out.country = COUNTRY_BY_CURRENCY[out.currency];
    out.countryWord = out.currency;
  }
  if (dollar && out.country && DOLLAR_OF[out.country]) out.currency = DOLLAR_OF[out.country];
  else if (dollar) out.currency = null; // which dollar is not known: left to the evidence's own currency

  // the town: a known place that is not itself a country, else a capitalised name after "in"
  if (place && !normaliseCountry(place.display)) out.town = place.display;
  else if (!place) out.town = guessPlace(text);

  if (out.category === "rent" || out.category === "fuel" || out.category === "loan-rates") out.unit = out.category === "loan-rates" ? null : periodHint(text);
  if (out.category === "rent" || out.category === "home-sales") {
    out.bedrooms = bedroomsOf(text);
    const kind = HOME_KINDS.find(([re]) => re.test(strip(text)));
    out.homeKind = kind ? kind[1] : null;
  }
  if (out.category === "fuel") out.fuel = fuelOf(text);
  return out;
}

const blank = (v: unknown) => v === undefined || v === null || v === "";
const PLACE_FIELDS = ["town", "area", "city", "place", "postcode", "postcode_district", "department", "region", "county", "province", "state"];

function validFor(cat: CategoryPlugin, params: Params): boolean {
  try {
    const { prepared } = pickSource(cat, params);
    return z.object(toolShape(cat)).safeParse(prepared).success;
  } catch {
    return false;
  }
}

function placeOf(args: Record<string, unknown>): string | null {
  const v = ["town", "area", "city", "place"].map((f) => args[f]).find((x) => !blank(x));
  return v === undefined ? null : String(v);
}

export function hasQuestion(raw: Record<string, unknown>): boolean {
  return typeof raw.question === "string" && raw.question.trim() !== "";
}

/** Fill what the caller left out from the sentence. Explicit fields always win. Throws an InputError naming the fields to send when the
 *  category, country or price is still unknown. Returns the arguments without `question`, and what was understood. */
export function applyQuestion(raw: Record<string, unknown>, categories: CategoryPlugin[]): { args: Record<string, unknown>; understood: Understood } {
  const text = String(raw.question ?? "").trim();
  if (text.length > QUESTION_MAX) throw new InputError(`question is too long (${text.length} characters, at most ${QUESTION_MAX}): send one short sentence, or send category, country and price as fields.`);
  const p = parseQuestion(text);
  const { question: _q, ...rest } = raw;
  const args: Record<string, unknown> = { ...rest };
  const filled: string[] = [];
  const explicit: string[] = [];
  const ignored: Understood["ignored"] = [];

  const take = (field: string, value: unknown, given = !blank(args[field])): boolean => {
    if (blank(value)) return false;
    if (given) {
      if (String(args[field]).toLowerCase() !== String(value).toLowerCase()) explicit.push(field);
      return false;
    }
    args[field] = value;
    filled.push(field);
    return true;
  };

  // category: the caller's, else the sentence's (the id must be one the registry has)
  let category: CategoryPlugin | undefined;
  const given = !blank(args.category) ? String(args.category).trim().toLowerCase().replace(/^\/?(api\/v1\/)?/, "") : "";
  if (given) category = findCategory(categories, given).category ?? undefined;
  else if (p.category) category = categories.find((c) => c.id === p.category);
  if (!given && category) {
    args.category = category.id;
    filled.push("category");
  }
  const sentenceCategory = p.category ? categories.find((c) => c.id === p.category) : undefined;
  const sameCategory = !!category && !!sentenceCategory && category.id === sentenceCategory.id;

  if (p.price !== null) take("price", p.price);
  if (p.currency) take("currency", p.currency);
  if (p.unit) take("unit", p.unit);
  if (p.country) take("country", p.country);

  // category hints: only when the sentence and the caller agree on the category, and only those the category's own validation accepts
  const hints: Record<string, string | number> = {};
  if (category && sameCategory) {
    const country = normaliseCountry(args.country);
    const base: Params = { ...(rest as Params), ...(country ? { country } : {}) };
    for (const k of ["category", "price", "currency", "unit", "includes", "negotiate", "guard", "items"]) delete (base as any)[k];
    const have = new Set(Object.keys(paramSchemas(category)));
    const candidates: [string, string | number | null][] = [
      ["fuel", p.fuel],
      ["bedrooms", p.bedrooms],
      ["property_type", p.homeKind],
    ];
    const placeGiven = PLACE_FIELDS.some((f) => !blank(args[f]));
    if (p.town && !placeGiven) candidates.unshift([have.has("town") ? "town" : have.has("area") ? "area" : "", p.town]);
    else if (p.town && placeGiven) {
      const given = placeOf(args);
      if (given && strip(given) !== strip(p.town)) explicit.push(PLACE_FIELDS.find((f) => !blank(args[f])) ?? "town");
    }
    let cur: Params = { ...base };
    for (const [field, value] of candidates) {
      if (!field || value === null || blank(value)) continue;
      if (!have.has(field)) {
        ignored.push({ field, value, reason: `${category.id} has no ${field} parameter` });
        continue;
      }
      if (!blank(args[field])) {
        if (String(args[field]).toLowerCase() !== String(value).toLowerCase()) explicit.push(field);
        continue;
      }
      if (validFor(category, { ...cur, [field]: value })) {
        cur = { ...cur, [field]: value };
        args[field] = value;
        hints[field] = value;
        filled.push(field);
      } else {
        ignored.push({ field, value, reason: "not accepted by the source for this country" });
      }
    }
  }

  // anything still unknown is named, in the words of the field to send
  const missing: string[] = [];
  if (!category) {
    const options = SENTENCE_CATEGORIES.filter((id) => categories.some((c) => c.id === id)).join(", ");
    missing.push(given ? `category (${given} is not a category a sentence can be read as, so send it as the category field)` : `category (${p.categoryProblem ?? "it could not be told"}; one of ${options})`);
  }
  const price = typeof args.price === "number" ? args.price : Number(String(args.price ?? "").replace(/,/g, ""));
  if (blank(args.price) || !Number.isFinite(price) || price <= 0) missing.push(`price (${p.priceProblem ?? "a number above zero"})`);
  if (!normaliseCountry(args.country)) missing.push("country (an ISO code such as IE, GB or ES: no country, known place or one-country currency in the sentence)");
  if (category?.id === "fuel" && blank(args.fuel)) missing.push("fuel (diesel, petrol95, petrol98, e10, e85, lpg ...)");
  if (missing.length) {
    throw new InputError(`Could not work out ${missing.length === 1 ? "one field" : `${missing.length} fields`} from the question, so these are required as fields: ${missing.join("; ")}. Fields you send always win over the sentence.`);
  }

  const understood: Understood = {
    category: category!.id,
    country: normaliseCountry(args.country),
    price,
    currency: blank(args.currency) ? null : String(args.currency),
    unit: blank(args.unit) ? null : String(args.unit),
    town: placeOf(args),
    hints,
    filled,
    explicit: [...new Set(explicit)],
    matched: { ...(p.categoryWord ? { category: p.categoryWord } : {}), ...(p.countryWord ? { country: p.countryWord } : {}) },
    ignored,
  };
  return { args, understood };
}
