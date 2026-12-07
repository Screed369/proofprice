// View model for /trust: live figures only, never a hard-coded number. Pure: the caller passes the inputs and the clock.
// A figure that cannot be worked out is null and its text says "not available" (never zero, never a guess). Every figure carries an
// "as of" time. The freshness count is the same count as `python3 -I scripts/library_freshness.py report`: sources that still collect
// (have a harvest()) and have a library meta.json, counted as fresh when the daily collector visited them within the last 30 hours.

import type { SourceMeta } from "../library/store";
import { PRICE_TYPE_SHORT } from "../price-types";
import { STALE_MAX_DAYS } from "../stale";
import type { UsageReport } from "../usage";

/** Same default as scripts/library_freshness.py (--max-age-hours). */
export const FRESH_MAX_AGE_HOURS = 30;
export const NOT_AVAILABLE = "not available";
export const ERROR_WINDOW_DAYS = 7;

export interface TrustSource {
  id: string;
  /** true when the source feeds the daily library (has harvest()) */
  collected: boolean;
  /** true when the source can stand in from our copy (has harvest() and historyKey()) */
  canAnswerFromCopy: boolean;
  staleMaxDays?: number;
  licence: string;
  priceType: string;
  library: SourceMeta | null;
}

export interface TrustInput {
  now: Date;
  /** Number of MCP tools, or null when it cannot be counted. */
  toolCount: number | null;
  sources: TrustSource[];
  /** The usage report for the last 7 days; null when it could not be read in time. */
  usage: UsageReport | null;
}

export interface Counted {
  text: string; // what the page prints: a number, or "not available"
  value: number | null;
  asOf: string; // ISO time the figure was worked out
}

export interface TrustView {
  asOf: string;
  tools: Counted;
  sources: Counted;
  freshness: { fresh: number | null; total: number | null; percent: number | null; text: string; maxAgeHours: number; asOf: string; newestVisit: string | null };
  fromCopy: { ids: { id: string; lastOkAt: string | null; error: string }[] | null; text: string; asOf: string };
  errors: {
    state: "figure" | "no_questions" | "off" | "unavailable";
    share: number | null; // 0..1, only when state is "figure"
    errors: number | null;
    questions: number | null;
    text: string;
    days: number;
    asOf: string;
  };
  licences: { name: string; count: number; ids: string[] }[];
  priceTypes: { type: string; label: string; count: number }[];
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** "12.3%" with one decimal, or "less than 0.1%" for a tiny non-zero share, or "0%" for none. */
export function percentText(share: number): string {
  const p = share * 100;
  if (p === 0) return "0%";
  if (p < 0.1) return "less than 0.1%";
  return `${p.toFixed(1)}%`;
}

export function freshnessOf(sources: TrustSource[], now: Date) {
  const counted = sources.filter((s) => s.collected && s.library);
  if (counted.length === 0) return { fresh: null, total: null, percent: null, newestVisit: null as string | null };
  const limit = FRESH_MAX_AGE_HOURS * 3600_000;
  let fresh = 0;
  let newest: number | null = null;
  for (const s of counted) {
    const t = ms(s.library!.last_harvest_at);
    if (t !== null && now.getTime() - t <= limit) fresh++;
    if (t !== null && (newest === null || t > newest)) newest = t;
  }
  return { fresh, total: counted.length, percent: Math.round((1000 * fresh) / counted.length) / 10, newestVisit: newest === null ? null : new Date(newest).toISOString() };
}

const DATA_CHECK_HOLD = /^Data check held back/;

/** The licence families the sources page text falls into, tried in order against the start of a source's licence wording. Wording that
 *  matches none is grouped as the publisher's own terms of use (each source's exact wording and link are on /sources). */
const LICENCE_FAMILIES: { name: string; test: RegExp }[] = [
  { name: "Licence wording not yet confirmed (free tier only)", test: /^(UNVERIFIED|UNCLEAR|UNCONFIRMED|Not stated|Not confirmed|No licen[cs]e|No reuse licen[cs]e)/i },
  { name: "Open Government Licence (UK, Canada and provinces)", test: /^Open Government Licen[cs]e/i },
  { name: "Creative Commons Attribution-ShareAlike (CC BY-SA)", test: /^(Creative Commons Attribution[- ]?ShareAlike|CC BY-SA)/i },
  { name: "Creative Commons Attribution (CC BY)", test: /^(Creative Commons Attribution(?![- ]?NoDeriv)|Creative Commons Atribucion|CC BY(?![- ]?(SA|ND)))/i },
  { name: "Creative Commons CC0 (no rights reserved)", test: /^(CC0|Creative Commons CCZero)/i },
  { name: "Public domain", test: /^Public domain/i },
  { name: "Singapore Open Data Licence", test: /^Singapore Open Data/i },
  { name: "Licence Ouverte (Etalab)", test: /^Licence Ouverte/i },
  { name: "Datenlizenz Deutschland (dl-de)", test: /^Datenlizenz Deutschland/i },
  { name: "Open Data Commons Open Database Licence (ODbL)", test: /^Open Data Commons Open Database/i },
  { name: "Statistics Canada Open Licence", test: /^Statistics Canada Open Licen[cs]e/i },
  { name: "Hong Kong DATA.GOV.HK terms of use", test: /^DATA\.GOV\.HK/i },
  { name: "Taiwan Open Government Data Licence", test: /^(Government Open Data Licen[cs]e|Open Government Data Licen[cs]e)/i },
  { name: "opendata.swiss terms of use", test: /^opendata\.swiss/i },
];
const OWN_TERMS = "The publisher's own terms of use";

/** The licence family of a source's licence wording. Empty wording is "Licence not stated". */
export function licenceFamily(licence: string | null | undefined): string {
  const t = String(licence ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "Licence not stated";
  for (const f of LICENCE_FAMILIES) if (f.test.test(t)) return f.name;
  if (/Creative Commons Attribution(?![- ](ShareAlike|NoDeriv))/i.test(t.slice(0, 250))) return "Creative Commons Attribution (CC BY)";
  return OWN_TERMS;
}

/** Sources whose last collection reported an error while we still hold a copy recent enough to answer from. */
export function fromCopyOf(sources: TrustSource[], now: Date) {
  const rows: { id: string; lastOkAt: string | null; error: string }[] = [];
  for (const s of sources) {
    if (!s.collected || !s.canAnswerFromCopy || !s.library || !s.library.last_error) continue;
    if (DATA_CHECK_HOLD.test(s.library.last_error)) continue; // our own data check kept the previous figure: the publisher answered
    const ok = ms(s.library.last_ok_at);
    const maxDays = Math.max(s.staleMaxDays ?? STALE_MAX_DAYS, STALE_MAX_DAYS);
    if (ok === null || now.getTime() - ok > maxDays * 86400_000) continue; // no copy recent enough: it would fail, not answer from a copy
    rows.push({ id: s.id, lastOkAt: s.library.last_ok_at, error: String(s.library.last_error).replace(/\s+/g, " ").slice(0, 160) });
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

export function errorShareOf(usage: UsageReport | null, now: Date): TrustView["errors"] {
  const base = { days: ERROR_WINDOW_DAYS, asOf: now.toISOString(), share: null, errors: null, questions: null };
  if (!usage) {
    return { ...base, state: "unavailable", text: `${NOT_AVAILABLE}: the usage counts could not be read just now.` };
  }
  if (!usage.enabled) {
    return { ...base, state: "off", text: `${NOT_AVAILABLE}: the anonymous usage meter is switched off, so no share is worked out.` };
  }
  const to = usage.period?.to ?? now.toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (ERROR_WINDOW_DAYS - 1) * 86400_000).toISOString().slice(0, 10);
  const byDay = (usage.by_day ?? []).filter((d) => d.day >= from && d.day <= to);
  let questions = 0;
  let errors = 0;
  for (const d of byDay) {
    questions += d.real_questions ?? 0;
    errors += d.real_by_status?.error ?? 0;
  }
  if (questions === 0) {
    return { ...base, state: "no_questions", asOf: `${to}`, text: `${NOT_AVAILABLE}: no real questions were counted in the last ${ERROR_WINDOW_DAYS} days, so there is no share to work out.` };
  }
  const share = errors / questions;
  return { state: "figure", share, errors, questions, days: ERROR_WINDOW_DAYS, asOf: `${to}`, text: percentText(share) };
}

export function buildTrustView(input: TrustInput): TrustView {
  const now = input.now;
  const asOf = now.toISOString();
  const f = freshnessOf(input.sources, now);
  const copy = input.sources.some((s) => s.collected && s.library) ? fromCopyOf(input.sources, now) : null;
  const licenceMap = new Map<string, string[]>();
  const typeMap = new Map<string, number>();
  for (const s of input.sources) {
    const name = licenceFamily(s.licence);
    licenceMap.set(name, [...(licenceMap.get(name) ?? []), s.id]);
    typeMap.set(s.priceType, (typeMap.get(s.priceType) ?? 0) + 1);
  }
  return {
    asOf,
    tools: { value: input.toolCount, text: input.toolCount === null ? NOT_AVAILABLE : String(input.toolCount), asOf },
    sources: input.sources.length
      ? { value: input.sources.length, text: String(input.sources.length), asOf }
      : { value: null, text: NOT_AVAILABLE, asOf },
    freshness: {
      ...f,
      text: f.total === null ? NOT_AVAILABLE : `${f.fresh} of ${f.total} collected sources (${f.percent}%)`,
      maxAgeHours: FRESH_MAX_AGE_HOURS,
      asOf,
    },
    fromCopy: {
      ids: copy,
      text: copy === null ? NOT_AVAILABLE : copy.length === 0 ? "none" : `${copy.length}`,
      asOf,
    },
    errors: errorShareOf(input.usage, now),
    licences: [...licenceMap.entries()]
      .map(([name, ids]) => ({ name, count: ids.length, ids: ids.sort() }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    priceTypes: [...typeMap.entries()]
      .map(([type, count]) => ({ type, label: (PRICE_TYPE_SHORT as Record<string, string>)[type] ?? type, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}
