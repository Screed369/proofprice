// Spain fuel must not go dark (7 Dec 2026): the ministry feed has answered HTTP 503 since 2 Dec. es-fuel's library copy may stand in
// for 30 days (the answer says the copy's date); after that the EU Weekly Oil Bulletin answers with Spain's national average and says
// so. Order checked with the real manifests: live primary -> primary copy -> fallback live -> fallback copy -> 502. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const libDir = mkdtempSync(path.join(tmpdir(), "pp-es-window-"));
process.env.PROOFPRICE_LIBRARY_DIR = libDir;

import { SourceError } from "../lib/http";
import { writeDaily, writeMeta } from "../lib/library/store";
import type { SourcePlugin } from "../lib/plugin";
import { SOURCE_PLUGINS, categoryById, fallbackProblems, fallbackSources, runCategory } from "../lib/registry";
import { STALE_MAX_DAYS, staleAnswer } from "../lib/stale";
import { priceAnswerSchema } from "../lib/schemas";
import type { PriceAnswer } from "../lib/answer";

const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const fuelCat = categoryById("fuel")!;
const es = SOURCE_PLUGINS.find((s) => s.info.id === "es-fuel")!;
const wob = SOURCE_PLUGINS.find((s) => s.info.id === "eu-oil-bulletin")!;
const ASK = { country: "ES", area: "28", fuel: "diesel" };

function seed(source: string, rows: { area: string; item: string; median: number }[], date: string, fresh = true) {
  if (fresh) rmSync(path.join(libDir, source), { recursive: true, force: true }); // one snapshot per source per test
  writeDaily(source, {
    date,
    currency: "EUR",
    unit: "per litre",
    rows: rows.map((r) => ({ area: r.area, item: r.item, n: 60, median: r.median, low: r.median - 0.05, high: r.median + 0.1, min: r.median - 0.2, max: r.median + 0.3 })),
  });
  writeMeta(source, {
    source, currency: "EUR", unit: "per litre", first_date: date, last_date: date, days: 1,
    last_harvest_at: null, last_rows: rows.length, last_ok_at: null, last_error: null,
  });
}

async function withDown<T>(body: () => Promise<T>): Promise<T> {
  const original = es.handle;
  es.handle = (async () => {
    throw new SourceError("Source returned HTTP 503", "", 503);
  }) as SourcePlugin["handle"];
  try {
    return await body();
  } finally {
    es.handle = original;
  }
}

test("es-fuel declares a 30-day copy window and the bulletin declares itself a stand-in for Spain", () => {
  assert.equal(es.staleMaxDays, 30);
  assert.ok(es.staleMaxDays! > STALE_MAX_DAYS);
  assert.deepEqual(fallbackSources(es, "ES").map((s) => s.info.id), ["eu-oil-bulletin"]);
  assert.ok(wob.fallbackFor!.sources.includes("es-fuel") && wob.fallbackFor!.countries.includes("ES"));
  assert.deepEqual(fallbackProblems(), []);
  // other daily sources keep the one-week window
  const it = SOURCE_PLUGINS.find((s) => s.info.id === "it-fuel")!;
  assert.equal(it.staleMaxDays, undefined);
});

test("a copy 20 days old stands in, says its date, and is the one answer format", async (t) => {
  t.mock.method(console, "warn", () => {});
  seed("es-fuel", [{ area: "28", item: "diesel", median: 1.55 }, { area: "ALL", item: "diesel", median: 1.52 }], day(-20));
  const a = await withDown(() => runCategory(fuelCat, ASK, { baseUrl: "https://example.test" }));
  assert.equal(a.status, "ok");
  assert.equal(a.source.id, "es-fuel");
  assert.equal(a.extra!.stale, true);
  assert.equal(a.extra!.snapshot_date, day(-20));
  assert.equal(a.as_of, day(-20));
  assert.match(a.summary, new RegExp(`our copy from ${day(-20)}`));
  assert.equal(a.extra!.fallback_for, undefined);
  assert.ok(priceAnswerSchema.safeParse(a).success);
});

test("a copy older than 30 days is not served, and one older than a week was not served before this change", () => {
  const params = { country: "ES", area: "28", fuel: "diesel" };
  const base = { cat: fuelCat, src: es, params, query: params, error: new SourceError("503") };
  seed("es-fuel", [{ area: "28", item: "diesel", median: 1.55 }], day(-29));
  assert.ok(staleAnswer(base), "29 days old: still inside the window");
  seed("es-fuel", [{ area: "28", item: "diesel", median: 1.55 }], day(-31));
  assert.equal(staleAnswer(base), null, "31 days old: outside the window");
  // a source without staleMaxDays keeps seven days
  const it = SOURCE_PLUGINS.find((s) => s.info.id === "it-fuel")!;
  seed("it-fuel", [{ area: "MI", item: "diesel", median: 1.8 }], day(-10));
  const ip = { country: "IT", area: "MI", fuel: "diesel" };
  assert.equal(staleAnswer({ cat: fuelCat, src: it, params: ip, query: ip, error: new SourceError("503") }), null);
});

test("order: primary down, copy past 30 days: the bulletin's live national figure for Spain, saying plainly that it stands in", async (t) => {
  t.mock.method(console, "warn", () => {});
  seed("es-fuel", [{ area: "28", item: "diesel", median: 1.55 }], day(-35));
  // the bulletin's own library row for Spain, as the collector stores it
  seed("eu-oil-bulletin", [{ area: "ES", item: "diesel", median: 1.4931 }], day(-1));
  const a: PriceAnswer = await withDown(() => runCategory(fuelCat, ASK, { baseUrl: "https://example.test" }));
  assert.equal(a.status, "ok");
  assert.equal(a.source.id, "eu-oil-bulletin");
  assert.equal(a.price_type, "official_statistic"); // its own price type, never the station feed's
  assert.equal(a.extra!.fallback_for, "es-fuel");
  assert.equal(a.extra!.primary_error, "Source returned HTTP 503");
  assert.equal(a.extra!.stale, undefined);
  assert.match(a.notice, /^The national source \(.*\) could not be reached; this is the European Commission Weekly Oil Bulletin's national figure instead\./);
  assert.match(a.summary, /national average for Spain, not a figure for/);
  assert.ok(priceAnswerSchema.safeParse(a).success);
});

test("order: the copy (within 30 days) comes before the bulletin; with neither, the primary's 502 stays", async (t) => {
  t.mock.method(console, "warn", () => {});
  seed("es-fuel", [{ area: "28", item: "diesel", median: 1.55 }], day(-25));
  seed("eu-oil-bulletin", [{ area: "ES", item: "diesel", median: 1.4931 }], day(-1));
  const a = await withDown(() => runCategory(fuelCat, ASK));
  assert.equal(a.source.id, "es-fuel");
  assert.equal(a.extra!.stale, true);
  // no copy of es-fuel for this place and nothing for Spain in the bulletin: the honest error
  seed("es-fuel", [{ area: "08", item: "diesel", median: 1.55 }], day(-40));
  seed("eu-oil-bulletin", [{ area: "FR", item: "diesel", median: 1.7 }], day(-1));
  await assert.rejects(() => withDown(() => runCategory(fuelCat, ASK)), /HTTP 503/);
});
