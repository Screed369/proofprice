// The "check a quote" page (/check-a-quote): worked examples of the basket check (`items`), with the evidence each line would be
// compared with. Nothing on the page is typed in by hand: the requests are templates (the price is the number on YOUR quote), and every
// figure is the answer the category's own tool gives, worked out when the page is built from the price library. The network is switched
// off while the page is prepared (lib/site/offline.ts); a line that cannot be answered from the library says "answered live" and shows no number.

import { fmtMoney } from "../answer";
import type { PriceAnswer } from "../answer";
import { CATEGORIES, runCategory } from "../registry";
import { runOffline } from "./offline";

export { QUOTE_PATH, llmsBasketExample } from "./quote-url";
export const QUOTE_PLACEHOLDER = "YOUR_QUOTE";

export interface QuoteLine {
  /** Plain words for the line, as it would read on a quote. */
  label: string;
  category: string;
  params: Record<string, string | number>;
}

export interface QuoteExample {
  id: string;
  title: string;
  story: string;
  lines: QuoteLine[];
}

/** Three worked examples. Only requests: the places and items are real parameters of real categories (tests/quote-check.test.ts keeps them valid). */
export const QUOTE_EXAMPLES: QuoteExample[] = [
  {
    id: "heat-pump",
    title: "A heat pump quote in Great Britain",
    story: "An installer quotes one price for a heat pump, fitted. One line: what did people declare they paid for a heat pump installation when they claimed the grant?",
    lines: [{ label: "Heat pump, installed", category: "home-upgrades", params: { country: "GB", measure: "heat_pump" } }],
  },
  {
    id: "solar-and-heat-pump",
    title: "A quote with two lines: solar panels and a heat pump",
    story: "Quotes often list several jobs. Each line is checked on its own against its own evidence, and the answer counts how many lines look high, typical or low. A total is added up only when every line has a median in the same currency and the same unit, so a price per kilowatt and a price per installation never get a total.",
    lines: [
      { label: "Solar panels, price per kW installed", category: "home-upgrades", params: { country: "GB", measure: "solar_pv" } },
      { label: "Heat pump, installed", category: "home-upgrades", params: { country: "GB", measure: "heat_pump" } },
    ],
  },
  {
    id: "rent-offer",
    title: "A landlord's rent for a two-bedroom home in Dublin",
    story: "The same check works for any price you are about to agree to. Here: is the monthly rent a landlord asks for typical for a two-bedroom home in Dublin, compared with rents that tenants actually pay?",
    lines: [{ label: "Two-bedroom home, Dublin, per month", category: "rent", params: { country: "IE", town: "Dublin", bedrooms: 2 } }],
  },
];

/** The request for an example, with the price left for you to fill in. `items` is a JSON array; send it URL-encoded (or as the items argument over MCP). */
export function exampleItems(ex: QuoteExample): string {
  const lines = ex.lines.map((l) => JSON.stringify({ category: l.category, ...l.params, price: QUOTE_PLACEHOLDER }).replace(`"${QUOTE_PLACEHOLDER}"`, QUOTE_PLACEHOLDER));
  return `[${lines.join(",")}]`;
}

export function exampleRequest(ex: QuoteExample): string {
  return `GET /api/v1/check?items=${exampleItems(ex)}`;
}

export interface EvidenceLine {
  label: string;
  /** False when the library holds no answer for this line: the page then shows no number. */
  figure: boolean;
  headline?: string;
  unit?: string;
  measure?: string;
  range?: string | null;
  count?: number | null;
  source?: string;
  publisher?: string;
  period?: string;
  priceType?: string;
  /** The answer came from the library copy of this date, not a live call (always true while a page is built). */
  asOf?: string;
}

/** What one line is compared with, from the answer the category's tool gives. Pure. */
export function evidenceOf(label: string, a: PriceAnswer | null): EvidenceLine {
  if (!a || a.status !== "ok" || !a.price) return { label, figure: false };
  const p = a.price;
  const ref = a.statistic?.reference_period;
  const { from, to } = a.period ?? { from: null, to: null };
  const period = ref ?? (from && to ? (from === to ? from : `${from} to ${to}`) : (to ?? from ?? ""));
  const hasRange = p.typical_low !== null && p.typical_high !== null && a.price_type !== "official_statistic";
  return {
    label,
    figure: true,
    headline: fmtMoney(p.value, p.currency),
    unit: p.unit,
    measure: p.measure,
    range: hasRange ? `${fmtMoney(p.typical_low as number, p.currency)} to ${fmtMoney(p.typical_high as number, p.currency)}` : null,
    count: a.sample_size,
    source: a.source.name,
    publisher: a.source.publisher,
    period,
    priceType: a.price_type,
    asOf: a.as_of,
  };
}

/** The evidence for every example, worked out from the price library (no network). A line that fails has no figure. */
export async function quoteEvidence(examples: QuoteExample[] = QUOTE_EXAMPLES): Promise<Record<string, EvidenceLine[]>> {
  const out: Record<string, EvidenceLine[]> = {};
  for (const ex of examples) {
    out[ex.id] = await Promise.all(
      ex.lines.map(async (l) => {
        const cat = CATEGORIES.find((c) => c.id === l.category);
        if (!cat) return evidenceOf(l.label, null);
        try {
          return evidenceOf(l.label, await runOffline(() => runCategory(cat, { ...l.params }, {})));
        } catch {
          return evidenceOf(l.label, null);
        }
      }),
    );
  }
  return out;
}
