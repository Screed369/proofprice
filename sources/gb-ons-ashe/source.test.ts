import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeDaily, writeMeta } from "../../lib/library/store";
import { findSource } from "../../lib/registry";
import type { Cell } from "../../categories/rent/xlsx";
import {
  INFO, OCC_LIST, REGIONS, T14_PAGE, T15_PAGE, asheCell, asheHarvest, asheHistoryKey, gbWages, harvestResult, itemKey, libraryRows, matchArea,
  matchOccupation, newestZip, parseAsheSheet, pickEntries,
} from "./source";

// Fixture: rows of the real ONS ASHE 2026 provisional workbooks downloaded on 2026-12-07 (HTTP 200), sheet "Full-Time", cell values as the
// workbooks hold them ("'5241" codes with the apostrophe, "x" = suppressed): the six title/header rows and selected occupations of
// Table 14.7a (annual, UK), 14.5a (hourly, UK), and Table 15 (4) 15.7a / 15.5a (region of work: North East, North West, London, Scotland).
type Part = { file: string; sheet: string; rows: Cell[][] };
const FIX = JSON.parse(readFileSync(new URL("./fixtures/ashe-2026prov-rows.json", import.meta.url), "utf8")) as Record<"t14_annual" | "t14_hourly" | "t15_annual" | "t15_hourly", Part>;

const t14a = parseAsheSheet(FIX.t14_annual.rows, { regional: false });
const t14h = parseAsheSheet(FIX.t14_hourly.rows, { regional: false });
const t15a = parseAsheSheet(FIX.t15_annual.rows, { regional: true });
const t15h = parseAsheSheet(FIX.t15_hourly.rows, { regional: true });
const PARTS = [
  { measure: "annual" as const, records: t14a },
  { measure: "hourly" as const, records: t14h },
  { measure: "annual" as const, records: t15a },
  { measure: "hourly" as const, records: t15h },
];

test("gb-ons-ashe: OGL v3.0 quoted, official statistic, ONS attribution", () => {
  assert.equal(INFO.id, "gb-ons-ashe");
  assert.equal(INFO.price_type, "official_statistic");
  assert.match(INFO.licence, /Open Government Licence v3\.0/);
  assert.match(INFO.licence, /exploit the Information commercially and non-commercially/);
  assert.match(INFO.attribution, /^Contains public sector information licensed under the Open Government Licence v3\.0\./);
  assert.equal(INFO.licence_url, "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/");
});

test("asheCell: numbers pass; x, : and blanks are null", () => {
  assert.equal(asheCell(40717.1), 40717.1);
  assert.equal(asheCell("x"), null);
  assert.equal(asheCell(":"), null);
  assert.equal(asheCell(null), null);
});

test("parseAsheSheet: UK electricians, annual and hourly, as published", () => {
  const e = t14a.find((r) => r.code === "5241")!;
  assert.equal(e.area, "UK");
  assert.equal(e.title, "Electricians and electrical fitters");
  assert.equal(e.median, 40717.1);
  assert.equal(e.mean, 42186.3);
  assert.equal(e.p10, 24846.3);
  assert.equal(e.p90, 60163.6);
  assert.equal(e.jobsThousand, 95);
  const h = t14h.find((r) => r.code === "5241")!;
  assert.equal(h.median, 19.54);
  assert.equal(h.p90, 27.6);
  // 1-digit and 3-digit groups are kept too; the "All employees" row has no code and is skipped
  assert.ok(t14a.some((r) => r.code === "1"));
  assert.ok(t14a.some((r) => r.code === "223"));
  assert.ok(!t14a.some((r) => r.title === "All employees"));
  // a suppressed 90th percentile stays null
  assert.equal(t14a.find((r) => r.code === "2211")!.p90, null);
});

test("parseAsheSheet: Table 15 rows carry the region of work; percentiles are suppressed there", () => {
  const ldn = t15a.find((r) => r.code === "2134" && r.area === "TLI")!;
  assert.equal(ldn.title, "Programmers and software development professionals");
  assert.equal(ldn.median, 78628.9);
  assert.equal(ldn.p10, null);
  assert.deepEqual([...new Set(t15a.map((r) => r.area))].sort(), ["TLC", "TLD", "TLI", "TLM"]);
  assert.equal(t15a.find((r) => r.code === "1111")!.median, null, "x median is null");
});

test("parseAsheSheet refuses a sheet without the header row", () => {
  assert.throws(() => parseAsheSheet([["Something else"], ["a", "b"]], { regional: false }), /no Description \/ Code header/);
});

test("libraryRows: one row per area, occupation and measure with a median; NO_COUNT; 0 for an unpublished percentile", () => {
  const rows = libraryRows(PARTS);
  const e = rows.find((r) => r.area === "UK" && r.item === itemKey("5241", "annual"))!;
  assert.deepEqual({ ...e, n: 0 }, { area: "UK", item: "5241|annual", n: 0, median: 40717.1, low: 24846.3, high: 60163.6, min: 24846.3, max: 60163.6 });
  assert.ok(Number.isNaN(e.n));
  const ldn = rows.find((r) => r.area === "TLI" && r.item === "2134|annual")!;
  assert.equal(ldn.low, 0);
  assert.equal(ldn.high, 0);
  assert.ok(!rows.some((r) => r.item.startsWith("1111|")), "a suppressed median is not stored");
});

test("harvestResult: dated April of the survey year; refuses a partial copy", () => {
  const r = harvestResult("2026", "2026 provisional", PARTS, { minNational: 5, minRegions: 4 });
  assert.equal(r.date, "2026-04-01");
  assert.equal(r.currency, "GBP");
  assert.match(r.note!, /ASHE 2026 provisional/);
  assert.throws(() => harvestResult("2026", "2026 provisional", PARTS), /partial copy/);
});

test("newestZip: the newest year from a dataset page, revised before provisional of the same year", () => {
  const html =
    '<a href="/file?uri=/x/datasets/occupation4digitsoc2010ashetable14/2026provisional/ashetable142026provisional.zip">a</a>' +
    '<a href="/file?uri=/x/datasets/occupation4digitsoc2010ashetable14/2025revised/ashetable142025revised.zip">b</a>' +
    '<a href="/file?uri=/x/datasets/occupation4digitsoc2010ashetable14/2025provisional/ashetable142025provisional.zip">c</a>';
  assert.deepEqual(newestZip(html, "14"), {
    url: "https://www.ons.gov.uk/file?uri=/x/datasets/occupation4digitsoc2010ashetable14/2026provisional/ashetable142026provisional.zip",
    year: "2026",
    kind: "provisional",
  });
  const later = html + '<a href="/file?uri=/x/datasets/occupation4digitsoc2010ashetable14/2026revised/ashetable142026revised.zip">d</a>';
  assert.equal(newestZip(later, "14")!.kind, "revised");
  assert.equal(newestZip(html, "15"), null);
});

test("pickEntries: the real entry names of the 2026 provisional zips", () => {
  const t14 = [
    "PROV - Occupation  SOC20 (4) Table 14.5a   Hourly Pay - Gross 2026.xlsx",
    "PROV - Occupation  SOC20 (4) Table 14.5b   Hourly Pay - Gross 2026 CV.xlsx",
    "PROV - Occupation  SOC20 (4) Table 14.7a   Annual pay - Gross 2026.xlsx",
    "PROV - Occupation  SOC20 (4) Table 14.7b   Annual pay - Gross 2026 CV.xlsx",
  ];
  assert.deepEqual(pickEntries(t14, "14"), { annual: t14[2], hourly: t14[0] });
  const t15 = [
    "Table 15 (3)/Work Region Occupation SOC20 (3) Table 15.5a   Hourly Pay - Gross 2026.xlsx",
    "Table 15 (3)/Work Region Occupation SOC20 (3) Table 15.7a   Annual pay - Gross 2026.xlsx",
    "Table 15 (4)/Work Region Occupation SOC20 (4) Table 15.5a   Hourly Pay - Gross 2026.xlsx",
    "Table 15 (4)/Work Region Occupation SOC20 (4) Table 15.7a   Annual pay - Gross 2026.xlsx",
    "Table 15 (4)/Work Region Occupation SOC20 (4) Table 15.7b   Annual pay - Gross 2026 CV.xlsx",
  ];
  assert.deepEqual(pickEntries(t15, "15"), { annual: t15[3], hourly: t15[2] });
  assert.deepEqual(pickEntries([], "14"), { annual: null, hourly: null });
});

test("asheHarvest asks both dataset pages and refuses two different editions", async () => {
  const asked: string[] = [];
  await assert.rejects(
    asheHarvest({
      load: async (u) => {
        asked.push(u);
        if (u === T14_PAGE) return Buffer.from('<a href="/file?uri=/d/occupation4digitsoc2010ashetable14/2026provisional/ashetable142026provisional.zip">');
        return Buffer.from('<a href="/file?uri=/d/regionbyoccupation4digitsoc2010ashetable15/2025revised/ashetable152025revised.zip">');
      },
    }),
    /different editions/,
  );
  assert.deepEqual(asked, [T14_PAGE, T15_PAGE]);
});

// ---------- matching ----------

test("matchOccupation: code, exact title, title words, everyday aliases", () => {
  assert.equal(matchOccupation("5241").match!.title, "Electricians and electrical fitters");
  assert.equal(matchOccupation("5241").how, "code");
  assert.equal(matchOccupation("223").match!.level, "3-digit");
  assert.equal(matchOccupation("electrician").match!.code, "5241", "not 5231 (vehicle technicians, mechanics and electricians)");
  assert.equal(matchOccupation("Chefs").match!.code, "5434");
  assert.equal(matchOccupation("Chefs").how, "title");
  assert.equal(matchOccupation("care worker").match!.code, "6135");
  assert.equal(matchOccupation("software developer").match!.code, "2134");
  assert.equal(matchOccupation("nurse").match!.code, "223");
  assert.equal(matchOccupation("lorry driver").match!.code, "8211");
  assert.equal(matchOccupation("solicitor").match!.code, "2412");
  assert.equal(matchOccupation("accountant").match!.code, "2421");
});

test("matchOccupation: no match lists close titles", () => {
  const m = matchOccupation("electric car fitter person");
  assert.equal(m.match, null);
  assert.ok(m.others.length > 0);
  assert.equal(matchOccupation("9999").match, null);
  for (const w of ["nurse", "doctor", "gp", "teacher", "police officer", "carer", "mechanic", "lawyer", "programmer"]) {
    const hit = matchOccupation(w).match;
    assert.ok(hit && OCC_LIST.some((o) => o.code === hit.code), w);
  }
});

test("matchArea: UK, regions by ONS name or plain name, cities map to their region", () => {
  assert.equal(matchArea(undefined).key, "UK");
  assert.equal(matchArea("United Kingdom").key, "UK");
  assert.equal(matchArea("London").key, "TLI");
  assert.equal(matchArea("north west").key, "TLD");
  assert.equal(matchArea("Yorkshire and The Humber").key, "TLE");
  assert.equal(matchArea("East of England").key, "TLH");
  assert.equal(matchArea("Scotland").key, "TLM");
  const m = matchArea("Manchester");
  assert.equal(m.key, "TLD");
  assert.equal(m.via, "Manchester");
  assert.equal(matchArea("Glasgow").key, "TLM");
  assert.equal(matchArea("England").key, null);
  assert.equal(matchArea("Belfast").key, null, "Northern Ireland is not in the regional table");
  assert.equal(Object.keys(REGIONS).length, 11);
});

// ---------- answers from a library built from the fixture ----------

test("answers from the price library", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ashe-lib-"));
  const before = process.env.PROOFPRICE_LIBRARY_DIR;
  process.env.PROOFPRICE_LIBRARY_DIR = dir;
  try {
    const day = harvestResult("2026", "2026 provisional", PARTS, { minNational: 5, minRegions: 4 });
    writeDaily(INFO.id, day);
    writeMeta(INFO.id, {
      source: INFO.id, currency: "GBP", unit: day.unit, first_date: day.date, last_date: day.date, days: 1, note: day.note,
      last_harvest_at: "2026-12-07T00:00:00Z", last_rows: day.rows.length, last_ok_at: "2026-12-07T00:00:00Z", last_error: null,
    });

    const uk = await gbWages({ occupation: "electrician" });
    assert.equal(uk.status, "ok");
    assert.equal(uk.price!.value, 40717.1);
    assert.equal(uk.price!.median, 40717.1);
    assert.equal(uk.price!.typical_low, 24846.3);
    assert.equal(uk.price!.typical_high, 60163.6);
    assert.equal(uk.price!.currency, "GBP");
    assert.equal(uk.price!.unit, "per year");
    assert.equal(uk.sample_size, null);
    assert.equal(uk.statistic!.reference_period, "2026-04");
    assert.match(uk.summary, /April 2026 \(ASHE 2026 provisional\), full-time Electricians and electrical fitters in the United Kingdom were paid a median of £40,717 a year/);
    assert.match(uk.statistic!.note!, /tax year ending 5 April 2026/);

    const ldn = await gbWages({ occupation: "software developer", area: "London" });
    assert.equal(ldn.status, "ok");
    assert.equal(ldn.price!.value, 78628.9);
    assert.equal(ldn.price!.typical_low, null);
    assert.equal((ldn.extra as any).uk_median, 59862.5);
    assert.match(ldn.statistic!.note!, /no percentiles for occupations by region/);

    const hourly = await gbWages({ occupation: "care worker", measure: "hourly" });
    assert.equal(hourly.price!.value, 13.97);
    assert.equal(hourly.price!.unit, "per hour");

    const city = await gbWages({ occupation: "electrician", area: "Manchester" });
    assert.equal(city.price!.value, 43744.5);
    assert.match(city.statistic!.note!, /Manchester is in the North West/);

    const group = await gbWages({ occupation: "nurse", area: "London" });
    assert.equal(group.status, "no_matches");
    assert.match(group.summary, /only for 4-digit occupations/);

    const suppressed = await gbWages({ occupation: "1111", area: "North East" });
    assert.equal(suppressed.status, "no_matches");
    assert.match(suppressed.summary, /suppressed as unreliable/);

    const none = await gbWages({ occupation: "astronaut" });
    assert.equal(none.status, "no_matches");
    assert.match(none.summary, /No ONS occupation matches "astronaut"/);

    const where = await gbWages({ occupation: "electrician", area: "England" });
    assert.equal(where.status, "no_matches");
    assert.match(where.summary, /not an area ONS publishes pay for/);
  } finally {
    if (before === undefined) delete process.env.PROOFPRICE_LIBRARY_DIR;
    else process.env.PROOFPRICE_LIBRARY_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("historyKey and registry", () => {
  assert.deepEqual(asheHistoryKey({ occupation: "electrician", area: "Scotland", measure: "hourly" }), {
    area: "TLM", item: "5241|hourly", label: "hourly median pay of full-time Electricians and electrical fitters in Scotland",
  });
  assert.equal(asheHistoryKey({ occupation: "astronaut" }), null);
  assert.equal(findSource("wages", "GB")!.info.id, "gb-ons-ashe");
  assert.equal(findSource("wages", "US")!.info.id, "us-bls-oews");
});
