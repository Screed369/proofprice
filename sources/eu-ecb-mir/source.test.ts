import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { InputError, SourceError } from "../../lib/http";
import { categoryById, findSource, runCategory } from "../../lib/registry";
import { normaliseFixation, normaliseLoanType } from "../../categories/loan-rates";
import {
  AREAS, HARVEST_URL, INFO, LOANS, ecbHarvest, ecbHistoryKey, ecbLoanRates, harvestFromObs, parseCsv, parseMir, readSeries, resolve, shiftMonth,
} from "./source";

// Fixtures: real ECB Data Portal csvdata answers captured 2026-12-07 (curl from the workspace, HTTP 200; CRLF kept as served).
// 1) Italy, lending for house purchase, new business, MATURITY A (all fixations) and AM (cost of borrowing), last 13 months, with attributes.
// 2) The collector's bulk request (detail=dataonly), cut to IT, IE, DE and U2 and the months 2025-10, 2026-09, 2026-10.
const IT = readFileSync(new URL("./fixtures/it-house-purchase-2026-12-07.csv", import.meta.url), "utf8");
const BULK = readFileSync(new URL("./fixtures/bulk-it-ie-de-u2-2026-12-07.csv", import.meta.url), "utf8");

test("eu-ecb-mir: licence, attribution and type are the ECB's", () => {
  assert.equal(INFO.id, "eu-ecb-mir");
  assert.equal(INFO.price_type, "official_statistic");
  assert.equal(INFO.attribution, "Source: ECB statistics");
  assert.match(INFO.licence, /irrespective of any subsequent commercial or non-commercial use/);
  assert.match(INFO.licence, /not modified/);
  for (const c of ["IT", "FR", "ES", "IE", "DE", "NL", "BE", "PT", "AT", "FI", "GR", "EZ"]) assert.ok(AREAS[c], c);
  assert.equal(AREAS.EZ[0], "U2");
  assert.ok(!AREAS.GB && !AREAS.US && !AREAS.PL);
});

test("parseCsv keeps quoted commas and handles CRLF", () => {
  assert.deepEqual(parseCsv('a,b\r\n1,"x, y"\r\n2,"say ""hi"""\r\n'), [["a", "b"], ["1", "x, y"], ["2", 'say "hi"']]);
});

test("parseMir + readSeries: Italy, mortgages, all fixations, from the real answer", () => {
  const obs = parseMir(IT);
  assert.equal(obs.length, 26);
  const r = readSeries(obs, { area: "IT", def: LOANS.house_purchase, maturity: "A" })!;
  assert.deepEqual(r.latest, { period: "2026-10", rate_percent: 3.7, status: "A" });
  assert.equal(r.previous!.rate_percent, 3.6);
  assert.equal(r.previous!.period, "2026-09");
  assert.equal(r.yearAgo!.rate_percent, 3.31);
  assert.equal(r.yearAgo!.period, "2025-10");
  assert.equal(r.history.length, 13);
  assert.equal(r.costOfBorrowing!.rate_percent, 3.72);
  assert.equal(r.title, "Bank interest rates on loans to households for house purchase (new business)");
  // the published figure is kept exactly as written
  assert.ok(obs.some((o) => o.raw === "3.7" && o.value === 3.7));
  assert.equal(readSeries(obs, { area: "FR", def: LOANS.house_purchase, maturity: "A" }), null);
});

test("parseMir refuses an answer that is not MIR csvdata", () => {
  assert.throws(() => parseMir("<html>ECB Data Portal: we are experiencing some problems</html>"), SourceError);
});

test("loan_type and fixation aliases; unknown words are a clear InputError", () => {
  assert.equal(normaliseLoanType(undefined), "house_purchase");
  assert.equal(normaliseLoanType("mortgage"), "house_purchase");
  assert.equal(normaliseLoanType("Home loans"), "house_purchase");
  assert.equal(normaliseLoanType("personal-loan"), "consumer");
  assert.equal(normaliseLoanType("SME"), "business_small");
  assert.equal(normaliseLoanType("business_large"), "business_large");
  assert.throws(() => normaliseLoanType("spaceship"), (e: unknown) => e instanceof InputError && /loan_type must be one of/.test((e as Error).message));
  assert.equal(normaliseFixation(undefined), "any");
  assert.equal(normaliseFixation("variable"), "variable_or_up_to_1y");
  assert.equal(normaliseFixation("over 10 years"), "over_10y");
  assert.equal(normaliseFixation("5_to_10y"), "5_to_10y");
  assert.throws(() => normaliseFixation("forever"), InputError);
  // a fixation the ECB does not split this loan type by
  assert.throws(() => resolve({ country: "DE", loan_type: "consumer", fixation: "over_10y" }), /not published for loan_type consumer: use one of any, variable_or_up_to_1y, 1_to_5y, over_5y/);
  assert.throws(() => resolve({ country: "GB", loan_type: "mortgage" }), InputError);
  assert.throws(() => resolve({ country: "IT", months: 0 }), /months must be/);
});

test("resolve builds the verified series keys", () => {
  assert.match(resolve({ country: "IT", loan_type: "mortgage" }).url, /\/MIR\/M\.IT\.B\.A2C\.A\+AM\.R\.A\.2250\.EUR\.N\?format=csvdata&lastNObservations=13$/);
  assert.match(resolve({ country: "EZ", loan_type: "consumer", fixation: "over_5y" }).url, /\/MIR\/M\.U2\.B\.A2B\.J\.R\.A\.2250\.EUR\.N\?/);
  assert.match(resolve({ country: "DE", loan_type: "business_small", fixation: "1_to_5y", months: 36 }).url, /\/MIR\/M\.DE\.B\.A2A\.I\.R\.0\.2240\.EUR\.N\?format=csvdata&lastNObservations=36$/);
  assert.match(resolve({ country: "FR", loan_type: "business_large", fixation: "over_10y" }).url, /\/MIR\/M\.FR\.B\.A2A\.P\.R\.1\.2240\.EUR\.N\?/);
});

test("ecbLoanRates: Italy mortgage answer is the published figure, with the month before and a year earlier", async () => {
  const urls: string[] = [];
  const a = await ecbLoanRates({ country: "IT", loan_type: "mortgage" }, { load: async (u) => (urls.push(u), IT) });
  assert.equal(urls.length, 1);
  assert.equal(a.status, "ok");
  assert.equal(a.price!.value, 3.7);
  assert.equal(a.price!.currency, "PERCENT");
  assert.equal(a.price!.unit, "percent per year");
  assert.equal(a.price!.typical_low, null);
  assert.equal(a.sample_size, null);
  assert.equal(a.price_type, "official_statistic");
  assert.equal(a.statistic!.reference_period, "2026-10");
  assert.deepEqual(a.period, { from: "2026-10-01", to: "2026-10-31" });
  assert.match(a.summary, /^In October 2026 banks in Italy charged an average of 3\.7% a year on new loans to households for house purchase \(mortgages\) \(all initial rate fixation periods\)\./);
  assert.match(a.summary, /That is 0\.1 percentage points higher than the month before \(3\.6%\) and 0\.39 percentage points higher than a year earlier \(3\.31%\)\./);
  assert.match(a.summary, /Source: ECB statistics/);
  const x = a.extra as any;
  assert.deepEqual(x.previous_month, { period: "2026-09", rate_percent: 3.6, label: "published figure for the month before" });
  assert.deepEqual(x.year_earlier, { period: "2025-10", rate_percent: 3.31, label: "published figure for the same month a year earlier" });
  assert.equal(x.ecb_cost_of_borrowing.rate_percent, 3.72);
  assert.equal(x.history.length, 13);
  assert.equal(x.ecb_series_key, "MIR.M.IT.B.A2C.A.R.A.2250.EUR.N");
  assert.equal(a.source.attribution, "Source: ECB statistics");
});

test("a series the ECB does not publish (HTTP 404) gives no_matches with a helpful message", async () => {
  const a = await ecbLoanRates({ country: "IE", loan_type: "mortgage", fixation: "over_10y" }, { load: async () => null });
  assert.equal(a.status, "no_matches");
  assert.equal(a.price, null);
  assert.match(a.summary, /The ECB publishes no rate on new loans to households for house purchase \(mortgages\) \(rate fixed for over 10 years\) for Ireland/);
  assert.match(a.summary, /Try fixation "any" or one of: variable_or_up_to_1y, 1_to_5y, 5_to_10y;/);
  // also when the answer holds the series but no figure (OBS_STATUS M, empty value)
  const empty = "KEY,FREQ,REF_AREA,BS_REP_SECTOR,BS_ITEM,MATURITY_NOT_IRATE,DATA_TYPE_MIR,AMOUNT_CAT,BS_COUNT_SECTOR,CURRENCY_TRANS,IR_BUS_COV,TIME_PERIOD,OBS_VALUE,OBS_STATUS\r\n" +
    "MIR.M.MT.B.A2A.P.R.A.2240.EUR.N,M,MT,B,A2A,P,R,A,2240,EUR,N,2026-10,,M\r\n";
  const b = await ecbLoanRates({ country: "MT", loan_type: "business", fixation: "over_10y" }, { load: async () => empty });
  assert.equal(b.status, "no_matches");
});

test("an ECB outage is a SourceError the platform can answer from the library copy", async () => {
  await assert.rejects(
    ecbLoanRates({ country: "IT" }, { load: async () => { throw new SourceError("ECB Data Portal answered HTTP 503", undefined, 503); } }),
    (e: unknown) => e instanceof SourceError && (e as SourceError).status === 503,
  );
});

test("harvest: one row per area and published series for the newest month, n NO_COUNT, figure unchanged", async () => {
  const obs = parseMir(BULK);
  const h = harvestFromObs(obs, { minAreas: 4, minRows: 50 });
  assert.equal(h.date, "2026-10-01");
  assert.equal(h.currency, "PERCENT");
  assert.equal(h.unit, "percent per year");
  const row = (area: string, item: string) => h.rows.find((r) => r.area === area && r.item === item);
  assert.equal(row("IT", "house_purchase/any|rate")!.median, 3.7);
  assert.ok(Number.isNaN(row("IT", "house_purchase/any|rate")!.n));
  assert.equal(row("EZ", "house_purchase/any|rate")!.median, 3.69);
  assert.equal(row("IE", "house_purchase/any|rate")!.median, 3.43);
  assert.equal(row("DE", "consumer/any|rate")!.median, 8.86);
  assert.equal(row("IT", "business_small/any|rate")!.median, 4.53);
  assert.equal(row("IE", "house_purchase/over_10y|rate"), undefined); // not published by the ECB
  assert.equal(h.rows.filter((r) => r.area === "IT").length, 29);
  for (const r of h.rows) assert.ok(r.low === r.median && r.high === r.median && r.median > 0);
  // the real collector refuses a partial answer (4 areas is far below the 21 countries + euro area)
  assert.throws(() => harvestFromObs(obs), /refusing to store a partial copy/);
  // and goes through the one bulk URL
  const seen: string[] = [];
  await assert.rejects(ecbHarvest({ load: async (u) => (seen.push(u), BULK) }), /partial copy/);
  assert.deepEqual(seen, [HARVEST_URL]);
});

test("historyKey matches the harvest rows; shiftMonth crosses years", () => {
  assert.deepEqual(ecbHistoryKey({ country: "IT", loan_type: "mortgage" }), {
    area: "IT", item: "house_purchase/any|rate", label: "average rate on new loans to households for house purchase (mortgages) in Italy (all initial rate fixation periods)",
  });
  assert.equal(ecbHistoryKey({ country: "IT", loan_type: "consumer", fixation: "over_10y" }), null);
  assert.equal(ecbHistoryKey({ country: "XX" }), null);
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-10", -12), "2025-10");
});

test("registry: the loan-rates tool routes every euro country to this source and refuses unknown input with a 400", async () => {
  const cat = categoryById("loan-rates")!;
  assert.equal(cat.tool, "pricepaid_loan_rates");
  for (const c of ["IT", "FR", "ES", "IE", "DE", "EZ"]) assert.equal(findSource("loan-rates", c)?.info.id, "eu-ecb-mir");
  await assert.rejects(runCategory(cat, { country: "IT", loan_type: "spaceship" }), InputError);
  await assert.rejects(runCategory(cat, { country: "US", loan_type: "mortgage" }), /Not yet: US/);
});
