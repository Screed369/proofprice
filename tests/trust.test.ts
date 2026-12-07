// /trust view model (lib/site/trust.ts): live figures only, "not available" and no number when data is missing, an as-of on every figure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PROOFPRICE_LIBRARY_DIR = mkdtempSync(path.join(tmpdir(), "pp-trust-"));

import { PUBLIC_PATHS } from "../lib/open-book";
import type { SourceMeta } from "../lib/library/store";
import { licenceFamily, ERROR_WINDOW_DAYS, FRESH_MAX_AGE_HOURS, NOT_AVAILABLE, buildTrustView, errorShareOf, fromCopyOf, freshnessOf, percentText } from "../lib/site/trust";
import type { TrustSource } from "../lib/site/trust";
import { liveTrustView, toolCount, trustSources } from "../lib/site/trust-live";
import type { UsageReport } from "../lib/usage";

const NOW = new Date("2026-12-07T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const daysAgo = (d: number) => hoursAgo(d * 24);

function meta(id: string, o: Partial<SourceMeta> = {}): SourceMeta {
  return { source: id, currency: "EUR", unit: "per litre", first_date: "2026-01-01", last_date: "2026-12-07", days: 300, last_harvest_at: hoursAgo(5), last_rows: 10, last_ok_at: hoursAgo(5), last_error: null, ...o };
}
function src(id: string, o: Partial<TrustSource> = {}): TrustSource {
  return { id, collected: true, canAnswerFromCopy: true, licence: "Open Government Licence v3.0. More words follow.", priceType: "transaction", library: meta(id), ...o };
}
const usage = (o: Partial<UsageReport> = {}): UsageReport => ({
  enabled: true,
  service: "ProofPrice usage",
  period: { from: "2026-12-01", to: "2026-12-07", days: 7 },
  by_day: [
    { day: "2026-12-06", questions: 60, outside_questions: 60, answered: 50, real_questions: 60, real_by_status: { ok: 50, error: 3, bad_request: 7 }, crawler_questions: 0, handshakes: 1, sessions: null },
    { day: "2026-12-07", questions: 40, outside_questions: 40, answered: 38, real_questions: 40, real_by_status: { ok: 38, error: 2 }, crawler_questions: 0, handshakes: 1, sessions: null },
  ],
  note: "n",
  ...o,
});

test("freshness counts collected sources visited within 30 hours, like scripts/library_freshness.py", () => {
  const f = freshnessOf(
    [
      src("a"),
      src("b", { library: meta("b", { last_harvest_at: hoursAgo(29.9) }) }),
      src("c", { library: meta("c", { last_harvest_at: hoursAgo(30.1) }) }),
      src("d", { library: meta("d", { last_harvest_at: null }) }),
      src("live-only", { collected: false, library: null }), // not collected: not in the count
      src("no-meta", { library: null }), // collector folder without meta: not counted (the script skips it too)
    ],
    NOW,
  );
  assert.equal(FRESH_MAX_AGE_HOURS, 30);
  assert.equal(f.fresh, 2);
  assert.equal(f.total, 4);
  assert.equal(f.percent, 50);
  assert.equal(f.newestVisit, hoursAgo(5));
});

test("freshness has no number when there are no collected sources", () => {
  const v = buildTrustView({ now: NOW, toolCount: null, sources: [src("x", { collected: false, library: null })], usage: null });
  assert.equal(v.freshness.fresh, null);
  assert.equal(v.freshness.percent, null);
  assert.equal(v.freshness.text, NOT_AVAILABLE);
  assert.equal(v.fromCopy.ids, null);
  assert.equal(v.fromCopy.text, NOT_AVAILABLE);
});

test("no sources and no tool count: 'not available', never 0", () => {
  const v = buildTrustView({ now: NOW, toolCount: null, sources: [], usage: null });
  assert.equal(v.tools.value, null);
  assert.equal(v.tools.text, NOT_AVAILABLE);
  assert.equal(v.sources.value, null);
  assert.equal(v.sources.text, NOT_AVAILABLE);
  assert.deepEqual(v.licences, []);
  assert.deepEqual(v.priceTypes, []);
});

test("sources answering from our copy: failed last collection, a copy that is recent enough, and a historyKey", () => {
  const rows = fromCopyOf(
    [
      src("ok"),
      src("down", { library: meta("down", { last_error: "HTTP 503\nfrom publisher", last_ok_at: daysAgo(2) }) }),
      src("too-old", { library: meta("too-old", { last_error: "HTTP 503", last_ok_at: daysAgo(9) }) }),
      src("held", { library: meta("held", { last_error: "Data check held back 1 key for 2026-11-30 (previous kept): x.", last_ok_at: hoursAgo(5) }) }), // the publisher answered
      src("never-ok", { library: meta("never-ok", { last_error: "boom", last_ok_at: null }) }),
      src("no-history", { canAnswerFromCopy: false, library: meta("no-history", { last_error: "boom" }) }),
      src("slow-quarterly", { staleMaxDays: 45, library: meta("slow-quarterly", { last_error: "boom", last_ok_at: daysAgo(30) }) }),
    ],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.id), ["down", "slow-quarterly"]);
  assert.equal(rows[0].error, "HTTP 503 from publisher");
  const v = buildTrustView({ now: NOW, toolCount: 5, sources: [src("ok"), src("down", { library: meta("down", { last_error: "x", last_ok_at: daysAgo(1) }) })], usage: null });
  assert.equal(v.fromCopy.text, "1");
  const none = buildTrustView({ now: NOW, toolCount: 5, sources: [src("ok")], usage: null });
  assert.equal(none.fromCopy.text, "none");
});

test("error share: only status error counts, over real questions, with its as-of day", () => {
  const e = errorShareOf(usage(), NOW);
  assert.equal(e.state, "figure");
  assert.equal(e.errors, 5);
  assert.equal(e.questions, 100);
  assert.equal(e.share, 0.05);
  assert.equal(e.text, "5.0%");
  assert.equal(e.days, ERROR_WINDOW_DAYS);
  assert.equal(e.asOf, "2026-12-07");
});

test("error share: days outside the last 7 are ignored", () => {
  const u = usage({
    by_day: [
      { day: "2026-11-20", questions: 1000, outside_questions: 1000, answered: 0, real_questions: 1000, real_by_status: { error: 1000 }, crawler_questions: 0, handshakes: 0, sessions: null },
      ...usage().by_day!,
    ],
  });
  assert.equal(errorShareOf(u, NOW).questions, 100);
});

test("error share: meter off says so and gives no number", () => {
  const e = errorShareOf({ enabled: false, service: "ProofPrice usage", message: "off", note: "n" }, NOW);
  assert.equal(e.state, "off");
  assert.equal(e.share, null);
  assert.equal(e.errors, null);
  assert.match(e.text, /not available/);
  assert.match(e.text, /switched off/);
});

test("error share: usage unreadable says not available, and no questions gives no share (not 0%)", () => {
  const u = errorShareOf(null, NOW);
  assert.equal(u.state, "unavailable");
  assert.equal(u.share, null);
  assert.match(u.text, /^not available/);
  const empty = errorShareOf(usage({ by_day: [] }), NOW);
  assert.equal(empty.state, "no_questions");
  assert.equal(empty.share, null);
  assert.doesNotMatch(empty.text, /\d+(\.\d)?%/);
  assert.match(empty.text, /^not available/);
});

test("percentText never rounds a real error share down to a flat zero", () => {
  assert.equal(percentText(0), "0%");
  assert.equal(percentText(0.0004), "less than 0.1%");
  assert.equal(percentText(0.1234), "12.3%");
});

test("licences group by short licence name with counts, biggest first; price types are counted", () => {
  const v = buildTrustView({
    now: NOW,
    toolCount: 3,
    sources: [
      src("a", { licence: "Open Government Licence v3.0. Attribution required." }),
      src("b", { licence: "Open Government Licence v3.0. Other text." }),
      src("c", { licence: "CC BY 4.0", priceType: "official_statistic" }),
    ],
    usage: null,
  });
  assert.deepEqual(v.licences.map((l) => [l.name, l.count]), [["Open Government Licence (UK, Canada and provinces)", 2], ["Creative Commons Attribution (CC BY)", 1]]);
  assert.deepEqual(v.licences[0].ids, ["a", "b"]);
  assert.deepEqual(v.priceTypes.map((t) => [t.type, t.count]), [["transaction", 2], ["official_statistic", 1]]);
  assert.equal(v.tools.text, "3");
  assert.equal(v.sources.text, "3");
});

test("licence families: real wording groups sensibly, and every source gets one", () => {
  assert.equal(licenceFamily("Creative Commons Attribution 4.0 International (CC BY 4.0); Eurostat authorises reuse"), "Creative Commons Attribution (CC BY)");
  assert.equal(licenceFamily("CC BY 4.0. Statistics Finland: open data"), "Creative Commons Attribution (CC BY)");
  assert.equal(licenceFamily("Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)"), "Creative Commons Attribution-ShareAlike (CC BY-SA)");
  assert.equal(licenceFamily("CC BY-SA 4.0 (CNMC condiciones de uso)"), "Creative Commons Attribution-ShareAlike (CC BY-SA)");
  assert.equal(licenceFamily('Open Government Licence - Ontario: "The Information Provider"'), "Open Government Licence (UK, Canada and provinces)");
  assert.equal(licenceFamily('Public domain. EIA states: "U.S. government publications"'), "Public domain");
  assert.equal(licenceFamily("Luke: statistics are open data under the Creative Commons Attribution 4.0 International licence (CC BY 4.0)"), "Creative Commons Attribution (CC BY)");
  assert.equal(licenceFamily("UNVERIFIED: the page could not be read"), "Licence wording not yet confirmed (free tier only)");
  assert.equal(licenceFamily("Statistics Denmark: free re-use"), "The publisher's own terms of use");
  assert.equal(licenceFamily(""), "Licence not stated");
  assert.equal(licenceFamily(undefined), "Licence not stated");
  for (const s of trustSources()) assert.ok(licenceFamily(s.licence).length > 3, s.id);
});

test("every figure carries an as-of time", () => {
  const v = buildTrustView({ now: NOW, toolCount: 3, sources: [src("a")], usage: usage() });
  assert.equal(v.asOf, NOW.toISOString());
  for (const x of [v.tools.asOf, v.sources.asOf, v.freshness.asOf, v.fromCopy.asOf, v.errors.asOf]) assert.ok(x && x.length >= 10, String(x));
});

test("the live view builds from the real registry without a library or a usage meter, and says so", async () => {
  const v = await liveTrustView(NOW);
  assert.ok((v.tools.value ?? 0) > 0, "tools counted from the registry");
  assert.equal(v.sources.value, trustSources().length);
  assert.ok(v.sources.value! > 0);
  assert.equal(toolCount(), v.tools.value);
  // the test library folder is empty: no collected source has a meta, so there is no freshness number
  assert.equal(v.freshness.total, null);
  assert.equal(v.freshness.text, NOT_AVAILABLE);
  assert.notEqual(v.errors.state, "figure"); // the meter is off in tests
  assert.match(v.errors.text, /^not available/);
  assert.ok(v.licences.length > 0);
});

test("/trust is a public page", () => {
  assert.ok(PUBLIC_PATHS.includes("/trust"));
  assert.ok(PUBLIC_PATHS.includes("/proofs/spec"));
});
