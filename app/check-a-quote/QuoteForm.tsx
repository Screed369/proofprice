"use client";

// The small form on /check-a-quote: builds the /api/v1/check?items=... address in the browser. Nothing is sent anywhere until the person
// opens the address; no price typed here is stored.

import { useMemo, useState } from "react";
import { buildQuoteUrl, QUOTE_MAX_LINES } from "../../lib/site/quote-url";
import type { QuoteFormLine } from "../../lib/site/quote-url";

const blank = (category: string): QuoteFormLine => ({ category, country: "", details: "", price: "", quantity: "" });

export function QuoteForm({ categories, origin }: { categories: { id: string; title: string }[]; origin: string }) {
  const [lines, setLines] = useState<QuoteFormLine[]>([blank("")]);
  const [copied, setCopied] = useState(false);
  const result = useMemo(() => buildQuoteUrl(lines, origin), [lines, origin]);
  const set = (i: number, patch: Partial<QuoteFormLine>) => {
    setCopied(false);
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  };
  const touched = lines.some((l) => l.category || l.country || l.details || l.price);
  return (
    <form className="quote-form" onSubmit={(e) => e.preventDefault()} aria-label="Build a quote check">
      <style>{`
        .quote-form .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 0 0 14px; padding: 12px; border: 1px solid var(--border, #d9d5c7); border-radius: 8px; }
        .quote-form label { display: grid; gap: 4px; font-size: 14px; }
        .quote-form input, .quote-form select, .quote-form button { font: inherit; padding: 8px; border-radius: 6px; border: 1px solid var(--border, #d9d5c7); background: var(--bg, #fff); color: inherit; min-height: 40px; }
        .quote-form button { cursor: pointer; }
        .quote-form .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
        .quote-form .errors { color: var(--danger, #a1351f); margin: 8px 0; padding-left: 1.2em; }
        .quote-form output { display: block; overflow-wrap: anywhere; }
      `}</style>
      {lines.map((l, i) => (
        <fieldset key={i} className="row" style={{ minInlineSize: 0 }}>
          <legend className="small muted">Line {i + 1}</legend>
          <label>
            What kind of price
            <select value={l.category} onChange={(e) => set(i, { category: e.target.value })}>
              <option value="">Choose</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}: {c.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Country (two letters)
            <input value={l.country} maxLength={2} placeholder="GB" autoCapitalize="characters" onChange={(e) => set(i, { country: e.target.value })} />
          </label>
          <label>
            Details
            <input value={l.details} placeholder="measure=heat_pump" onChange={(e) => set(i, { details: e.target.value })} />
          </label>
          <label>
            Price on the quote
            <input value={l.price} inputMode="decimal" placeholder="the number on the quote" onChange={(e) => set(i, { price: e.target.value })} />
          </label>
          <label>
            Quantity (optional)
            <input value={l.quantity} inputMode="decimal" placeholder="1" onChange={(e) => set(i, { quantity: e.target.value })} />
          </label>
          {lines.length > 1 && (
            <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
              Remove
            </button>
          )}
        </fieldset>
      ))}
      <div className="actions">
        <button type="button" disabled={lines.length >= QUOTE_MAX_LINES} onClick={() => setLines((ls) => [...ls, blank("")])}>
          Add a line
        </button>
      </div>
      {touched && !result.ok && (
        <ul className="errors">
          {result.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {result.ok && (
        <div>
          <p className="small muted">Your check address (it opens in the browser and returns JSON):</p>
          <output>
            <code>{result.url}</code>
          </output>
          <div className="actions">
            <a href={result.url} rel="nofollow">
              Open it
            </a>
            <button
              type="button"
              onClick={() => {
                try {
                  void navigator.clipboard?.writeText(result.url).then(() => setCopied(true));
                } catch {
                  /* copying is a convenience; the address is shown above */
                }
              }}
            >
              {copied ? "Copied" : "Copy the address"}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
