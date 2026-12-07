// Small text helpers shared by tool descriptions and summaries.
export function joinOr(items: string[]): string {
  const list = [...new Set(items)];
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
}

export function joinAnd(items: string[]): string {
  const list = [...new Set(items)];
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

export function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "How fresh" text for a tool description: one entry per distinct freshness note, labelled with the places it covers when
 *  the places differ (so 23 countries of one weekly bulletin read once, not 23 times). */
export function freshnessList(places: { place: string; freshness: string }[]): string {
  const groups = new Map<string, string[]>();
  for (const p of places) {
    // Lower-case the first letter after the label, but leave acronyms alone ("ANP publishes", not "aNP publishes").
    const keep = /^[A-Z]{2}/.test(p.freshness);
    const note = keep ? p.freshness : p.freshness.charAt(0).toLowerCase() + p.freshness.slice(1);
    const list = groups.get(note) ?? [];
    if (!list.includes(p.place)) list.push(p.place);
    groups.set(note, list);
  }
  if (groups.size <= 1) return [...groups.keys()][0] ?? "";
  return [...groups.entries()].map(([note, where]) => `${joinAnd(where)}: ${note}`).join("; ");
}

/** The closing sentence of every category tool description: the per-source detail lives in the coverage tool, not in each tool. */
export const SEE_COVERAGE = "Freshness and limits for each source: pricepaid_coverage.";

/** "Countries: IE, GB, FR." for a short list; a count for a long one (the country parameter's enum already lists every code).
 *  Tool descriptions are written with this instead of naming every place and note, so a tool stays small and cannot go stale. */
export function coversLine(places: { code?: string }[], label = "Countries"): string {
  const codes = [...new Set(places.flatMap((p) => (p.code ?? "").split(",").map((c) => c.trim()).filter(Boolean)))];
  if (!codes.length) return "";
  return codes.length <= 24 ? `${label}: ${codes.join(", ")}.` : `${codes.length} ${label.toLowerCase()} (the country parameter lists them).`;
}
