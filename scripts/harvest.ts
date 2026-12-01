// The daily collector. Runs on GitHub Actions (.github/workflows/harvest.yml), never in the app.
// For every source with a harvest() function: fetch the official bulk data once, turn it into aggregate rows,
// and add them to the price library (library/<source>/). One failing source never stops the others.
// Before a day is written, the data checker (lib/library/check.ts) compares each key with its previous value: a median above 3x or
// below a third, or a change of currency or unit, is not published (the previous value stays) and is recorded in meta.json last_error.
// Usage: npm run harvest                          (all sources)
//        npm run harvest -- es-fuel               (one source)
//        npm run harvest -- --accept-changes es-fuel   (accept a real jump or unit change once: skips the data checker)

import { SOURCE_PLUGINS } from "../lib/registry";
import { dataCheck, previousByKey } from "../lib/library/check";
import { libraryDates, readMeta, writeDaily, writeMeta, SourceMeta } from "../lib/library/store";
import { passesGate } from "../lib/stats";
import { harvestOrder, isKnownOutage } from "../lib/library/harvest-order";
import { harvestConcurrency, laneOf, runLanes } from "../lib/library/harvest-pool";
import { shouldRetry } from "../lib/library/harvest-retry";

const TIMEOUT_MS = 10 * 60 * 1000;
// A source that already failed on its previous harvest (a known outage) runs after the healthy ones, and the
// whole run stops starting sources at DEADLINE_MS, so a few hanging outages can never push the workflow past its 60-minute limit
// (the scheduled run of 29 Oct 09:54 UTC was cancelled at the old 45-minute limit with pl-bzp-contracts, gb-ukhpi and others timing out in a row).
// Worst case: ~5 min setup (npm ci + npm test) + 36 min of sources + one last source of up to TIMEOUT_MS (10 min) = 51 min < 60.
// Since 23 Nov 2026 sources run a few at a time (lib/library/harvest-pool.ts: HARVEST_CONCURRENCY, default 4, never two of one
// country together), because one at a time the budget covered only 70 to 128 of about 208 sources and the rest were SKIPped.
const DEADLINE_MS = 36 * 60 * 1000;


function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

async function main() {
  // Ids may be space- or comma-separated ("tw-home-sales,tw-rents"): the workflow input is passed through unquoted, and a
  // comma list used to become ONE unknown id, so the run said "Nothing to harvest" (Depth Builder, 4 Nov 2026).
  const only = process.argv.slice(2).filter((a) => !a.startsWith("-")).flatMap((a) => a.split(",")).map((a) => a.trim()).filter(Boolean);
  const acceptChanges = process.argv.includes("--accept-changes");
  const targets = SOURCE_PLUGINS.filter((s) => s.harvest && (only.length === 0 || only.includes(s.info.id)));
  if (only.length) {
    const known = new Set(SOURCE_PLUGINS.filter((s) => s.harvest).map((s) => s.info.id));
    const unknown = only.filter((id) => !known.has(id));
    if (unknown.length) console.log(`Not a harvestable source id: ${unknown.join(", ")}`);
  }
  if (!targets.length) {
    console.log("Nothing to harvest.");
    return;
  }
  let ok = 0;
  const report: string[] = [];
  const runStart = Date.now();
  const durations: [string, number][] = [];
  // healthy sources first, known outages last; inside each group the longest-waiting source first, so a source skipped by the
  // time budget leads the queue next run instead of being skipped every day (lib/library/harvest-order.ts)
  const ordered = harvestOrder(targets, (id) => readMeta(id));
  // New transient failures (timeout, reset, 502/503) of this run: tried once more at the end, see lib/library/harvest-retry.ts
  const retryLater = new Map<string, { source: (typeof ordered)[number]; line: string }>();
  let retrying = false;
  const harvestOne = async (s: (typeof ordered)[number]): Promise<string> => {
    const id = s.info.id;
    const started = new Date().toISOString();
    const prev: SourceMeta = readMeta(id) ?? {
      source: id, currency: null, unit: null, first_date: null, last_date: null, days: 0,
      last_harvest_at: null, last_rows: 0, last_ok_at: null, last_error: null,
    };
    try {
      const t0 = Date.now();
      const result = await withTimeout(s.harvest!(), TIMEOUT_MS, id);
      durations.push([id, Date.now() - t0]);
      if (!result.rows.length) throw new Error("harvest returned no rows");
      // the data checker: a first harvest has no previous values, so it passes untouched
      const check = acceptChanges ? null : dataCheck({ result, prevMeta: prev, previous: previousByKey(id, result.date) });
      if (check?.unitChange) throw new Error(check.unitChange);
      if (check && !check.rows.some((r) => passesGate(r.n))) throw new Error(check.message ?? "every row had fewer than 5 records");
      const { rows } = writeDaily(id, check ? { ...result, rows: check.rows } : result);
      if (!rows) throw new Error("every row had fewer than 5 records");
      const dates = libraryDates(id);
      writeMeta(id, {
        source: id,
        currency: result.currency,
        unit: result.unit,
        first_date: dates[0] ?? null,
        last_date: dates[dates.length - 1] ?? null,
        days: dates.length,
        last_harvest_at: started,
        last_rows: rows,
        last_ok_at: started,
        last_error: check?.message ?? null,
        note: [result.note, check?.accepted.length ? `Data check accepted a level shift: ${check.accepted.slice(0, 3).join("; ")}${check.accepted.length > 3 ? `; and ${check.accepted.length - 3} more` : ""}.` : null].filter(Boolean).join(" ") || null,
        ...(check && Object.keys(check.heldStreak).length ? { held_streak: check.heldStreak } : {}),
      });
      ok++;
      const okLine = `${check?.held.length ? "HELD" : "OK  "} ${id}: ${rows} rows for ${result.date} (${dates.length} days held)${check?.message ? ` | ${check.message}` : ""}`;
      if (!retrying) report.push(okLine);
      return okLine;
    } catch (e: any) {
      // SourceError keeps the network cause (ENOTFOUND, certificate errors, UND_ERR_CONNECT_TIMEOUT) in `detail`; put short ones in the
      // recorded error so "Could not reach the official source" always says why (pt-ine-rents / pt-home-prices hid theirs, 27-28 Oct).
      const detail = typeof e?.detail === "string" && /^[\w .:()'/-]{1,80}$/.test(e.detail) && !String(e.message).includes(e.detail) ? ` (${e.detail})` : "";
      const msg = `${String(e?.message ?? e)}${detail}`.slice(0, 300);
      writeMeta(id, { ...prev, last_harvest_at: started, last_error: msg });
      // A source that was already failing on the previous harvest is a known outage (recorded in meta.json and /api/v1/library, and
      // in Notion by the Monitor): it is reported as DOWN and does not count towards the workflow's "more than 3 new failures" alarm.
      const line = `${prev.last_error && prev.last_harvest_at && !prev.last_error.startsWith("Data check held back") ? "DOWN" : "FAIL"} ${id}: ${msg}`;
      if (!retrying) {
        report.push(line);
        if (shouldRetry(prev.last_error, msg)) retryLater.set(id, { source: s, line });
      }
      return line;
    }
  };
  const concurrency = harvestConcurrency(process.env.HARVEST_CONCURRENCY);
  await runLanes(ordered, {
    concurrency,
    laneOf: (s) => laneOf(s.info.id),
    run: async (s) => {
      await harvestOne(s);
    },
    expired: () => Date.now() - runStart > DEADLINE_MS,
    onSkip: (s) => report.push(`SKIP ${s.info.id}: not started, the run's ${DEADLINE_MS / 60000}-minute budget was used up (it is collected on the next run)`),
  });
  // One early second try for sources that just hit a passing network error, while there is still time in the budget.
  // A pass replaces its FAIL line with RETRY-OK; a source that fails again keeps the FAIL line.
  if (retryLater.size && Date.now() - runStart < DEADLINE_MS) {
    retrying = true;
    const again = [...retryLater.values()];
    const okBefore = ok;
    await runLanes(again.map((r) => r.source), {
      concurrency,
      laneOf: (s) => laneOf(s.info.id),
      run: async (s) => {
        const line = await harvestOne(s);
        if (/^(OK|HELD)/.test(line)) {
          const entry = retryLater.get(s.info.id)!;
          report[report.indexOf(entry.line)] = `RETRY-${line.trim()}`;
        }
      },
      expired: () => Date.now() - runStart > DEADLINE_MS,
      onSkip: () => {},
    });
    report.push(`RETRY ${again.length} source(s) tried a second time, ${ok - okBefore} recovered`);
  }
  // the five slowest sources, so the next person sees what eats the time budget
  const slow = durations.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, ms]) => `${id} ${Math.round(ms / 1000)}s`);
  if (slow.length) report.push(`TIME slowest sources: ${slow.join(", ")}; total ${Math.round((Date.now() - runStart) / 60000)} min, ${concurrency} at a time`);
  console.log(report.join("\n"));
  if (ok === 0 && targets.length) {
    console.error("Every source failed.");
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
