// Moving-cost compare: an option of the price check (`compare`), not a tool of its own. Two places, the same few categories
// (rent, home sales, fuel by default), both answers side by side, and a percentage difference ONLY when both sides are ok and share
// currency and unit. Currencies and units are never converted; when no percentage can be given, the reason is said in plain words.
// Each side is exactly what the category's own tool would answer (same code path, cache and stale-if-error); nothing is invented.

import { z } from "zod";
import type { PriceAnswer } from "./answer";
import { fmtMoney } from "./answer";
import { CHECK_NOTICE, sameUnit } from "./check";
import type { CheckDeps } from "./check";
import { normaliseCountry } from "./countries";
import { InputError } from "./http";
import type { CategoryPlugin, HandleContext, Params } from "./plugin";
import { paramSchemas, pickSource, toolShape } from "./registry";
import { shortError } from "./stale";
import { joinAnd } from "./text";

export const COMPARE_DEFAULT_CATEGORIES = ["rent", "home-sales", "fuel"] as const;
export const COMPARE_MAX_CATEGORIES = 6;
/** Fuel needs a fuel type; a moving comparison without one is read as ordinary unleaded 95, and the result says so. */
export const COMPARE_DEFAULT_FUEL = "petrol95";

export interface CompareSide {
  /** The place as the caller wrote it (for example "Dublin, IE"). */
  place: string;
  status: "ok" | "insufficient_data" | "no_matches" | "error";
  /** The category's own answer, exactly as its tool returns it. Absent when the request for this side failed. */
  answer?: PriceAnswer;
  /** Why this side has no answer (the message the category's own tool would give). */
  error?: string;
}

export interface CompareDifference {
  /** (to - from) / from, in percent: positive = the `to` place costs more. */
  percent: number;
  from_value: number;
  to_value: number;
  currency: string;
  unit: string;
  text: string;
}

export interface CompareLine {
  category: string;
  from: CompareSide;
  to: CompareSide;
  /** Null when no honest percentage exists; `reason` then says why. */
  difference: CompareDifference | null;
  reason: string | null;
  cautions: string[];
}

export interface CompareBlock {
  from: Record<string, unknown>;
  to: Record<string, unknown>;
  categories: CompareLine[];
  /** What was assumed or passed through (for example the default fuel). */
  notes: string[];
}

export interface CompareResult {
  summary: string;
  extra: { compare: CompareBlock };
  notice: string;
}

export function isCompareResult(r: unknown): r is CompareResult {
  return Boolean(r && typeof r === "object" && (r as CompareResult).extra && typeof (r as CompareResult).extra === "object" && (r as CompareResult).extra.compare && Array.isArray((r as CompareResult).extra.compare.categories));
}

/** True when the raw arguments ask for a moving-cost compare. */
export function hasCompare(raw: Record<string, unknown>): boolean {
  return raw.compare !== undefined && raw.compare !== null && raw.compare !== "";
}

interface ParsedCompare {
  from: Record<string, unknown>;
  to: Record<string, unknown>;
  shared: Record<string, unknown>;
  categories: CategoryPlugin[];
}

const isPlain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const present = (v: unknown) => v !== undefined && v !== null && v !== "";

/** `compare` as it arrives (an object over MCP, a JSON string in a REST query), checked, with clear errors. */
export function parseCompare(raw: Record<string, unknown>, categories: CategoryPlugin[]): ParsedCompare {
  for (const k of ["category", "price", "items", "question"]) {
    if (present(raw[k])) throw new InputError(`Give either compare (two places side by side) or ${k === "items" ? "items (a basket)" : k === "question" ? "a question" : `a single check with ${k}`}, not both.`);
  }
  let c: unknown = raw.compare;
  if (typeof c === "string") {
    try {
      c = JSON.parse(c);
    } catch {
      throw new InputError('compare must be a JSON object, for example {"from":{"country":"IE","town":"Dublin"},"to":{"country":"ES","town":"Madrid"}}.');
    }
  }
  if (!isPlain(c)) throw new InputError('compare must be an object with "from" and "to" places, for example {"from":{"country":"IE","town":"Dublin"},"to":{"country":"ES","town":"Madrid"}}.');
  const { from, to, categories: cats, ...shared } = c;
  for (const [name, side] of [["from", from], ["to", to]] as const) {
    if (!isPlain(side)) throw new InputError(`compare.${name} is required: an object with the place, for example {"country":"IE","town":"Dublin"}.`);
    if (!present(side.country)) throw new InputError(`compare.${name}.country is required: the ISO country code of the place, for example IE.`);
    if (!normaliseCountry(side.country)) throw new InputError(`compare.${name}.country "${String(side.country)}" is not a country code ProofPrice knows. Use the ISO code, for example IE, GB, ES.`);
  }
  const f = from as Record<string, unknown>;
  const t = to as Record<string, unknown>;
  // category list
  let list: CategoryPlugin[];
  if (cats === undefined || cats === null) {
    list = COMPARE_DEFAULT_CATEGORIES.map((id) => categories.find((x) => x.id === id)).filter((x): x is CategoryPlugin => Boolean(x));
  } else {
    if (!Array.isArray(cats) || cats.length === 0) throw new InputError(`compare.categories must be a list of category names, for example ["rent","home-sales","fuel"]. Known: ${joinAnd(categories.map((x) => x.id))}.`);
    if (cats.length > COMPARE_MAX_CATEGORIES) throw new InputError(`compare.categories holds ${cats.length}; a compare takes at most ${COMPARE_MAX_CATEGORIES}.`);
    list = [];
    for (const raw1 of cats) {
      const key = String(raw1 ?? "").trim().toLowerCase();
      const cat = categories.find((x) => x.id.toLowerCase() === key || x.restPath.toLowerCase() === key || x.tool.toLowerCase() === key);
      if (!cat) throw new InputError(`compare.categories has "${String(raw1)}", which is not a category. Known: ${joinAnd(categories.map((x) => x.id))}.`);
      if (!list.includes(cat)) list.push(cat);
    }
  }
  // every field must belong to at least one chosen category, so a typo is an error and not a silently ignored word
  const known = new Set<string>(["country"]);
  for (const cat of list) for (const k of Object.keys(paramSchemas(cat))) known.add(k);
  for (const [where, obj] of [["compare.from", f], ["compare.to", t], ["compare", shared]] as const) {
    for (const k of Object.keys(obj)) {
      if (!present(obj[k]) || known.has(k)) continue;
      throw new InputError(`${where}.${k} is not a parameter of ${joinAnd(list.map((x) => x.id))}. Known: ${joinAnd([...known].filter((x) => x !== "country").sort())}.`);
    }
  }
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(Object.entries(a).filter(([, v]) => present(v)).map(([k, v]) => [k, String(v).toLowerCase()]).sort()) === JSON.stringify(Object.entries(b).filter(([, v]) => present(v)).map(([k, v]) => [k, String(v).toLowerCase()]).sort());
  if (same(f, t)) throw new InputError("compare.from and compare.to are the same place: give two different places.");
  return { from: f, to: t, shared, categories: list };
}

function label(side: Record<string, unknown>): string {
  const place = ["town", "city", "area", "region", "county", "postcode_district", "postcode", "state", "province", "department", "commune"].map((k) => side[k]).filter(present).map(String)[0];
  const country = String(side.country ?? "").toUpperCase();
  return place ? `${place}, ${country}` : country;
}

/** What `side` plus the shared fields mean for one category: only that category's own parameters, the side's own fields winning. */
function paramsFor(cat: CategoryPlugin, side: Record<string, unknown>, shared: Record<string, unknown>, notes: Set<string>): Params {
  const own = new Set(Object.keys(paramSchemas(cat)));
  const out: Params = {};
  for (const src of [shared, side]) {
    for (const [k, v] of Object.entries(src)) {
      if (k === "country" || !present(v) || !own.has(k)) continue;
      out[k] = v as never;
    }
  }
  if (cat.id === "fuel" && !present(out.fuel)) {
    out.fuel = COMPARE_DEFAULT_FUEL;
    notes.add(`Fuel type not given: compared ${COMPARE_DEFAULT_FUEL} (unleaded 95). Add fuel to compare.`);
  }
  out.country = normaliseCountry(side.country) as string;
  return out;
}

async function oneSide(cat: CategoryPlugin, side: Record<string, unknown>, shared: Record<string, unknown>, deps: CheckDeps, ctx: HandleContext, notes: Set<string>): Promise<CompareSide> {
  const place = label(side);
  try {
    const params = paramsFor(cat, side, shared, notes);
    const { prepared } = pickSource(cat, params);
    const parsed = z.object(toolShape(cat)).safeParse(prepared);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ");
      return { place, status: "error", error: `Invalid parameters for ${cat.id}: ${msg}` };
    }
    const answer = await deps.runCategory(cat, params, ctx);
    return { place, status: answer.status, answer };
  } catch (e) {
    return { place, status: "error", error: e instanceof InputError ? e.message : shortError(e) };
  }
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** The difference between two sides, or the reason there is none. Pure. */
export function compareSides(from: CompareSide, to: CompareSide): { difference: CompareDifference | null; reason: string | null; cautions: string[] } {
  const usable = (s: CompareSide) => s.status === "ok" && s.answer?.price;
  if (!usable(from) || !usable(to)) {
    const why = (s: CompareSide) => (s.status === "error" ? s.error ?? "the request failed" : s.status === "insufficient_data" ? "fewer than 5 matching records, so no range is published" : "no matching records");
    const parts = [from, to].filter((s) => !usable(s)).map((s) => `${s.place}: ${why(s)}`);
    return { difference: null, reason: `No percentage difference: no usable answer for ${parts.join("; and for ")}.`, cautions: [] };
  }
  const a = from.answer as PriceAnswer;
  const b = to.answer as PriceAnswer;
  const pa = a.price!;
  const pb = b.price!;
  if (pa.currency !== pb.currency) {
    return { difference: null, reason: `No percentage difference: ${from.place} is in ${pa.currency} and ${to.place} is in ${pb.currency}. ProofPrice never converts currencies.`, cautions: [] };
  }
  if (!sameUnit(pa.unit, pb.unit)) {
    return { difference: null, reason: `No percentage difference: ${from.place} is priced ${pa.unit} and ${to.place} ${pb.unit}. ProofPrice does not convert between units.`, cautions: [] };
  }
  if (!(pa.value > 0)) return { difference: null, reason: `No percentage difference: the figure for ${from.place} is zero.`, cautions: [] };
  const percent = r1(((pb.value - pa.value) / pa.value) * 100);
  const cautions: string[] = [];
  if (a.price_type !== b.price_type) cautions.push(`The two figures are different kinds of evidence (${a.price_type} for ${from.place}, ${b.price_type} for ${to.place}).`);
  if (pa.measure !== pb.measure) cautions.push(`One figure is a ${pa.measure} and the other a ${pb.measure}.`);
  const dir = percent === 0 ? "the same as" : `${Math.abs(percent)}% ${percent > 0 ? "higher" : "lower"} than`;
  const text = `${to.place} is ${dir} ${from.place}: ${fmtMoney(pb.value, pb.currency)} against ${fmtMoney(pa.value, pa.currency)} ${pa.unit}.`;
  return { difference: { percent, from_value: pa.value, to_value: pb.value, currency: pa.currency, unit: pa.unit, text }, reason: null, cautions };
}

export async function runCompare(raw: Record<string, unknown>, deps: CheckDeps, ctx: HandleContext = {}): Promise<CompareResult> {
  const p = parseCompare(raw, deps.categories);
  const notes = new Set<string>();
  const lines: CompareLine[] = await Promise.all(
    p.categories.map(async (cat) => {
      const [from, to] = await Promise.all([oneSide(cat, p.from, p.shared, deps, ctx, notes), oneSide(cat, p.to, p.shared, deps, ctx, notes)]);
      const d = compareSides(from, to);
      return { category: cat.id, from, to, difference: d.difference, reason: d.reason, cautions: d.cautions };
    }),
  );
  const fromLabel = label(p.from);
  const toLabel = label(p.to);
  const given = lines.filter((l) => l.difference);
  const summary =
    `${fromLabel} to ${toLabel}: ` +
    (lines.length ? lines.map((l) => (l.difference ? `${l.category} ${l.difference.percent > 0 ? "+" : ""}${l.difference.percent}%` : `${l.category} no percentage`)).join(", ") : "nothing to compare") +
    `.${given.length < lines.length ? " Where there is no percentage, the line says why (a different currency or unit, or no usable answer on one side)." : ""}`;
  return {
    summary,
    extra: { compare: { from: p.from, to: p.to, categories: lines, notes: [...notes] } },
    notice: CHECK_NOTICE,
  };
}

/** Every source behind a compare (null when none can be worked out), for the payment gate's source list. */
export function compareSourceCategories(raw: Record<string, unknown>, categories: CategoryPlugin[]): { cat: CategoryPlugin; params: Params }[] | null {
  try {
    const p = parseCompare(raw, categories);
    const notes = new Set<string>();
    return p.categories.flatMap((cat) => [p.from, p.to].map((s) => ({ cat, params: paramsFor(cat, s, p.shared, notes) })));
  } catch {
    return null;
  }
}
