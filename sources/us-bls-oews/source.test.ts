import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InputError } from "../../lib/http";
import { writeDaily, writeMeta } from "../../lib/library/store";
import { categoryById, findSource } from "../../lib/registry";
import { normaliseMeasure } from "../../categories/wages";
import type { Cell } from "../../categories/rent/xlsx";
import {
  HELD_METROS, INFO, OCC_LIST, TABLES_URL, harvestResult, itemKey, libraryRows, matchArea, matchOccupation, newestEdition, oewsHarvest,
  oewsHistoryKey, parseOewsRows, readZip, usWages, wageCell, words, zipUrl,
} from "./source";
import { METROS, STATES } from "./lists";

// Fixtures, copied from the real BLS files downloaded on 2026-12-07 (https://www.bls.gov/oes/special-requests/oesm25{nat,st,ma}.zip, HTTP 200):
// 1) oews-may2025-rows.json: the header row and selected rows of national_M2025_dl.xlsx, state_M2025_dl.xlsx (CA, TX, PR) and
//    MSA_M2025_dl.xlsx (New York 35620, San Francisco 41860), cell values exactly as the workbook holds them ("*" = not available).
// 2) oesm25nat-cut.zip: the real national workbook with its data sheet cut to the header and 8 occupations (rows kept byte for byte),
//    zipped under the same entry name as oesm25nat.zip.
const ROWS = JSON.parse(readFileSync(new URL("./fixtures/oews-may2025-rows.json", import.meta.url), "utf8")) as Record<"national" | "state" | "msa", Cell[][]>;
const NAT_ZIP = readFileSync(new URL("./fixtures/oesm25nat-cut.zip", import.meta.url));

const nat = parseOewsRows(ROWS.national);
const st = parseOewsRows(ROWS.state);
const msa = parseOewsRows(ROWS.msa);

test("us-bls-oews: public domain, BLS's own words, official statistic", () => {
  assert.equal(INFO.id, "us-bls-oews");
  assert.equal(INFO.price_type, "official_statistic");
  assert.match(INFO.licence, /everything that we publish, both in hard copy and electronically, is in the public domain/);
  assert.match(INFO.licence, /cite the Bureau of Labor Statistics as the source/);
  assert.equal(INFO.licence_url, "https://www.bls.gov/opub/copyright-information.htm");
  assert.match(INFO.attribution, /U\.S\. Bureau of Labor Statistics/);
  assert.equal(zipUrl("25", "ma"), "https://www.bls.gov/oes/special-requests/oesm25ma.zip");
});

test("wageCell: numbers pass, '*' (not available), '#' (top-coded) and blanks are null", () => {
  assert.equal(wageCell(65.38), 65.38);
  assert.equal(wageCell("135,980"), 135980);
  assert.equal(wageCell("*"), null);
  assert.equal(wageCell("#"), null);
  assert.equal(wageCell(""), null);
  assert.equal(wageCell(null), null);
});

test("parseOewsRows: the national row for software developers, as published", () => {
  const sd = nat.find((r) => r.occ === "15-1252")!;
  assert.equal(sd.area, "US");
  assert.equal(sd.title, "Software Developers");
  assert.equal(sd.group, "detailed");
  assert.equal(sd.employment, 1687890);
  assert.deepEqual(sd.annual, { p10: 82460, p25: 105210, median: 135980, p75: 171980, p90: 214670, mean: 148100, topCoded: [] });
  assert.deepEqual(sd.hourly, { p10: 39.64, p25: 50.58, median: 65.38, p75: 82.68, p90: 103.21, mean: 71.2, topCoded: [] });
});

test("parseOewsRows: annual-only and hourly-only occupations keep only the published measure", () => {
  const teach = nat.find((r) => r.occ === "25-2021")!;
  assert.equal(teach.hourly, null);
  assert.equal(teach.annual!.median, 63970);
  const music = nat.find((r) => r.occ === "27-2042")!;
  assert.equal(music.annual, null);
  assert.equal(music.hourly!.median, 47.8);
});

test("parseOewsRows: area keys for states, territories and metro areas", () => {
  assert.deepEqual([...new Set(st.map((r) => r.area))].sort(), ["CA", "PR", "TX"]);
  assert.deepEqual([...new Set(msa.map((r) => r.area))].sort(), ["M35620", "M41860"]);
  const caRn = st.find((r) => r.area === "CA" && r.occ === "29-1141")!;
  assert.equal(caRn.areaTitle, "California");
  assert.ok(caRn.annual!.median! > 0);
});

test("parseOewsRows refuses a file without the OEWS columns", () => {
  assert.throws(() => parseOewsRows([["AREA", "TITLE"], ["99", "x"]]), /columns missing/);
});

test("readZip: the real national workbook inside a BLS zip", () => {
  const z = readZip(NAT_ZIP);
  assert.equal(z.year, "2025");
  const codes = new Set(z.records.map((r) => r.occ));
  for (const c of ["00-0000", "15-1252", "29-1141", "47-2111", "25-2021", "27-2042", "11-1011"]) assert.ok(codes.has(c), c);
  const sd = z.records.find((r) => r.occ === "15-1252")!;
  assert.equal(sd.annual!.median, 135980);
  assert.equal(sd.hourly!.p90, 103.21);
  // the same occupation as in the JSON fixture, read through the xlsx reader
  assert.deepEqual(sd.annual, nat.find((r) => r.occ === "15-1252")!.annual);
});

test("libraryRows: median, p10, p90 per area, occupation and measure; NO_COUNT; metros outside the held list dropped", () => {
  const rows = libraryRows([...nat, ...st, ...msa]);
  const get = (area: string, occ: string, m: "annual" | "hourly") => rows.find((r) => r.area === area && r.item === itemKey(occ, m));
  const sd = get("US", "15-1252", "annual")!;
  assert.equal(sd.median, 135980);
  assert.equal(sd.low, 82460);
  assert.equal(sd.high, 214670);
  assert.equal(sd.min, 82460);
  assert.equal(sd.max, 214670);
  assert.ok(Number.isNaN(sd.n));
  assert.equal(get("US", "25-2021", "hourly"), undefined, "no hourly row for an annual-only occupation");
  assert.ok(get("M35620", "29-1141", "annual"));
  assert.ok(HELD_METROS.has("M41860"));
  const few = libraryRows(msa, { metros: new Set(["M35620"]) });
  assert.ok(few.every((r) => r.area === "M35620"));
  // 11-1010 (broad) and 11-1011 (detailed) are distinct codes; a code listed twice is stored once
  const twice = libraryRows([...nat, ...nat]);
  assert.equal(twice.length, libraryRows(nat).length);
  // a state code that starts with M is a state, not a metro
  const ma = libraryRows([{ ...st[0], area: "MA" }]);
  assert.equal(ma.length, st[0].annual && st[0].hourly ? 2 : 1);
});

test("harvestResult: dated by the May reference month, refuses a partial copy", () => {
  const r = harvestResult("2025", [nat, st, msa], { minNational: 5, minStates: 3, minMetros: 2 });
  assert.equal(r.date, "2025-05-01");
  assert.equal(r.currency, "USD");
  assert.throws(() => harvestResult("2025", [nat, st, msa]), /refusing to store a partial copy/);
});

test("newestEdition reads the newest zip year from the tables page", () => {
  const html = '<a href="/oes/special-requests/oesm24nat.zip">x</a> <a href="/oes/special-requests/oesm25nat.zip">y</a>';
  assert.equal(newestEdition(html), "25");
  assert.equal(newestEdition("<html></html>"), null);
});

test("oewsHarvest: asks the tables page, then the three zips of the newest edition", async () => {
  const asked: string[] = [];
  await assert.rejects(
    oewsHarvest({
      load: async (u) => {
        asked.push(u);
        if (u === TABLES_URL) return Buffer.from('<a href="/oes/special-requests/oesm25nat.zip">');
        return NAT_ZIP; // the cut national file for every part: too few states and metros, so the guard refuses it
      },
    }),
    /partial copy/,
  );
  assert.deepEqual(asked, [TABLES_URL, zipUrl("25", "nat"), zipUrl("25", "st"), zipUrl("25", "ma")]);
});

// ---------- matching ----------

test("words folds plurals and drops filler words", () => {
  assert.deepEqual(words("Registered Nurses"), ["registered", "nurse"]);
  assert.deepEqual(words("Secretaries and Administrative Assistants"), ["secretary", "administrative", "assistant"]);
});

test("matchOccupation: exact code, code without a dash, title words, everyday alias", () => {
  assert.equal(matchOccupation("15-1252").match!.title, "Software Developers");
  assert.equal(matchOccupation("15-1252").how, "code");
  assert.equal(matchOccupation("151252").match!.code, "15-1252");
  assert.equal(matchOccupation("software developer").match!.code, "15-1252");
  assert.equal(matchOccupation("Electricians").match!.code, "47-2111");
  assert.equal(matchOccupation("registered nurse").match!.code, "29-1141");
  assert.equal(matchOccupation("nurse").match!.code, "29-1141");
  assert.equal(matchOccupation("nurse").how, "alias");
  assert.equal(matchOccupation("software engineer").match!.code, "15-1252");
  const truck = matchOccupation("truck driver");
  assert.equal(truck.match!.code, "53-3032");
  const acc = matchOccupation("accountant");
  assert.equal(acc.match!.title, "Accountants and Auditors");
  assert.equal(acc.how, "words");
});

test("matchOccupation: words that fit several titles pick the detailed one with most jobs and list the others", () => {
  const m = matchOccupation("physician");
  assert.ok(m.match);
  assert.equal(m.match!.level, "detailed");
  assert.ok(m.others.length >= 3);
  assert.ok(m.others.every((o) => /Physician/.test(o.title)));
});

test("matchOccupation: no match gives close matches", () => {
  const m = matchOccupation("software tester person");
  assert.equal(m.match, null);
  assert.equal(m.how, "none");
  assert.ok(m.others.some((o) => o.code === "15-1253"), m.others.map((o) => o.title).join("; "));
  assert.equal(matchOccupation("99-9999").match, null);
  assert.equal(matchOccupation("zzzz").others.length, 0);
});

test("every everyday alias points at an occupation BLS lists", () => {
  for (const w of ["nurse", "rn", "lpn", "software engineer", "truck driver", "police officer", "attorney", "teacher", "data scientist", "mechanic", "waiter", "janitor", "programmer"]) {
    const m = matchOccupation(w);
    assert.ok(m.match, w);
    assert.ok(OCC_LIST.some((o) => o.code === m.match!.code), w);
  }
});

test("matchArea: national, state code and name, metro name and code", () => {
  assert.equal(matchArea(undefined).key, "US");
  assert.equal(matchArea("United States").key, "US");
  assert.equal(matchArea("CA").key, "CA");
  assert.equal(matchArea("ca").key, "CA");
  assert.equal(matchArea("Texas").key, "TX");
  assert.equal(matchArea("New York").key, "NY", "a state name wins over the metro");
  assert.equal(matchArea("New York City").key, "M35620");
  assert.equal(matchArea("Chicago").key, "M16980");
  assert.equal(matchArea("San Jose").kind, "metro");
  assert.equal(matchArea("41860").key, "M41860");
  assert.equal(matchArea("Washington, DC").key, "M47900");
  assert.equal(matchArea("DC").key, "DC");
  assert.equal(matchArea("Puerto Rico").key, "PR");
  assert.equal(matchArea("Massachusetts").key, "MA");
});

test("matchArea: an unknown place or a metro outside the 50 held gives no key and suggestions", () => {
  const a = matchArea("Atlantis");
  assert.equal(a.key, null);
  assert.equal(a.kind, "none");
  const ny = matchArea("Newyork");
  assert.equal(ny.key, null);
  assert.ok(ny.suggestions.length > 0);
  assert.equal(matchArea("10180").key, null, "Abilene, TX is a BLS metro but not one of the 50 held");
});

test("lists: 50 metros, every state, DC and the territories", () => {
  assert.equal(METROS.length, 50);
  assert.equal(METROS[0][0], "35620");
  assert.equal(Object.keys(STATES).length, 54);
  for (const c of ["CA", "TX", "NY", "DC", "PR", "GU", "VI"]) assert.ok(STATES[c], c);
  assert.ok(OCC_LIST.length > 1000);
});

test("normaliseMeasure: words for per year and per hour; unknown words refused", () => {
  assert.equal(normaliseMeasure(undefined), undefined);
  assert.equal(normaliseMeasure("annual"), "annual");
  assert.equal(normaliseMeasure("yearly"), "annual");
  assert.equal(normaliseMeasure("per hour"), "hourly");
  assert.equal(normaliseMeasure("Hourly"), "hourly");
  assert.throws(() => normaliseMeasure("weekly"), InputError);
});

// ---------- answers from a library built from the fixtures ----------

test("answers from the price library: national, state, metro, measures and misses", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "oews-lib-"));
  const before = process.env.PROOFPRICE_LIBRARY_DIR;
  process.env.PROOFPRICE_LIBRARY_DIR = dir;
  try {
    const day = harvestResult("2025", [nat, st, msa], { minNational: 5, minStates: 3, minMetros: 2 });
    writeDaily(INFO.id, day);
    writeMeta(INFO.id, {
      source: INFO.id, currency: "USD", unit: day.unit, first_date: day.date, last_date: day.date, days: 1,
      last_harvest_at: "2026-12-07T00:00:00Z", last_rows: day.rows.length, last_ok_at: "2026-12-07T00:00:00Z", last_error: null,
    });

    const us = await usWages({ occupation: "software developer" });
    assert.equal(us.status, "ok");
    assert.equal(us.price!.value, 135980);
    assert.equal(us.price!.median, 135980);
    assert.equal(us.price!.typical_low, 82460);
    assert.equal(us.price!.typical_high, 214670);
    assert.equal(us.price!.unit, "per year");
    assert.equal(us.price!.currency, "USD");
    assert.equal(us.sample_size, null);
    assert.equal(us.price_type, "official_statistic");
    assert.equal(us.statistic!.reference_period, "2025-05");
    assert.deepEqual(us.period, { from: "2025-05-01", to: "2025-05-31" });
    assert.match(us.summary, /May 2025, Software Developers in the United States were paid a median of US\$135,980 a year/);
    assert.equal((us.extra as any).occupation_code, "15-1252");

    const hourly = await usWages({ occupation: "15-1252", measure: "hourly" });
    assert.equal(hourly.price!.value, 65.38);
    assert.equal(hourly.price!.unit, "per hour");

    const ca = await usWages({ occupation: "registered nurse", area: "California" });
    assert.equal(ca.status, "ok");
    const caRow = st.find((r) => r.area === "CA" && r.occ === "29-1141")!.annual!;
    assert.equal(ca.price!.value, caRow.median);
    assert.equal(ca.price!.typical_high, caRow.p90);
    assert.equal((ca.extra as any).us_median, 97550);
    assert.match(ca.summary, /The U\.S\. median for this occupation was US\$97,550/);

    const sf = await usWages({ occupation: "electrician", area: "San Francisco", measure: "hourly" });
    assert.equal(sf.status, "ok");
    assert.equal(sf.price!.value, 44.63);
    assert.equal((sf.extra as any).area_kind, "metro");

    const teachHourly = await usWages({ occupation: "Elementary School Teachers, Except Special Education", measure: "hourly" });
    assert.equal(teachHourly.status, "no_matches");
    assert.match(teachHourly.summary, /only annual wages/);
    assert.match(teachHourly.summary, /measure "annual"/);

    const none = await usWages({ occupation: "astronaut" });
    assert.equal(none.status, "no_matches");
    assert.match(none.summary, /No BLS occupation matches "astronaut"/);

    const close = await usWages({ occupation: "software tester person" });
    assert.equal(close.status, "no_matches");
    assert.match(close.summary, /Closest titles: .*15-1253/);

    const where = await usWages({ occupation: "electrician", area: "Atlantis" });
    assert.equal(where.status, "no_matches");
    assert.match(where.summary, /not an area ProofPrice holds/);

    const missing = await usWages({ occupation: "data scientist", area: "Texas" }); // TX data scientists are not in the fixture
    assert.equal(missing.status, "no_matches");
    assert.match(missing.summary, /publishes no annual wage for Data Scientists \(15-2051\) in Texas/);

    assert.throws(() => normaliseMeasure("monthly"), /measure must be/);
  } finally {
    if (before === undefined) delete process.env.PROOFPRICE_LIBRARY_DIR;
    else process.env.PROOFPRICE_LIBRARY_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("historyKey maps a request to the library row", () => {
  assert.deepEqual(oewsHistoryKey({ occupation: "registered nurse", area: "CA" }), {
    area: "CA", item: "29-1141|annual", label: "annual median wage of Registered Nurses in California",
  });
  assert.equal(oewsHistoryKey({ occupation: "electrician", area: "Chicago", measure: "hourly" })!.item, "47-2111|hourly");
  assert.equal(oewsHistoryKey({ occupation: "electrician", area: "Chicago", measure: "hourly" })!.area, "M16980");
  assert.equal(oewsHistoryKey({ occupation: "astronaut" }), null);
  assert.equal(oewsHistoryKey({ occupation: "nurse", measure: "weekly" }), null);
});

test("registry: the wages tool is built from the category and this source", () => {
  const cat = categoryById("wages")!;
  assert.equal(cat.tool, "pricepaid_wages");
  assert.equal(cat.restPath, "wages");
  const src = findSource("wages", "US")!;
  assert.equal(src.info.id, "us-bls-oews");
  const prepared = cat.prepare!({ country: "US", occupation: "  nurse ", measure: "Hourly" });
  assert.deepEqual(prepared, { country: "US", occupation: "nurse", measure: "hourly" });
  assert.throws(() => cat.prepare!({ country: "US", occupation: " " }), /occupation is required/);
  assert.throws(() => cat.prepare!({ country: "US", occupation: "nurse", measure: "weekly" }), /measure must be/);
});
