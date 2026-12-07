// Builds the /api/v1/check?items=... address for a quote, in the browser or anywhere else (pure; no network, no registry).
// Every line is a plain check: category, country, the category's own details, the price on the quote and an optional quantity.

export const QUOTE_MAX_LINES = 20;
export const QUOTE_PATH = "/check-a-quote";

export interface QuoteFormLine {
  category: string;
  country: string;
  /** "town=Dublin, bedrooms=2": the category's own parameters, separated by commas, semicolons or &. */
  details: string;
  price: string;
  quantity: string;
}

export type QuoteUrlResult = { ok: true; url: string; items: Record<string, unknown>[] } | { ok: false; errors: string[] };

/** "town=Dublin, bedrooms=2" -> { town: "Dublin", bedrooms: 2 }. Numbers stay numbers; anything without "=" is reported by the caller. */
export function parseDetails(text: string): { params: Record<string, string | number>; bad: string[] } {
  const params: Record<string, string | number> = {};
  const bad: string[] = [];
  for (const part of text.split(/[,;&\n]/).map((s) => s.trim()).filter(Boolean)) {
    const at = part.indexOf("=");
    const key = at > 0 ? part.slice(0, at).trim() : "";
    const value = at > 0 ? part.slice(at + 1).trim() : "";
    if (!/^[a-z][a-z0-9_]*$/i.test(key) || !value) {
      bad.push(part);
      continue;
    }
    params[key] = /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
  }
  return { params, bad };
}

/** The check address for these lines, or what is wrong with them (one plain sentence per problem). */
export function buildQuoteUrl(lines: QuoteFormLine[], origin = "https://proofprice.com"): QuoteUrlResult {
  const errors: string[] = [];
  const items: Record<string, unknown>[] = [];
  if (lines.length === 0) return { ok: false, errors: ["Add at least one line."] };
  if (lines.length > QUOTE_MAX_LINES) return { ok: false, errors: [`A basket takes at most ${QUOTE_MAX_LINES} lines.`] };
  lines.forEach((l, i) => {
    const n = i + 1;
    const country = l.country.trim().toUpperCase();
    const price = Number(l.price.replace(/,/g, ""));
    if (!l.category) errors.push(`Line ${n}: choose what kind of price this is.`);
    if (!/^[A-Z]{2}$/.test(country)) errors.push(`Line ${n}: the country is the two-letter code, for example IE or GB.`);
    if (!l.price.trim() || !Number.isFinite(price) || price <= 0) errors.push(`Line ${n}: the price on the quote must be a number above zero.`);
    const { params, bad } = parseDetails(l.details);
    if (bad.length) errors.push(`Line ${n}: details are written like town=Dublin, bedrooms=2 (not "${bad[0]}").`);
    let quantity: number | null = null;
    if (l.quantity.trim()) {
      quantity = Number(l.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) errors.push(`Line ${n}: quantity must be a number above zero, or left empty.`);
    }
    const item: Record<string, unknown> = { category: l.category, country, ...params, price };
    if (quantity !== null && quantity > 0) item.quantity = quantity;
    items.push(item);
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, items, url: `${origin.replace(/\/$/, "")}/api/v1/check?items=${encodeURIComponent(JSON.stringify(items))}` };
}

/** One example basket for llms.txt and the API description: a template, with PRICE standing for the number on each quote line. */
export function llmsBasketExample(baseUrl: string): string {
  const lines = [
    { category: "home-upgrades", country: "GB", measure: "heat_pump" },
    { category: "home-upgrades", country: "GB", measure: "solar_pv" },
  ].map((l) => JSON.stringify({ ...l, price: "PRICE" }).replace('"PRICE"', "PRICE"));
  return `GET ${baseUrl}/api/v1/check?items=[${lines.join(",")}] (URL-encode the JSON; replace each PRICE with the number on that line of the quote; page: ${baseUrl}${QUOTE_PATH})`;
}
