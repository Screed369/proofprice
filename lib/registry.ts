// The registry: everything about tools and sources is derived from the plug-in folders.
// MCP tools, REST routes, coverage, openapi.json, llms.txt, the home page and the smoke tests all read from here.

import { NAME_YOUR_APP } from "./usage";
import { z, ZodTypeAny } from "zod";
import { CATEGORY_MODULES, SOURCE_MODULES } from "./registry.generated";
import type { CategoryPlugin, HandleContext, Params, SourceInfo, SourcePlugin, ToolPlace } from "./plugin";
import { num } from "./plugin";
import { PRICE_TYPE_LABEL } from "./price-types";
import { normaliseCountry } from "./countries";
import { InputError, SourceError, isSourceOutage, withDeadline } from "./http";
import { PriceAnswer, fmtMoney, METHOD_URL, withCategoryEvidence } from "./answer";
import { failingDays, readDaily, readMeta } from "./library/store";
import { readHistoryMeta, readMonthly } from "./library/backfill";
import { STALE_MAX_DAYS, STALE_MAX_DAYS_REFERENCE, asFallback, staleAnswer } from "./stale";
import { MIN_PUBLISH, hasCount, passesGate } from "./stats";
import { joinAnd } from "./text";

export const CATEGORIES: CategoryPlugin[] = CATEGORY_MODULES;
export const SOURCE_PLUGINS: SourcePlugin[] = SOURCE_MODULES;
export const SOURCES: Record<string, SourceInfo> = Object.fromEntries(SOURCE_PLUGINS.map((s) => [s.info.id, s.info]));

export function sourcesFor(categoryId: string): SourcePlugin[] {
  return SOURCE_PLUGINS.filter((s) => s.category === categoryId);
}

export function categoryById(id: string): CategoryPlugin | undefined {
  return CATEGORIES.find((c) => c.id === id);
}

export function categoryByRestPath(p: string): CategoryPlugin | undefined {
  return CATEGORIES.find((c) => c.restPath === p);
}

/** Countries a category covers, in a stable order. */
export function countriesFor(categoryId: string): string[] {
  return [...new Set(sourcesFor(categoryId).flatMap((s) => s.countries))];
}

/** The source that answers for a country. When several sources cover the same country (for example GB has one for solar costs and one
 *  for heat pumps), the request decides: the first whose `serves(params)` says yes; without params, or when none says yes, the first. */
export function findSource(categoryId: string, country: string, params?: Params): SourcePlugin | undefined {
  const here = sourcesFor(categoryId).filter((s) => s.countries.includes(country));
  if (params && here.length > 1) return here.find((s) => s.serves?.(params)) ?? here[0];
  return here[0];
}

// ---------- parameter schemas (shared tool params + each source's notes, values and extra params) ----------

function unwrap(schema: ZodTypeAny): { inner: ZodTypeAny; optional: boolean } {
  if (schema instanceof z.ZodOptional) return { inner: (schema as any).unwrap(), optional: true };
  return { inner: schema, optional: false };
}

function descriptionOf(schema: ZodTypeAny): string {
  return schema.description ?? unwrap(schema).inner.description ?? "";
}

export function isNumberParam(schema: ZodTypeAny): boolean {
  return unwrap(schema).inner instanceof z.ZodNumber;
}

/** The full parameter set of a category's tool, without country. */
export function paramSchemas(cat: CategoryPlugin): Record<string, ZodTypeAny> {
  const srcs = sourcesFor(cat.id);
  const out: Record<string, ZodTypeAny> = {};
  for (const [name, base] of Object.entries(cat.params)) {
    let schema = base;
    const extraValues = srcs.flatMap((s) => s.paramValues?.[name] ?? []);
    const { inner, optional } = unwrap(base);
    if (extraValues.length && inner instanceof z.ZodEnum) {
      const values = [...new Set([...extraValues, ...((inner as any).options as string[])])] as [string, ...string[]];
      schema = optional ? z.enum(values).optional() : z.enum(values);
    } else if (extraValues.length) {
      throw new Error(`Source adds values to "${name}" in ${cat.id}, but that parameter is not a list of choices`);
    }
    const notes = srcs.map((s) => s.paramNotes?.[name]).filter(Boolean);
    const desc = [descriptionOf(base), ...notes].filter(Boolean).join(" ");
    out[name] = desc ? schema.describe(desc) : schema;
  }
  const claimed = new Map<string, string>();
  for (const s of srcs) {
    for (const [name, schema] of Object.entries(s.extraParams ?? {})) {
      if (name === "country" || name in cat.params) {
        throw new Error(`${s.info.id} adds parameter "${name}", but ${cat.id} already has it: use paramNotes or paramValues instead`);
      }
      if (claimed.has(name)) {
        throw new Error(`Sources ${claimed.get(name)} and ${s.info.id} both add "${name}" to ${cat.id}: move it into categories/${cat.id}`);
      }
      claimed.set(name, s.info.id);
      out[name] = schema;
    }
  }
  return out;
}

export function countryHelp(cat: CategoryPlugin): string {
  const help = sourcesFor(cat.id).map((s) => s.countryHelp).join("; ");
  return cat.countryHelp ? `${cat.countryHelp} ${help}` : help;
}

/** Zod shape for the MCP tool: country (enum of covered countries) + every parameter. */
export function toolShape(cat: CategoryPlugin): Record<string, ZodTypeAny> {
  const countries = countriesFor(cat.id);
  if (!countries.length) throw new Error(`No sources for category ${cat.id}`);
  return { country: z.enum(countries as [string, ...string[]]).describe(countryHelp(cat)), ...paramSchemas(cat) };
}

/** One entry per source and country behind a tool, with what the registry knows about it. Category descriptions are written
 *  from this, never with country names typed in, so they cannot go stale when a source is added. */
export function toolPlaces(cat: CategoryPlugin): ToolPlace[] {
  return sourcesFor(cat.id).flatMap((s) =>
    s.countries.map((code) => ({
      place: s.placeName,
      code,
      freshness: s.info.freshness,
      priceType: s.info.price_type,
      priceTypeLabel: PRICE_TYPE_LABEL[s.info.price_type] ?? s.info.price_type,
      sourceName: s.info.name,
      publisher: s.info.publisher,
      whatIsRecorded: s.info.what_is_recorded,
    })),
  );
}

/** One entry per place, not per country: a source that covers 20 countries is named once, with its country codes together
 *  ("Bulgaria, Croatia ... (country BG, HR, CY ...)"), instead of the same long place name 20 times. This is most of the size of a
 *  tool list that an AI has to read in full before it asks anything. */
export function mergePlaces(places: ToolPlace[]): ToolPlace[] {
  const out = new Map<string, ToolPlace>();
  for (const p of places) {
    const key = JSON.stringify([p.place, p.freshness, p.priceType, p.sourceName, p.publisher, p.whatIsRecorded]);
    const seen = out.get(key);
    if (!seen) out.set(key, { ...p });
    else if (!seen.code.split(", ").includes(p.code)) seen.code += `, ${p.code}`;
  }
  return [...out.values()];
}

export function toolDescription(cat: CategoryPlugin): string {
  return cat.description(mergePlaces(toolPlaces(cat)));
}

/** Words callers use for "the place", in the order we prefer them as the category's own location parameter. */
const LOCATION_WORDS = ["town", "area", "region"] as const;
/** Spellings of a place that we accept for any category that has a location parameter. */
const LOCATION_ALIASES = ["town", "city", "area", "place", "municipality", "region"] as const;
/** Old spellings some sources still read themselves, so they stay valid even though no manifest lists them. */
const LEGACY_PARAMS = ["department", "days", "months"];

/** The parameter a category uses for "where": town, else area, else region. Undefined when the category has no place (medicines, broadband ...). */
export function locationParam(cat: CategoryPlugin): string | undefined {
  const names = Object.keys(paramSchemas(cat));
  return LOCATION_WORDS.find((w) => names.includes(w));
}

/** Every query parameter name a category accepts over REST: country, its parameters, anything a source adds or documents. */
export function acceptedParams(cat: CategoryPlugin): string[] {
  const srcs = sourcesFor(cat.id);
  const names = new Set<string>(["country", ...Object.keys(paramSchemas(cat)), ...LEGACY_PARAMS]);
  for (const s of srcs) {
    for (const k of Object.keys(s.paramNotes ?? {})) names.add(k);
    for (const k of Object.keys(s.paramValues ?? {})) names.add(k);
  }
  return [...names];
}

/** REST query string -> params. A place given as city, area, place or municipality (when the category calls it something else) is
 *  moved to the category's own location parameter, so it is never silently ignored. Other parameters are passed through
 *  (aliases like `department` keep working); the REST routes then reject names nobody reads with unknownParams(). */
export function paramsFromQuery(cat: CategoryPlugin, q: URLSearchParams): Params {
  const schemas = paramSchemas(cat);
  const known = new Set(acceptedParams(cat));
  const target = locationParam(cat);
  const out: Params = {};
  for (const [k, v] of q.entries()) {
    if (v === "") continue;
    out[k] = schemas[k] && isNumberParam(schemas[k]) ? Number(v) : v;
  }
  if (target && out[target] === undefined) {
    for (const alias of LOCATION_ALIASES) {
      if (alias !== target && !known.has(alias) && out[alias] !== undefined) {
        out[target] = out[alias];
        delete out[alias];
        break;
      }
    }
  }
  return out;
}

/** Query-string noise added by browsers, proxies, platforms and trackers (Vercel's `_vercel_share`, utm_*, click ids, cache busters).
 *  It says nothing about the question, so it is ignored, never an error. */
export function isTransportNoise(name: string): boolean {
  return /^(_|__|utm_|x-vercel|x-forwarded)/i.test(name) || ["ppcheck", "fbclid", "gclid", "msclkid", "cb", "nocache", "cachebust", "callback", "ref", "source"].includes(name.toLowerCase());
}

/** Names in a REST request that this category does not read. Empty when every name is valid. */
export function unknownParams(cat: CategoryPlugin, params: Params): string[] {
  const known = new Set(acceptedParams(cat));
  return Object.keys(params).filter((k) => !known.has(k) && !isTransportNoise(k));
}

/** Throws InputError (HTTP 400) listing the valid names when a REST request carries a parameter nobody reads, so a wrong place or
 *  filter can never come back as an ok answer for something else. */
export function assertKnownParams(cat: CategoryPlugin, params: Params): void {
  const bad = unknownParams(cat, params);
  if (!bad.length) return;
  const valid = acceptedParams(cat).filter((k) => !LEGACY_PARAMS.includes(k));
  const place = locationParam(cat);
  throw new InputError(
    `Unknown parameter${bad.length > 1 ? "s" : ""} ${bad.map((b) => `"${b}"`).join(", ")} for /api/v1/${cat.restPath}. ` +
      `Valid parameters: ${valid.join(", ")}.` +
      (place ? ` Give the place as "${place}".` : " This tool has no place parameter."),
  );
}

// ---------- answering ----------

/** A required parameter sent as an empty or blank string (an MCP client that fills every field, a form with an empty box) is the same
 *  as a missing one: answer 400 with a working example, so usage logs bad_request and not "no_matches" (Gap G20261030-2). A category's
 *  own prepare() may fill a default first (NZ contracts what=all); only a value still blank after it is refused. */
export function assertNoBlankRequired(cat: CategoryPlugin, raw: Params, prepared: Params, src: SourcePlugin): void {
  const isBlank = (v: unknown) => v === null || (typeof v === "string" && v.trim() === "");
  for (const name of cat.required ?? []) {
    if (!(name in raw) || !isBlank(raw[name]) || !isBlank(prepared[name])) continue;
    const ex = src.examples.find((e) => e.params && e.params[name] !== undefined && e.params[name] !== "")?.params ?? src.examples[0]?.params;
    const qs = ex ? Object.entries(ex).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&") : `country=${src.countries[0]}&${name}=...`;
    throw new InputError(`${name} is required and was sent empty. Give a value, for example /api/v1/${cat.restPath}?${qs}.`);
  }
}

/** Gap G20261101-BADREQ: every 400 about a call (REST and MCP both answer through runCategory) names the required parameters and
 *  ends with up to 3 working example calls from the sources' own examples, the asked country's first. Error body only; once per message. */
export function withBadRequestHelp(cat: CategoryPlugin, params: Params, err: InputError): InputError {
  if (/Working examples:/.test(err.message)) return err;
  const asked = typeof params.country === "string" ? params.country.trim().toUpperCase() : "";
  const sources = sourcesFor(cat.id);
  const ordered = [...sources.filter((s) => s.countries.includes(asked)), ...sources.filter((s) => !s.countries.includes(asked))];
  const seen = new Set<string>();
  const calls: string[] = [];
  for (const s of ordered) {
    const ex = s.examples[0];
    if (!ex) continue;
    const path = `/api/v1/${cat.restPath}?${new URLSearchParams(ex.params).toString()}`;
    if (seen.has(path)) continue;
    seen.add(path);
    calls.push(path);
    if (calls.length === 3) break;
  }
  const need = ["country", ...(cat.required ?? [])];
  const out = new InputError(
    `${err.message} Required parameters: ${need.join(", ")}.` + (calls.length ? ` Working examples: ${calls.join(" ; ")}.` : ""),
    err.detail,
    err.status,
  );
  return out;
}

/** Which source answers a request, and the request after the category's own normalisation (country upper-cased, fuel aliases ...).
 *  Throws InputError for a missing or uncovered country or invalid input. Shared by runCategory, runHistory and the answer pages. */
export function pickSource(cat: CategoryPlugin, params: Params): { src: SourcePlugin; prepared: Params } {
  const country = normaliseCountry(params.country);
  const covered = countriesFor(cat.id);
  if (!country) {
    // Missing country is the biggest single cause of refused calls (usage top_bad_requests, 30 Oct 2026). We never guess a country
    // from a place name, but we show a ready-to-copy call so the caller can fix it in one step.
    const eg = covered.includes("US") ? "US" : covered[0];
    // If another parameter is exactly a country name or code (area=Ireland), point at it: a suggestion, never an automatic guess.
    const hint = Object.entries(params).find(([k, v]) => k !== "country" && typeof v === "string" && normaliseCountry(v) && covered.includes(normaliseCountry(v)!));
    const didYouMean = hint ? ` "${String(hint[1])}" in ${hint[0]} looks like a country: send country=${normaliseCountry(hint[1])} instead.` : "";
    throw new InputError(
      `country is required: one of ${covered.join(", ")}.${didYouMean} Add the ISO code of the country the place is in, for example /api/v1/${cat.restPath}?country=${eg}&... ` +
        `(use the pricepaid_coverage tool or /api/v1/coverage?category=${cat.id} for working examples).`,
    );
  }
  const src = findSource(cat.id, country);
  if (!src) {
    const labels = sourcesFor(cat.id).map((s) => s.info.country);
    throw new InputError(`${cat.noun} are available for ${joinAnd(labels)} so far. Not yet: ${String(params.country)}. Send country as one of: ${covered.join(", ")}.`);
  }
  const withCountry = { ...params, country };
  const prepared = cat.prepare ? cat.prepare(withCountry) : withCountry;
  assertNoBlankRequired(cat, params, prepared, src);
  const chosen = findSource(cat.id, country, prepared) ?? src;
  cat.guard?.(chosen, prepared, (c) => findSource(cat.id, c, { ...prepared, country: c })?.info.id, covered);
  return { src: chosen, prepared };
}

/** The longest one live answer may take, in milliseconds. Vercel stops a function after 60 s (maxDuration) with a bare "Task timed
 *  out" and no answer at all, so we give up on a slow official source well before that: the caller then gets our library copy
 *  (stale-if-error) or a plain error within this time. The REST routes, the MCP category tools and the price check all answer
 *  through runCategory, so this one limit bounds all of them. */
export const ANSWER_DEADLINE_MS = 40_000;

/** The longest a fallback source may take once the primary has failed. With ANSWER_DEADLINE_MS this stays inside Vercel's 60 s. */
export const FALLBACK_DEADLINE_MS = 15_000;

/** How long to wait for a source whose collector has been failing and for which we hold a copy: callers get the copy fast. */
export const FAILING_SOURCE_DEADLINE_MS = 12_000;

/** Collector errors that mean the publisher is down or slow (not a data-check hold or a layout change, where the live answer may be fine). */
const OUTAGE_LIKE = /timed out|timeout|could not reach|ECONN|ETIMEDOUT|HTTP 5\d\d|firewall/i;

/** The wait for one live answer. Normally the full deadline. When the daily collector's last run failed with an outage-like error
 *  within the copy window and the source can answer from the library, waiting 40 s only delays the same stale answer: the
 *  live smoke showed 18 to 30 s waits for BR electricity, US Detroit and TW wholesale before the copy was served. */
export function effectiveDeadlineMs(src: SourcePlugin, baseMs: number, now: Date = new Date()): number {
  if (!src.harvest || !src.historyKey) return baseMs;
  try {
    const meta = readMeta(src.info.id);
    if (!meta?.last_error || !OUTAGE_LIKE.test(meta.last_error)) return baseMs;
    const days = failingDays(meta, now);
    const window = Math.min(Math.max(src.staleMaxDays ?? STALE_MAX_DAYS, STALE_MAX_DAYS), STALE_MAX_DAYS_REFERENCE);
    if (days === null || days > window) return baseMs;
    return Math.min(baseMs, FAILING_SOURCE_DEADLINE_MS);
  } catch {
    return baseMs;
  }
}

export interface RunOptions {
  /** Replaces ANSWER_DEADLINE_MS. Tests pass a few milliseconds. */
  deadlineMs?: number;
  /** Replaces the source list (tests pass fake sources to check the fallback order). Default: SOURCE_PLUGINS. */
  sources?: SourcePlugin[];
}

/** Sources that declare they can stand in for `primary` in `country` (SourcePlugin.fallbackFor), in registry order. */
export function fallbackSources(primary: SourcePlugin, country: string, all: SourcePlugin[] = SOURCE_PLUGINS): SourcePlugin[] {
  return all.filter(
    (s) =>
      s !== primary &&
      s.category === primary.category &&
      primary.countries.includes(country) &&
      !!s.fallbackFor?.sources.includes(primary.info.id) &&
      s.fallbackFor.countries.includes(country),
  );
}

/** What is wrong with the sources' fallbackFor declarations, one plain sentence each (empty when all is well). The registry gate
 *  (tests/registry.test.ts) fails on any: every listed source must exist in the same category, and every listed country must be one
 *  of theirs and not one the fallback already answers for itself. */
export function fallbackProblems(all: SourcePlugin[] = SOURCE_PLUGINS): string[] {
  const out: string[] = [];
  const byId = new Map(all.map((s) => [s.info.id, s]));
  for (const s of all) {
    const fb = s.fallbackFor;
    if (!fb) continue;
    const where = `sources/${s.info.id}: fallbackFor`;
    if (!fb.sources.length) out.push(`${where}.sources is empty`);
    if (!fb.countries.length) out.push(`${where}.countries is empty`);
    const targets: SourcePlugin[] = [];
    for (const id of fb.sources) {
      const t = byId.get(id);
      if (!t) out.push(`${where} names "${id}", which is not a registered source (check the id, or whether that source is offline)`);
      else if (t === s) out.push(`${where} names the source itself`);
      else if (t.category !== s.category) out.push(`${where} names "${id}", which answers ${t.category}, not ${s.category}`);
      else targets.push(t);
    }
    for (const c of fb.countries) {
      if (!/^[A-Z]{2}$/.test(c)) out.push(`${where}: country "${c}" must be an ISO 3166 alpha-2 code`);
      else if (s.countries.includes(c) && (!s.serves || s.serves({ country: c }))) out.push(`${where}: ${c} is already one of this source's own countries`);
      else if (!targets.some((t) => t.countries.includes(c))) out.push(`${where}: ${c} is not a country of any of ${fb.sources.join(", ")}`);
    }
    if (fb.label !== undefined && !fb.label.trim()) out.push(`${where}.label is empty`);
  }
  return out;
}

/** Run one source's handle() within a deadline; a source that does not answer in time fails with a SourceError (504), an outage. */
function handleWithin(src: SourcePlugin, params: Params, ctx: HandleContext, deadlineMs: number): Promise<PriceAnswer> {
  return withDeadline((async () => src.handle(params, ctx))(), deadlineMs, () => {
    console.warn(`[deadline] ${src.info.id} did not answer within ${deadlineMs} ms`);
    return new SourceError(
      `The official source did not respond within ${Math.max(1, Math.round(deadlineMs / 1000))} seconds, so ProofPrice stopped waiting. Try again in a minute.`,
      `source ${src.info.id}`,
      504,
    );
  });
}

/** Answer one request. Stale-if-error lives here, once, for every source: if the live official source times out, cannot be
 *  reached or answers with a server error, and the price library holds a recent snapshot for this source, area and item
 *  (a source with harvest() and historyKey()), the answer comes from that snapshot (lib/stale.ts) instead of a 502.
 *  Bad input, an unrecognised reply and sources without library data still fail as before.
 *  A source that has not answered within the deadline counts as down: it fails with a SourceError (status 504) that takes the
 *  same stale-if-error path, so a hung source never holds a request until the platform's own 60 s limit.
 *
 *  Fallback sources: when there is no recent copy either, a source that declares fallbackFor this source and country answers
 *  instead, saying so (lib/stale.ts asFallback). The order is: live primary -> primary's copy (<= 7 days) -> fallback source live
 *  -> fallback source's own copy (<= 7 days) -> the primary's error (502). A fallback is used only when it answers with status ok;
 *  anything else from it (bad input for that source, no figure, its own outage without a copy) ends in the primary's error. */
export async function runCategory(cat: CategoryPlugin, params: Params, ctx: HandleContext = {}, opts: RunOptions = {}): Promise<PriceAnswer> {
  return withCategoryEvidence(cat.id, await runCategoryRaw(cat, params, ctx, opts));
}

async function runCategoryRaw(cat: CategoryPlugin, params: Params, ctx: HandleContext, opts: RunOptions): Promise<PriceAnswer> {
  let picked: { src: SourcePlugin; prepared: Params };
  try {
    picked = pickSource(cat, params);
  } catch (err) {
    throw err instanceof InputError ? withBadRequestHelp(cat, params, err) : err;
  }
  const { src, prepared } = picked;
  const deadlineMs = opts.deadlineMs ?? ANSWER_DEADLINE_MS;
  try {
    return await handleWithin(src, prepared, ctx, opts.deadlineMs === undefined ? effectiveDeadlineMs(src, deadlineMs) : deadlineMs);
  } catch (err) {
    if (err instanceof InputError) throw withBadRequestHelp(cat, params, err);
    if (!isSourceOutage(err)) throw err;
    const query = knownParams(cat, prepared);
    const stale = staleAnswer({ cat, src, params: prepared, query, error: err, baseUrl: ctx.baseUrl });
    if (stale) {
      console.warn(`[stale-if-error] ${src.info.id}: ${(err as Error).message}; answered from the library copy of ${stale.as_of}`);
      return stale;
    }
    for (const fb of fallbackSources(src, String(prepared.country), opts.sources)) {
      let answer: PriceAnswer | null = null;
      try {
        answer = await handleWithin(fb, prepared, ctx, Math.min(deadlineMs, FALLBACK_DEADLINE_MS));
      } catch (fbErr) {
        if (isSourceOutage(fbErr)) answer = staleAnswer({ cat, src: fb, params: prepared, query, error: fbErr, baseUrl: ctx.baseUrl });
        if (!answer) console.warn(`[fallback] ${fb.info.id} could not stand in for ${src.info.id}: ${(fbErr as Error)?.message ?? fbErr}`);
      }
      if (answer && answer.status === "ok") {
        console.warn(`[fallback] ${src.info.id}: ${(err as Error).message}; answered by ${fb.info.id}`);
        return asFallback(answer, src, fb, err);
      }
    }
    throw err;
  }
}

// ---------- history (from the price library) ----------

export interface HistoryAnswer {
  query: Record<string, unknown>;
  status: "ok" | "insufficient_history" | "no_history_yet";
  currency: string | null;
  unit: string | null;
  series: { date: string; median: number; typical_low: number; typical_high: number; sample_size: number | null }[];
  period: { from: string | null; to: string | null };
  change: null | { from_median: number; to_median: number; absolute: number; percent: number };
  sample_size_note?: string;
  price_type: string;
  source: PriceAnswer["source"];
  library: { first_date: string | null; last_date: string | null; days_collected: number; days_since_last_snapshot: number | null };
  method: string;
  method_url: string;
  summary: string;
  notice: string;
}

export function historySources(cat: CategoryPlugin): SourcePlugin[] {
  return sourcesFor(cat.id).filter((s) => (s.harvest || s.backfill) && s.historyKey && !s.noHistory);
}

const daysCache = new Map<string, number>();

/** Days of history held for a category (the best source), to decide whether to offer the history tool.
 *  Read from meta.json (written by the collector) and memoised: the library cannot change inside one deployment. */
export function historyDays(cat: CategoryPlugin): number {
  if (!daysCache.has(cat.id)) {
    daysCache.set(cat.id, Math.max(0, ...historySources(cat).map((s) => readMeta(s.info.id)?.days ?? 0)));
  }
  return daysCache.get(cat.id)!;
}

/** Echo only the parameters the tool understands (never stray query-string keys). */
function knownParams(cat: CategoryPlugin, p: Params): Params {
  const keys = new Set(["country", ...Object.keys(paramSchemas(cat)), "department"]);
  return Object.fromEntries(Object.entries(p).filter(([k, v]) => keys.has(k) && v !== undefined));
}

export function runHistory(cat: CategoryPlugin, params: Params, ctx: HandleContext = {}, today = new Date()): HistoryAnswer {
  const { src, prepared } = pickSource(cat, params);
  if (src.noHistory) throw new InputError(src.noHistory);
  if ((!src.harvest && !src.backfill) || !src.historyKey) {
    throw new InputError(`We do not keep daily history for ${src.info.country} ${cat.noun.toLowerCase()} yet. Send another country, or ask the category's main tool for the current figure.`);
  }
  const monthlyAsked = num(params.months) !== undefined;
  const key = src.historyKey(prepared, { monthly: monthlyAsked });
  if (!key) throw new InputError("History is kept by area and fuel; give an area or postcode and a fuel this source publishes.");
  const days = Math.max(2, Math.min(366, Math.round(num(params.days) ?? 30)));
  const meta = readMeta(src.info.id);
  // The window ends on the last day the library holds (normally today), so a late deploy never hides the data.
  const todayIso = today.toISOString().slice(0, 10);
  // A source with only a backfill (no daily collector) has no meta.json: its monthly window ends at its newest loaded month.
  const histLast = readHistoryMeta(src.info.id)?.last_period;
  const to = meta?.last_date ?? (num(params.months) !== undefined && histLast ? `${histLast}-28` : todayIso);
  const end = new Date(to + "T00:00:00Z");
  const from = new Date(end.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
  // months=N asks for monthly history (loaded by the History backfill) instead of the recent daily snapshots
  const monthsAsked = num(params.months);
  const monthly = monthsAsked !== undefined;
  const nMonths = Math.max(2, Math.min(360, Math.round(monthsAsked ?? 0)));
  const monthTo = to.slice(0, 7);
  const monthFrom = new Date(Date.UTC(Number(monthTo.slice(0, 4)), Number(monthTo.slice(5, 7)) - 1 - (nMonths - 1), 1)).toISOString().slice(0, 7);
  const rows = (monthly
    ? readMonthly(src.info.id, { area: key.area, item: key.item, from: monthFrom, to: monthTo })
    : readDaily(src.info.id, { area: key.area, item: key.item, from, to })
  ).filter((r) => passesGate(r.n));
  const staleDays = meta?.last_date ? Math.max(0, Math.round((Date.parse(todayIso) - Date.parse(meta.last_date)) / 86400000)) : null;
  const hmeta = readHistoryMeta(src.info.id); // a source with only a backfill has no daily meta.json
  const unit = cat.history?.unit?.(key.item) ?? meta?.unit ?? hmeta?.unit ?? null;
  const currency = meta?.currency ?? hmeta?.currency ?? null;
  const itemLabel = cat.history?.itemLabel?.(key.item) ?? key.item;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const change =
    rows.length >= 2
      ? {
          from_median: first.median,
          to_median: last.median,
          absolute: Math.round((last.median - first.median) * 1000) / 1000,
          percent: Math.round(((last.median - first.median) / first.median) * 1000) / 10,
        }
      : null;
  const money = (v: number) => (currency ? fmtMoney(v, currency) : String(v));
  const status: HistoryAnswer["status"] = rows.length >= 2 ? "ok" : rows.length === 1 ? "insufficient_history" : "no_history_yet";
  const summary =
    status === "ok"
      ? `${itemLabel} in ${key.label}: median ${money(last.median)} ${unit ?? ""} on ${last.date}, ` +
        `${change!.percent === 0 ? "unchanged" : change!.percent > 0 ? `up ${change!.percent}%` : `down ${Math.abs(change!.percent)}%`} ` +
        `since ${first.date} (${money(first.median)}). ${rows.length} ${monthly ? "monthly figures" : "daily snapshots"} of ${src.info.publisher}.`
      : status === "insufficient_history"
        ? `Only one day of history so far for ${itemLabel} in ${key.label} (${last.date}: median ${money(last.median)}). History builds up daily.`
        : `No history yet for ${itemLabel} in ${key.label}. ProofPrice snapshots this source once a day; history builds up from the first collection.`;
  const src_ = src.info;
  return {
    query: { ...knownParams(cat, prepared), ...(monthly ? { months: nMonths } : { days }), area_key: key.area, item: key.item },
    status,
    currency,
    unit,
    ...(src.nominalCounts ? { sample_size_note: "The publisher gives one figure and no record count, so sample_size is null in the series." } : {}),
    // An official statistic has no record count: null, also for older stored rows that still carry the former placeholder (5 or 10).
    series: rows.map((r) => ({ date: r.date, median: r.median, typical_low: r.low, typical_high: r.high, sample_size: src.nominalCounts || !hasCount(r.n) ? null : r.n })),
    period: { from: first?.date ?? null, to: last?.date ?? null },
    change,
    price_type: src_.price_type,
    source: {
      id: src_.id,
      name: src_.name,
      publisher: src_.publisher,
      licence: src_.licence,
      licence_url: src_.licence_url,
      attribution: src_.attribution,
      url: src_.homepage,
    },
    library: {
      first_date: meta?.first_date ?? null,
      last_date: meta?.last_date ?? null,
      days_collected: meta?.days ?? 0,
      days_since_last_snapshot: staleDays,
    },
    method: monthly
      ? (readHistoryMeta(src.info.id)?.note ? readHistoryMeta(src.info.id)!.note + " " : "") +
        `Each point is one whole month (median, 10th–90th percentile and count); months with fewer than ${MIN_PUBLISH} records are not shown.`
      : "Once a day ProofPrice takes a snapshot of the official source and stores, for each area and item, the median, 10th–90th percentile and count. " +
        `Days with fewer than ${MIN_PUBLISH} records are not shown.`,
    method_url: (ctx.baseUrl ?? "") + METHOD_URL,
    summary,
    notice: monthly ? "Information, not an offer. Each point is a monthly figure from the publisher's archive." : "Information, not an offer. Each point is that day's snapshot of posted prices.",
  };
}

// ---------- examples, coverage ----------

export function exampleUrls(): { category: string; source: string; path: string; smoke: boolean }[] {
  const out: { category: string; source: string; path: string; smoke: boolean }[] = [];
  for (const s of SOURCE_PLUGINS) {
    const cat = categoryById(s.category);
    if (!cat) continue;
    s.examples.forEach((ex, i) => {
      out.push({
        category: cat.id,
        source: s.info.id,
        path: `/api/v1/${cat.restPath}?${new URLSearchParams(ex.params).toString()}`,
        smoke: ex.smoke ?? i === 0,
      });
    });
  }
  return out;
}

export const COMING_NEXT = [
  "More countries and more kinds of price, one official source at a time (see the sources list for what is live)",
  "Verified receipts",
];

const COVERAGE_PURPOSE = "Real prices actually paid, from official records, in one place for AI agents.";

const COVERAGE_RULES = [
  "Every answer carries its period, confidence, source and licence. Most are a range (median, 10th–90th percentile) with the sample size.",
  "Official statistics (price_type official_statistic, e.g. Eurostat household energy prices) are an average or median published by a statistics office or regulator, with its reference period: no range, and no sample size unless the publisher gives one.",
  "No range is published from fewer than 5 records.",
  "Aggregates only: no individual addresses or personal data are returned for home sales.",
  "Information, not a valuation or offer.",
  NAME_YOUR_APP,
];

/** The complete coverage list, for GET /api/v1/coverage (the smoke test and the Monitor read its examples). Every source in full:
 *  about 140 KB. AI agents get the short version below (coverageView) from the MCP tool. */
export function coverage() {
  return {
    service: "ProofPrice",
    purpose: COVERAGE_PURPOSE,
    tools: CATEGORIES.map((c) => ({
      name: c.tool,
      rest: `/api/v1/${c.restPath}`,
      countries: sourcesFor(c.id).map((s) => s.info.country),
    })),
    sources: SOURCE_PLUGINS.map((s) => s.info),
    examples: exampleUrls().map((e) => e.path),
    // Examples a manifest marks smoke:false on purpose (e.g. an ambiguous word that answers with a list to choose from).
    // They stay in `examples`; the smoke test reads this list to report a 200 with a non-ok status as INFO, not FAIL.
    non_smoke_examples: exampleUrls().filter((e) => !e.smoke).map((e) => e.path),
    rules: COVERAGE_RULES,
    coming_next: COMING_NEXT,
  };
}

// ---------- coverage for AI agents: short unless a slice is asked for ----------

/** The REST path of the complete coverage list. */
export const COVERAGE_PATH = "/api/v1/coverage";

/** How often a source is updated, as one short phrase: the first sentence of its freshness text. A sentence longer than `max`
 *  characters is cut before its first parenthesis if that leaves a phrase, else at a word, and ends in "…". */
export function updateFrequency(freshness: string, max = 100): string {
  const first = freshness.replace(/\s+/g, " ").trim().split(/\.\s/)[0].replace(/\.$/, "");
  if (first.length <= max) return first;
  const aside = first.slice(0, max).indexOf(" (");
  if (aside >= 12) return first.slice(0, aside) + "…";
  let cut = first.slice(0, max);
  if (!/\s/.test(first[max])) cut = cut.replace(/\s+\S*$/, ""); // do not end in the middle of a word
  return cut.replace(/[\s,;:(]+$/, "") + "…";
}

/** How often a tool's sources update. In the short overview (no category or country asked) each entry is cut shorter and at
 *  most three are listed, so the overview stays small however many sources are added; the full detail per slice is unchanged. */
export function frequencies(freshness: string[], brief: boolean): string {
  const all = [...new Set(freshness.map((f) => updateFrequency(f, brief ? 60 : 100)))];
  if (!brief || all.length <= 3) return all.join(" | ");
  return all.slice(0, 3).join(" | ") + ` | and ${all.length - 3} more (ask with this category for each source)`;
}

/** A category by its id, REST path or tool name (any case; /api/v1/ in front is ignored). */
export function lookupCategory(raw: unknown, categories: CategoryPlugin[] = CATEGORIES): CategoryPlugin | undefined {
  const key = String(raw ?? "").trim().toLowerCase().replace(/^\/?(api\/v1\/)?/, "");
  return key ? categories.find((c) => c.id.toLowerCase() === key || c.restPath.toLowerCase() === key || c.tool.toLowerCase() === key) : undefined;
}

export interface CoverageFilter {
  /** A category id, REST path or tool name. */
  category?: string;
  /** An ISO country code (or a common country name). */
  country?: string;
}

/** What the MCP tool pricepaid_coverage answers. By default a short overview of about 11 KB: per category the tool, the countries,
 *  how many sources stand behind it and how often they update, plus where to read the complete list. The complete list is large
 *  (about 140 KB: every source with its licence, attribution and limits), and a tool answer that size is slow to deliver and fills
 *  an AI's context, so the full detail is given per slice instead: ask for a category and/or a country and you get the sources
 *  that match, in full. GET /api/v1/coverage (coverage()) is unchanged and still lists everything. */
export function coverageView(filter: CoverageFilter = {}, baseUrl = "") {
  const wantCategory = (filter.category ?? "").trim();
  const wantCountry = (filter.country ?? "").trim();
  const category = wantCategory ? lookupCategory(wantCategory) : undefined;
  if (wantCategory && !category) {
    throw new InputError(`category must be one of: ${CATEGORIES.map((c) => c.id).join(", ")} (the REST path or the tool name also works).`);
  }
  const country = wantCountry ? normaliseCountry(wantCountry) : null;
  if (wantCountry && !country) throw new InputError("country must be an ISO country code such as IE, GB or FR (a common country name also works).");

  const matching = (c: CategoryPlugin) => sourcesFor(c.id).filter((s) => !country || s.countries.includes(country));
  const tools = (category ? [category] : CATEGORIES)
    .filter((c) => matching(c).length > 0)
    .map((c) => {
      const srcs = matching(c);
      return {
        name: c.tool,
        category: c.id,
        rest: `/api/v1/${c.restPath}`,
        countries: [...new Set(srcs.flatMap((s) => s.countries))],
        source_count: srcs.length,
        update_frequency: frequencies(srcs.map((s) => s.info.freshness), !category && !country),
      };
    });
  const shown = (category ? [category] : CATEGORIES).flatMap((c) => matching(c).map((s) => ({ c, s })));
  const fullUrl = baseUrl + COVERAGE_PATH;
  const scope = [category ? `category ${category.id}` : "", country ? `country ${country}` : ""].filter(Boolean).join(", ");
  const covered = category ? countriesFor(category.id) : [...new Set(CATEGORIES.flatMap((c) => countriesFor(c.id)))];

  const summary = !scope
    ? `${shown.length} official sources stand behind ${tools.length} price tools. This is the short overview. ` +
      `For the full detail of a slice (publisher, licence, attribution, limits, examples) call pricepaid_coverage with a category and/or a country; ` +
      `${fullUrl} lists every source at once.`
    : shown.length
      ? `Full detail for ${shown.length} source${shown.length === 1 ? "" : "s"} (${scope}): publisher, licence, attribution, limits and example requests.`
      : `No ProofPrice source covers ${scope}. Countries covered${category ? ` for ${category.id}` : ""}: ${covered.join(", ")}.`;

  return {
    service: "ProofPrice",
    purpose: COVERAGE_PURPOSE,
    detail: scope ? ("full" as const) : ("summary" as const),
    summary,
    full_coverage_url: fullUrl,
    source_count: shown.length,
    tools,
    ...(scope
      ? {
          filter: { ...(category ? { category: category.id } : {}), ...(country ? { country } : {}) },
          sources: shown.map(({ c, s }) => ({ ...s.info, tool: c.tool, countries: s.countries, status: s.status })),
          examples: exampleUrls()
            .filter((e) => shown.some(({ s }) => s.info.id === e.source))
            .map((e) => e.path),
        }
      : {}),
    rules: COVERAGE_RULES,
    coming_next: COMING_NEXT,
  };
}
