// City pages (/prices/<country>/<city>): the view model's rules, with a fake library, and the invariants of the real library.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLlmsFullTxt, buildSitemap, libraryForSitemap } from "../lib/open-book";
import { readLatestDay } from "../lib/library/store";
import { parseQuestion } from "../lib/question";
import { CATEGORIES, SOURCE_PLUGINS } from "../lib/registry";
import {
  CHECK_PATH,
  CITIES,
  MIN_SECTIONS,
  buildCityPages,
  buildFigure,
  cityPagePaths,
  cityPages,
  loadCityPages,
  periodText,
  type CityDef,
  type CityLibrary,
  type CityRow,
  type FigureSpec,
} from "../lib/site/city-pages";
import { SITE_URL } from "../lib/site/constants";
import { cityPageGraph, serializeJsonLd } from "../lib/site/jsonld";
import { int } from "../lib/site/format";
import { NO_COUNT } from "../lib/stats";

const info = (id: string) => SOURCE_PLUGINS.find((s) => s.info.id === id)!.info;

interface FakeSource {
  date: string;
  currency: string;
  rows: CityRow[];
  nominalCounts?: boolean;
}

/** A library with only what a test puts in it. Sources keep their real SourceInfo (licence, price type), so labels are the real ones. */
function fakeLibrary(sources: Record<string, FakeSource>): CityLibrary {
  return {
    day: (id) => (sources[id] ? { date: sources[id].date, rows: sources[id].rows } : null),
    currency: (id) => sources[id]?.currency ?? null,
    source: (id) => (sources[id] ? { info: info(id), nominalCounts: !!sources[id].nominalCounts } : null),
  };
}

const row = (area: string, item: string, n: number, median: number, low = median, high = median): CityRow => ({ area, item, n, median, low, high });

const HOMES: FigureSpec = { id: "any", label: "All homes", sourceId: "ie-ppr", area: "dublin", item: "any:12m", unit: "per home", period: "window12m", noun: "recorded sales" };
const DIESEL: FigureSpec = { id: "diesel", label: "Diesel", sourceId: "es-fuel", area: "28", item: "diesel", unit: "per litre", period: "day", digits: 3, noun: "stations" };
const MORTGAGE: FigureSpec = { id: "mortgage", label: "Mortgage", sourceId: "eu-ecb-mir", area: "IE", item: "house_purchase/any|rate", unit: "a year", period: "month", percent: true, measure: "average" };
const RENT: FigureSpec = { id: "all", label: "All rented homes", sourceId: "gb-ons-rents", area: "R", item: "all", unit: "per month", period: "month", measure: "average", yoyItem: "all:yoy" };

const LIB = fakeLibrary({
  "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", 14094, 495000, 305000, 1025000), row("thin", "any:12m", 4, 100000, 90000, 110000)] },
  "es-fuel": { date: "2026-12-02", currency: "EUR", rows: [row("28", "diesel", 863, 1.759, 1.569, 1.825), row("08", "diesel", 3, 1.7, 1.6, 1.8)] },
  "eu-ecb-mir": { date: "2026-10-01", currency: "PERCENT", rows: [row("IE", "house_purchase/any|rate", NO_COUNT, 3.43)] },
  "gb-ons-rents": { date: "2026-10-31", currency: "GBP", rows: [row("R", "all", NO_COUNT, 2350), row("R", "all:yoy", NO_COUNT, 3.8)] },
});

// ---------- one figure ----------

test("a figure from records is labelled paid, with its range, count, period and as-of date", () => {
  const f = buildFigure(HOMES, LIB)!;
  assert.equal(f.kind, "paid");
  assert.equal(f.kindLabel, "Paid (recorded sales)");
  assert.equal(f.valueText, "€495,000");
  assert.equal(f.rangeText, "€305,000 to €1,025,000");
  assert.equal(f.n, 14094);
  assert.equal(f.confidence, "high");
  assert.equal(f.periodText, "the 12 months to 27 November 2026");
  assert.equal(f.asOf, "2026-11-27");
  assert.match(f.sentence, /median €495,000 per home in the 12 months to 27 November 2026/);
  assert.match(f.sentence, /14,094 recorded sales/);
  assert.match(f.sentence, /Prices paid/);
});

test("no figure from fewer than 5 records, however the page asks for it", () => {
  assert.equal(buildFigure({ ...HOMES, area: "thin" }, LIB), null);
  assert.equal(buildFigure({ ...DIESEL, area: "08" }, LIB), null);
  const four = fakeLibrary({ "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", 4, 495000, 1, 2)] } });
  assert.equal(buildFigure(HOMES, four), null);
  const five = fakeLibrary({ "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", 5, 495000, 400000, 600000)] } });
  assert.equal(buildFigure(HOMES, five)!.confidence, "low");
});

test("a paid or posted figure without a record count is never shown", () => {
  const noCount = fakeLibrary({ "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", NO_COUNT, 495000)] } });
  assert.equal(buildFigure(HOMES, noCount), null);
  const posted = fakeLibrary({ "es-fuel": { date: "2026-12-02", currency: "EUR", rows: [row("28", "diesel", NO_COUNT, 1.759)] } });
  assert.equal(buildFigure(DIESEL, posted), null);
});

test("an official statistic is labelled as one: no range, no sample size, never 'paid'", () => {
  const f = buildFigure(MORTGAGE, LIB)!;
  assert.equal(f.kind, "statistic");
  assert.equal(f.kindLabel, "Official statistic");
  assert.equal(f.valueText, "3.43%");
  assert.equal(f.n, null);
  assert.equal(f.rangeText, null);
  assert.equal(f.confidence, null);
  assert.match(f.sampleText, /official statistic/);
  assert.match(f.sentence, /An official statistic/);
  assert.doesNotMatch(f.sentence, /Prices paid|paid/);
  assert.equal(f.periodText, "October 2026");
});

test("the published change on a year earlier is passed on as published", () => {
  const f = buildFigure(RENT, LIB)!;
  assert.equal(f.valueText, "£2,350");
  assert.equal(f.changeText, "up 3.8% on a year earlier (as published)");
  assert.match(f.sentence, /up 3\.8% on a year earlier/);
});

test("a posted pump price says posted, not a receipt, with 3 decimals", () => {
  const f = buildFigure(DIESEL, LIB)!;
  assert.equal(f.kind, "posted");
  assert.match(f.kindLabel, /not a receipt/);
  assert.equal(f.valueText, "€1.759");
  assert.equal(f.rangeText, "€1.569 to €1.825");
  assert.equal(f.n, 863);
  assert.match(f.sentence, /Posted prices, not receipts/);
});

test("a source with nominal counts never shows its placeholder count, and a statistic with a real count shows it without a range of ours", () => {
  const nominal = fakeLibrary({ "gb-ons-rents": { date: "2026-10-31", currency: "GBP", nominalCounts: true, rows: [row("R", "all", 5, 2350, 2000, 2700)] } });
  const f = buildFigure(RENT, nominal)!;
  assert.equal(f.n, null);
  assert.equal(f.rangeText, null);
  const counted = fakeLibrary({ "gb-ons-rents": { date: "2026-10-31", currency: "GBP", rows: [row("R", "all", 3879, 1108, 1108, 1108)] } });
  const g = buildFigure({ ...RENT, noun: "observed leases" }, counted)!;
  assert.equal(g.n, 3879);
  assert.equal(g.rangeText, null);
  assert.equal(g.kind, "statistic");
  assert.match(g.sentence, /3,879 observed leases/);
  // a published statistic with a count under 5 is dropped too
  const thin = fakeLibrary({ "gb-ons-rents": { date: "2026-10-31", currency: "GBP", rows: [row("R", "all", 4, 1108)] } });
  assert.equal(buildFigure(RENT, thin), null);
});

test("no figure without a currency, and none for a missing or non-positive value", () => {
  const noCurrency = fakeLibrary({ "ie-ppr": { date: "2026-11-27", currency: "", rows: [row("dublin", "any:12m", 100, 495000)] } });
  assert.equal(buildFigure(HOMES, noCurrency), null);
  const zero = fakeLibrary({ "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", 100, 0)] } });
  assert.equal(buildFigure(HOMES, zero), null);
  assert.equal(buildFigure({ ...HOMES, area: "nowhere" }, LIB), null);
  assert.equal(buildFigure({ ...HOMES, sourceId: "gb-ukhpi" }, LIB), null);
});

test("periods read plainly", () => {
  assert.equal(periodText("quarter", "2025-12-31"), "Q4 2025");
  assert.equal(periodText("quarter", "2026-06-30"), "Q2 2026");
  assert.equal(periodText("month", "2026-10-01"), "October 2026");
  assert.equal(periodText("completions", "2026-08-31"), "sales completed in August 2026");
  assert.equal(periodText("week", "2026-11-30"), "the week of 30 November 2026");
  assert.equal(periodText("day", "2026-12-02"), "2 December 2026");
});

// ---------- sections and pages ----------

const city = (over: Partial<CityDef> & { sections: CityDef["sections"] }): CityDef => ({ slug: "x", name: "Xville", country: "IE", place: "Xville, Ireland", ...over });

test("a section with no usable figure is left out; a city with fewer than two sections gets no page, and says why", () => {
  const thinCity = city({
    sections: [
      { id: "homes", scope: "Xville", figures: [{ ...HOMES, area: "thin" }] },
      { id: "fuel", scope: "Xville", figures: [DIESEL] },
    ],
  });
  const res = buildCityPages(LIB, [thinCity]);
  assert.equal(res.pages.length, 0);
  assert.equal(res.skipped.length, 1);
  assert.equal(res.skipped[0].slug, "x");
  assert.deepEqual(res.skipped[0].found, ["fuel"]);
  const missing = Object.fromEntries(res.skipped[0].missing.map((m) => [m.id, m.why]));
  assert.match(missing.homes, /fewer than 5 records/);
  assert.match(missing.rent, /No source in the ProofPrice library covers rents for Xville/);
  assert.match(res.skipped[0].reason, new RegExp(`${MIN_SECTIONS} needed`));
});

test("two sections of real data make a page; the thin section is not on it, and the page says what is missing", () => {
  const c = city({
    absent: { rent: "Rents are held by borough, so no single figure is shown." },
    sections: [
      { id: "homes", scope: "County X", figures: [HOMES, { ...HOMES, id: "thin", area: "thin" }] },
      { id: "fuel", scope: "Madrid province", figures: [DIESEL] },
      { id: "groceries", scope: "Xville", figures: [{ ...HOMES, area: "thin", sourceId: "ie-ppr" }] },
    ],
  });
  const { pages, skipped } = buildCityPages(LIB, [c]);
  assert.equal(skipped.length, 0);
  assert.equal(pages.length, 1);
  const p = pages[0];
  assert.deepEqual(p.sections.map((s) => s.id), ["homes", "fuel"]);
  assert.equal(p.sections[0].figures.length, 1); // the thin figure is dropped from a section that has another
  assert.equal(p.path, "/prices/ie/x");
  assert.equal(p.asOf, "2026-12-02");
  const notShown = Object.fromEntries(p.notShown.map((n) => [n.id, n.why]));
  assert.equal(notShown.rent, "Rents are held by borough, so no single figure is shown.");
  assert.match(notShown.groceries, /fewer than 5 records/);
  assert.ok(!("homes" in notShown) && !("fuel" in notShown));
});

test("every number on a built page comes from the library, nothing else", () => {
  const c = city({
    sections: [
      { id: "homes", scope: "County X", figures: [HOMES] },
      { id: "loans", scope: "Ireland", figures: [MORTGAGE] },
    ],
  });
  const { pages } = buildCityPages(LIB, [c]);
  const homes = pages[0].sections[0];
  const loan = pages[0].sections[1];
  assert.equal(homes.figures[0].n, 14094);
  assert.match(homes.answer, /€495,000/);
  assert.match(homes.answer, /€305,000 to €1,025,000/);
  assert.match(homes.answer, /14,094 recorded sales/);
  assert.match(loan.answer, /3\.43%/);
  // swap the library's numbers: the page follows, so nothing is typed into the view model
  const other = fakeLibrary({
    "ie-ppr": { date: "2026-11-27", currency: "EUR", rows: [row("dublin", "any:12m", 777, 123456, 100000, 200000)] },
    "eu-ecb-mir": { date: "2026-10-01", currency: "PERCENT", rows: [row("IE", "house_purchase/any|rate", NO_COUNT, 9.99)] },
  });
  const again = buildCityPages(other, [c]).pages[0];
  assert.match(again.sections[0].answer, /€123,456/);
  assert.match(again.sections[0].answer, /777 recorded sales/);
  assert.doesNotMatch(again.sections[0].answer, /495,000|14,094/);
  assert.match(again.sections[1].answer, /9\.99%/);
  assert.doesNotMatch(again.sections[1].answer, /3\.43/);
});

test("the answer of each section is its FAQ answer: figures, scope, source and as-of date", () => {
  const c = city({ sections: [{ id: "homes", scope: "County X", figures: [HOMES] }, { id: "fuel", scope: "Madrid province", figures: [DIESEL] }] });
  const p = buildCityPages(LIB, [c]).pages[0];
  const homes = p.sections[0];
  assert.equal(homes.question, "What do homes sell for in Xville?");
  assert.match(homes.answer, /Scope: County X\./);
  assert.match(homes.answer, /Source: Property Price Register|Source: Property Services Regulatory Authority/);
  assert.match(homes.answer, /Figures as of 27 November 2026\./);
  assert.equal(p.sections[1].question, "How much does fuel cost in Xville?");
});

// ---------- the price check examples ----------

test("each check example is a plain sentence the check reads as the intended category, country and price", () => {
  const c = city({
    country: "IE",
    name: "Dublin",
    sections: [
      { id: "homes", scope: "County Dublin", figures: [HOMES] },
      { id: "loans", scope: "Ireland", figures: [MORTGAGE] },
    ],
  });
  const p = buildCityPages(LIB, [c]).pages[0];
  const h = p.sections[0];
  assert.equal(h.checkQuestion, "Is €495,000 a fair price for a home in Dublin?");
  assert.equal(h.checkPath, `${CHECK_PATH}?question=${encodeURIComponent(h.checkQuestion!)}`);
  const parsed = parseQuestion(h.checkQuestion!);
  assert.equal(parsed.category, "home-sales");
  assert.equal(parsed.country, "IE");
  assert.equal(parsed.price, 495000);
  const l = parseQuestion(p.sections[1].checkQuestion!);
  assert.equal(l.category, "loan-rates");
  assert.equal(l.country, "IE");
});

test("groceries and appraisals get no check link: the sentence check does not read them", () => {
  const c = city({
    sections: [
      { id: "homes", scope: "County X", figures: [HOMES] },
      { id: "groceries", scope: "Xville", figures: [{ ...MORTGAGE, id: "milk", item: "house_purchase/any|rate", percent: false, unit: "per pack" }] },
    ],
  });
  const p = buildCityPages(LIB, [c]).pages[0];
  assert.equal(p.sections[1].checkQuestion, null);
  assert.equal(p.sections[1].checkPath, null);
});

// ---------- the real library and the pages that ship ----------

test("city slugs are unique, lower-case ASCII, and never a category id (they share /prices/<country>/<slug> with the categories)", () => {
  const seen = new Set<string>();
  const categoryIds = new Set(CATEGORIES.map((c) => c.id));
  for (const c of CITIES) {
    assert.match(c.slug, /^[a-z]+$/, c.slug);
    assert.ok(!categoryIds.has(c.slug), `${c.slug} is also a category id`);
    const key = `${c.country}/${c.slug}`;
    assert.ok(!seen.has(key), `duplicate ${key}`);
    seen.add(key);
  }
  assert.deepEqual(
    CITIES.map((c) => c.slug),
    ["dublin", "cork", "london", "manchester", "bristol", "madrid", "barcelona", "malaga", "paris", "lyon", "milan", "rome"],
  );
});

test("every city page of the shipped library follows the rules", () => {
  const { pages, skipped } = loadCityPages();
  assert.equal(pages.length + skipped.length, CITIES.length, "every city is either a page or listed as skipped");
  for (const s of skipped) assert.ok(s.found.length < MIN_SECTIONS, `${s.slug} was skipped with ${s.found.length} sections`);
  for (const p of pages) {
    assert.ok(p.sections.length >= MIN_SECTIONS, p.path);
    assert.match(p.path, /^\/prices\/[a-z]{2}\/[a-z]+$/);
    assert.equal(new Set(p.sections.map((s) => s.id)).size, p.sections.length, `${p.path} repeats a section`);
    for (const s of p.sections) {
      assert.ok(s.figures.length > 0, `${p.path} ${s.id} is empty`);
      assert.ok(s.source.licence_url.startsWith("http"), `${p.path} ${s.id} has no licence link`);
      assert.ok(s.source.attribution.length > 0);
      assert.ok(s.asOf.match(/^\d{4}-\d{2}-\d{2}$/));
      for (const f of s.figures) {
        assert.ok(f.asOf.match(/^\d{4}-\d{2}-\d{2}$/), `${p.path} ${f.label} has no as-of date`);
        assert.ok(f.periodText.length > 0);
        if (f.n !== null) assert.ok(f.n >= 5, `${p.path} ${f.label} rests on ${f.n} records`);
        if (f.kind === "paid" || f.kind === "posted") {
          assert.ok(f.n !== null, `${p.path} ${f.label} is ${f.kind} without a count`);
          assert.ok(f.rangeText, `${p.path} ${f.label} has no range`);
          assert.ok(f.confidence, `${p.path} ${f.label} has no confidence`);
        } else {
          assert.equal(f.rangeText, null, `${p.path} ${f.label} is an official statistic with a range of ours`);
          assert.equal(f.confidence, null);
          assert.match(f.sentence, /official statistic/i);
        }
        if (f.kind === "paid") assert.match(f.kindLabel, /^Paid/);
        if (f.kind === "posted") assert.match(f.kindLabel, /not a receipt/);
        assert.match(f.sentence, new RegExp(f.valueText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      }
      if (s.checkQuestion) {
        const q = parseQuestion(s.checkQuestion);
        assert.equal(q.country, p.country, `${p.path} check sentence reads country ${q.country}`);
        assert.ok(["home-sales", "rent", "fuel", "loan-rates"].includes(q.category ?? ""), `${p.path} ${s.checkQuestion} reads as ${q.category}`);
        assert.ok(q.price !== null && q.price > 0);
      }
    }
  }
});

test("the figures on the shipped pages are the library's own rows", () => {
  const spot = (sourceId: string, area: string, item: string) => readLatestDay(sourceId)?.rows.find((r) => r.area === area && r.item === item);
  const dublin = cityPages().find((p) => p.slug === "dublin");
  if (!dublin) return; // no library in this checkout: the invariants above still hold
  const homes = dublin.sections.find((s) => s.id === "homes")!.figures[0];
  const r = spot("ie-ppr", "dublin", "any:12m")!;
  assert.equal(homes.n, r.n);
  assert.equal(Number(homes.valueText.replace(/[^\d]/g, "")), Math.round(r.median));
  const madrid = cityPages().find((p) => p.slug === "madrid");
  if (madrid) {
    const fuel = madrid.sections.find((s) => s.id === "fuel")!.figures.find((f) => f.id === "diesel")!;
    const d = spot("es-fuel", "28", "diesel")!;
    assert.equal(fuel.n, d.n);
    assert.equal(fuel.kind, "posted");
    assert.equal(fuel.valueText.replace("€", ""), d.median.toFixed(3));
  }
});

// ---------- discovery: sitemap, llms-full, JSON-LD ----------

test("city pages are in the sitemap with their data day, above the single-figure pages", () => {
  const paths = cityPagePaths();
  const lib = libraryForSitemap();
  assert.deepEqual(lib.cityPages?.map((c) => c.path), paths);
  const entries = buildSitemap(SITE_URL, new Date("2026-12-07T12:00:00Z"), lib);
  for (const p of paths) {
    const e = entries.find((x) => x.url === `${SITE_URL}${p}`);
    assert.ok(e, `${p} is not in the sitemap`);
    assert.equal(e!.priority, 0.7);
    assert.equal(e!.changeFrequency, "daily");
  }
  assert.equal(new Set(entries.map((e) => e.url)).size, entries.length, "the sitemap repeats a URL");
  // a library with no cities adds none
  const none = buildSitemap(SITE_URL, new Date(), { ...lib, cityPages: [] });
  assert.equal(none.length, entries.length - paths.length);
});

test("llms-full.txt names every city page", () => {
  const txt = buildLlmsFullTxt(SITE_URL);
  for (const p of cityPages()) assert.ok(txt.includes(`${p.name} ${SITE_URL}${p.path}`), `${p.path} missing from llms-full.txt`);
});

test("JSON-LD: one Dataset per section with its own licence, and a FAQ that matches the page word for word", () => {
  for (const p of cityPages()) {
    const crumbs = [{ name: "Home", path: "/" }, { name: "Prices", path: "/prices" }, { name: p.countryName, path: `/prices/${p.countrySlug}` }, { name: p.name, path: p.path }];
    const g = cityPageGraph(p, crumbs) as any;
    const graph = g["@graph"] as any[];
    const datasets = graph.filter((x) => x["@type"] === "Dataset");
    assert.equal(datasets.length, p.sections.length);
    assert.equal(new Set(datasets.map((d) => d["@id"])).size, datasets.length, "dataset ids must be unique");
    datasets.forEach((d, i) => {
      assert.equal(d.license, p.sections[i].source.licence_url);
      assert.equal(d.dateModified, p.sections[i].asOf);
      assert.ok(String(d["@id"]).startsWith(`${SITE_URL}${p.path}#`));
    });
    const faq = graph.find((x) => x["@type"] === "FAQPage");
    assert.deepEqual(
      faq.mainEntity.map((q: any) => [q.name, q.acceptedAnswer.text]),
      p.sections.map((s) => [s.question, s.answer]),
    );
    const web = graph.find((x) => x["@type"] === "WebPage");
    assert.equal(web.url, `${SITE_URL}${p.path}`);
    assert.equal(web.mainEntity.length, datasets.length);
    assert.ok(!serializeJsonLd(g).includes("</script"));
  }
});

test("fixed counts read right: a record count is printed with thousands separators", () => {
  assert.equal(int(14094), "14,094");
});
