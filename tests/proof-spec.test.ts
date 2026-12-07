// The Open Price Proof Spec (lib/proofs/spec.ts, /proofs/spec, docs/price-proof-spec.md) must say what the code does.
// If a claim is added, renamed or removed in lib/proofs, or a constant changes, these tests fail until the spec is updated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PROOFPRICE_LIBRARY_DIR = mkdtempSync(path.join(tmpdir(), "pp-spec-"));

import { buildAnswer, buildStatisticAnswer } from "../lib/answer";
import { judge } from "../lib/check";
import { buildLlmsFullTxt, PUBLIC_PATHS } from "../lib/open-book";
import { buildLlmsTxt } from "../lib/openapi";
import { PROOF_ISSUER, PROOF_LIFETIME_SEC, PROOF_STATEMENT, buildClaims } from "../lib/proofs";
import { MAX_PROOF_CHARS, PROOF_ALG, PROOF_TYP, publicJwk, generateSigningKey, signJws } from "../lib/proofs/jws";
import {
  ASKED_CLAIMS, CHECK_RESULT_CLAIMS, HEADER_FIELDS, JWK_FIELDS, PERIOD_CLAIMS, RESULT_CLAIMS, SOURCE_CLAIMS, SPEC, SPEC_DOC, SPEC_VERSION,
  TOP_CLAIMS, markdownOf,
} from "../lib/proofs/spec";
import { SOURCES, SOURCE_PLUGINS } from "../lib/registry";
import { summarise } from "../lib/stats";
import { fromB64u } from "../lib/proofs/jws";

const itSrc = SOURCE_PLUGINS.find((s) => s.info.id === "it-fuel")!;
const today = new Date().toISOString().slice(0, 10);

const answer = buildAnswer({
  source: itSrc.info,
  query: { country: "IT", area: "MI", fuel: "diesel" },
  summary: summarise(Array.from({ length: 40 }, (_, i) => 1.7 + i / 100)),
  currency: "EUR",
  unit: "per litre",
  period: { from: today, to: today },
  method: "m",
  describe: (s) => `The median is ${s.median}.`,
});
const check = judge(answer, { category: "fuel", country: "IT", price: 1.8, currency: "EUR", unit: null, includes: null });

const sorted = (a: readonly string[]) => [...a].sort();
const spec = markdownOf(SPEC);

test("spec: the top-level claim names are exactly the ones buildClaims writes", () => {
  for (const [kind, body] of [["answer", answer], ["check", check]] as const) {
    const c: any = buildClaims(kind, "tool", "fuel", body as any);
    assert.deepEqual(Object.keys(c), [...TOP_CLAIMS], `${kind}: top-level claims, in order`);
    assert.deepEqual(sorted(Object.keys(c.sources[0])), sorted(SOURCE_CLAIMS));
    assert.deepEqual(sorted(Object.keys(c.result.period)), sorted(PERIOD_CLAIMS));
  }
});

test("spec: result members are exactly the documented ones, with the check-only extras only on a check", () => {
  const a: any = buildClaims("answer", "tool", "fuel", answer);
  assert.deepEqual(sorted(Object.keys(a.result)), sorted(RESULT_CLAIMS));
  const c: any = buildClaims("check", "tool", "fuel", check);
  assert.deepEqual(sorted(Object.keys(c.result)), sorted([...RESULT_CLAIMS, ...CHECK_RESULT_CLAIMS]));
  assert.deepEqual(sorted(Object.keys(c.result.asked)), sorted(ASKED_CLAIMS));
});

test("spec: an official statistic (no record count) still has the documented members and n is no_count", () => {
  const stat = buildStatisticAnswer({
    source: SOURCES["ie-rtb-rents"],
    query: { country: "IE", town: "Dublin" },
    value: 2165,
    measure: "average",
    currency: "EUR",
    unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" },
    reference_period: "2026-Q2",
    method: "m",
    describe: () => "Average rent.",
  });
  const c: any = buildClaims("answer", "tool", "rent", stat);
  assert.deepEqual(sorted(Object.keys(c.result)), sorted(RESULT_CLAIMS));
  assert.equal(c.result.n, "no_count");
  assert.match(spec, /no_count/);
});

test("spec: every documented claim name appears in the spec text, in backticks", () => {
  for (const n of [...TOP_CLAIMS, ...RESULT_CLAIMS, ...CHECK_RESULT_CLAIMS, ...SOURCE_CLAIMS, ...ASKED_CLAIMS, ...HEADER_FIELDS]) {
    assert.ok(spec.includes(`\`${n}\``), `the spec text names \`${n}\``);
  }
});

test("spec: the header, algorithm, issuer, lifetime, statement and size limit quoted in the spec are the code's", () => {
  const key = generateSigningKey().key;
  const jws = signJws({ iss: PROOF_ISSUER }, key);
  const header = JSON.parse(fromB64u(jws.split(".")[0]).toString("utf8"));
  assert.deepEqual(Object.keys(header).sort(), sorted(HEADER_FIELDS));
  assert.equal(header.alg, PROOF_ALG);
  assert.equal(header.typ, PROOF_TYP);
  assert.ok(spec.includes(`\`${PROOF_ALG}\``) && spec.includes(`\`${PROOF_TYP}\``));
  assert.ok(spec.includes(PROOF_ISSUER));
  assert.ok(spec.includes(PROOF_STATEMENT));
  assert.ok(spec.includes(`${PROOF_LIFETIME_SEC / 86400} days`));
  assert.ok(spec.includes(`${PROOF_LIFETIME_SEC} seconds`));
  assert.ok(spec.includes(`${MAX_PROOF_CHARS} characters`));
  const c: any = buildClaims("answer", "t", "fuel", answer);
  assert.equal(c.exp - c.iat, PROOF_LIFETIME_SEC);
});

test("spec: the key fields documented are the ones a published key has, and retired keys carry status", () => {
  const x = generateSigningKey().key.x;
  assert.deepEqual(sorted(Object.keys(publicJwk(x, "retired"))), sorted(JWK_FIELDS));
  assert.deepEqual(sorted(Object.keys(publicJwk(x))), sorted(JWK_FIELDS.filter((f) => f !== "status")));
  assert.equal(publicJwk(x, "retired").status, "retired");
  assert.equal(publicJwk(x).kid.length, 16);
  assert.match(spec, /16 characters/);
});

test("spec: names the verify endpoint, key file and both delivery routes the code uses", () => {
  for (const s of ["/api/v1/proofs/verify", "/.well-known/proofprice-keys.json", "x-proofprice-proof", "proofprice/proof", "/p/<proof>", "answer_matches"]) {
    assert.ok(spec.includes(s), s);
  }
});

test("spec: versioned, and says what a proof does not prove", () => {
  assert.equal(SPEC_VERSION, "v1 (Dec 2026)");
  assert.match(spec, /v1 \(Dec 2026\)/);
  assert.match(spec, /does not prove/);
  assert.match(spec, /not a valuation, guarantee or offer/);
});

test("spec: docs/price-proof-spec.md is exactly what the page shows (run `npx tsx scripts/gen-proof-spec.ts` after editing lib/proofs/spec.ts)", () => {
  const file = readFileSync(path.join(process.cwd(), SPEC_DOC), "utf8");
  assert.equal(file, spec);
});

test("spec: /proofs/spec is public and linked from llms.txt and llms-full.txt", () => {
  assert.ok(PUBLIC_PATHS.includes("/proofs/spec"));
  assert.ok(PUBLIC_PATHS.includes("/trust"));
  assert.match(buildLlmsTxt("https://proofprice.com"), /https:\/\/proofprice\.com\/proofs\/spec/);
  assert.match(buildLlmsFullTxt("https://proofprice.com"), /https:\/\/proofprice\.com\/proofs\/spec/);
});

test("spec: the offline example's canonical JSON gives the same hash as the code's", async () => {
  // run the example's canonical() exactly as written in the spec against a real answer
  const code = (SPEC.find((b) => b.t === "code" && b.lang === "ts") as { text: string }).text;
  const start = code.indexOf("const canonical = ");
  const end = code.indexOf("const bytes");
  assert.ok(start > 0 && end > start, "the canonical function is in the example");
  const src = code.slice(start, end).replace(/: any|: string/g, "").trim();
  const fn = new Function(`${src}\nreturn canonical;`)();
  const { canonicalJson, sha256Hex } = await import("../lib/proofs/jws");
  const body = JSON.parse(JSON.stringify(check));
  assert.equal(fn(body), canonicalJson(body));
  const c: any = buildClaims("check", "t", "fuel", check);
  assert.equal(sha256Hex(fn(body)), c.answer_sha256);
});
