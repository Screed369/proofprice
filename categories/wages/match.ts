// Matching plain words to an official occupation, shared by the wages sources (pure, no network).
// Each source passes its own occupation list (code, title, level, size) and a few everyday words its titles do not use.

export interface Occupation {
  code: string;
  title: string;
  /** The publisher's name for the level, e.g. "detailed" (BLS) or "4-digit" (ONS). */
  level: string;
  /** 0 for the most detailed level, higher for broader groups: detailed titles are preferred when words fit several. */
  rank: number;
  /** Jobs or employment the publisher states (any unit), used only to break ties between titles that fit equally. */
  size: number;
}

export interface OccMatch {
  match: Occupation | null;
  /** Other occupations the words also fit (best first), or the closest ones when nothing fits. */
  others: Occupation[];
  how: "code" | "title" | "alias" | "words" | "none";
}

const STOP = new Set(["and", "of", "the", "a", "an", "in", "for", "or", "except", "all", "other", "job", "jobs", "pay", "salary", "wage", "wages", "nec", "n", "e", "c"]);

/** Lower-case word stems: plurals folded ("nurses" -> "nurse", "secretaries" -> "secretary"), punctuation and filler words dropped. */
export function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** Match free text to one occupation of a list (pure). `code` is the occupation code the text names, if it is written as one. */
export function matchOccupationIn(
  list: Occupation[],
  raw: string,
  o: { code?: string | null; aliases?: Record<string, string> } = {},
): OccMatch {
  const byCode = new Map(list.map((x) => [x.code, x]));
  const order = (a: Occupation, b: Occupation) => a.rank - b.rank || b.size - a.size;
  if (o.code) {
    const hit = byCode.get(o.code) ?? null;
    return { match: hit, others: hit ? [] : list.filter((x) => x.code.slice(0, 2) === o.code!.slice(0, 2) && x.rank === 0).sort(order).slice(0, 5), how: hit ? "code" : "none" };
  }
  const q = words(raw);
  if (!q.length) return { match: null, others: [], how: "none" };
  const qs = q.join(" ");
  const fits = list
    .filter((x) => {
      const t = new Set(words(x.title));
      return q.every((w) => t.has(w));
    })
    .sort(order);
  const exact = list.filter((x) => words(x.title).join(" ") === qs).sort(order);
  if (exact.length) return { match: exact[0], others: fits.filter((x) => x.code !== exact[0].code).slice(0, 5), how: "title" };
  const alias = o.aliases?.[qs] ?? o.aliases?.[raw.toLowerCase().trim()];
  if (alias && byCode.has(alias)) {
    const hit = byCode.get(alias)!;
    return { match: hit, others: fits.filter((x) => x.code !== hit.code).slice(0, 5), how: "alias" };
  }
  if (fits.length) return { match: fits[0], others: fits.slice(1, 6), how: "words" };
  // Nothing fits every word: the closest titles by words shared (a word also counts when one is the start of the other, 4+ letters).
  const scored = list
    .map((x) => {
      const t = words(x.title);
      const score = q.filter((w) => t.some((y) => y === w || (Math.min(y.length, w.length) >= 4 && (y.startsWith(w) || w.startsWith(y))))).length;
      return { x, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || order(a.x, b.x));
  return { match: null, others: scored.slice(0, 5).map((s) => s.x), how: "none" };
}
