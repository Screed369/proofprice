import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { ProofPriceError, answerHash, canonicalJson, checkPrice, shouldPay, verifyProof } from "../src/index.js";
import type { CheckResultLike, Jwk } from "../src/index.js";

// ---------- a check result shaped like the real one (guard=true) ----------

function check(over: { n?: number; p75?: number | null; p90?: number; status?: "ceiling" | "none"; currency?: string; unit?: string; extra?: Record<string, unknown>; answer?: Record<string, unknown> } = {}): CheckResultLike {
  const n = over.n ?? 3128;
  const p75 = over.p75 === undefined ? 455000 : over.p75;
  const p90 = over.p90 ?? 615000;
  const currency = over.currency ?? "GBP";
  const unit = over.unit ?? "per home";
  const ceilings = [
    ...(p75 === null ? [] : [{ label: "75th", percentile: 75 as const, value: p75 }]),
    { label: "90th", percentile: 90 as const, value: p90 },
  ];
  return {
    verdict: "within_typical_range",
    summary: "x",
    answer: {
      status: "ok",
      price: { currency, unit, median: 342000, typical_low: 252000, typical_high: p90 },
      sample_size: n,
      period: { from: "2025-12-08", to: "2026-10-30" },
      source: { name: "Price Paid Data", publisher: "HM Land Registry" },
      extra: {
        price_guard:
          over.status === "none"
            ? { status: "none", currency, unit, ceilings: [], n, period: null, text: "No price ceiling", reason: "fewer than 5 records stand behind the figure." }
            : { status: "ceiling", currency, unit, ceilings, n, period: { from: "2025-12-08", to: "2026-10-30" }, text: "t", reason: null },
        ...(over.extra ?? {}),
      },
      ...(over.answer ?? {}),
    },
  };
}

test("shouldPay: at or under the 75th percentile pays", () => {
  assert.equal(shouldPay({ price: 350000, currency: "GBP" }, check()).decision, "pay");
  assert.equal(shouldPay({ price: 455000 }, check()).decision, "pay");
});

test("shouldPay: between the 75th and 90th percentile asks a human", () => {
  const j = shouldPay({ price: 500000 }, check());
  assert.equal(j.decision, "ask_human");
  assert.match(j.reason, /above the 75th percentile/);
  assert.equal(shouldPay({ price: 615000 }, check()).decision, "ask_human");
});

test("shouldPay: above the 90th percentile refuses, unless the policy sends it to a person", () => {
  assert.equal(shouldPay({ price: 700000 }, check()).decision, "refuse");
  assert.equal(shouldPay({ price: 700000 }, check(), { aboveP90: "ask_human" }).decision, "ask_human");
});

test("shouldPay: payUpTo p90 pays within the 90th percentile", () => {
  assert.equal(shouldPay({ price: 500000 }, check(), { payUpTo: "p90" }).decision, "pay");
  assert.equal(shouldPay({ price: 700000 }, check(), { payUpTo: "p90" }).decision, "refuse");
});

test("shouldPay: thin, stale or unreliable evidence asks a human even for a low price", () => {
  assert.equal(shouldPay({ price: 100 }, check({ n: 8 })).decision, "ask_human");
  assert.equal(shouldPay({ price: 100 }, check({ n: 8 }), { minSampleSize: 5 }).decision, "pay");
  assert.equal(shouldPay({ price: 100 }, check({ extra: { stale: true } })).decision, "ask_human");
  assert.equal(shouldPay({ price: 100 }, check({ answer: { data_age_days: 900 } })).decision, "ask_human");
  assert.equal(shouldPay({ price: 100 }, check({ answer: { reliability: "thin" } })).decision, "ask_human");
});

test("shouldPay: no ceiling, no guard, no evidence, or a different currency or unit asks a human", () => {
  assert.equal(shouldPay({ price: 1 }, check({ status: "none" })).decision, "ask_human");
  assert.match(shouldPay({ price: 1 }, check({ status: "none" })).reason, /fewer than 5 records/);
  const noGuard = check();
  delete (noGuard.answer.extra as Record<string, unknown>).price_guard;
  assert.match(shouldPay({ price: 1 }, noGuard).reason, /guard=true/);
  assert.equal(shouldPay({ price: 1 }, { ...check(), answer: { status: "no_matches" } }).decision, "ask_human");
  assert.match(shouldPay({ price: 1, currency: "EUR" }, check()).reason, /never converts/);
  assert.match(shouldPay({ price: 1, unit: "per month" }, check()).reason, /units differ/);
  assert.equal(shouldPay({ price: Number.NaN }, check()).decision, "ask_human");
});

test("shouldPay: without a 75th percentile it never pays on its own", () => {
  assert.equal(shouldPay({ price: 100 }, check({ p75: null })).decision, "ask_human");
  assert.equal(shouldPay({ price: 100 }, check({ p75: null }), { payUpTo: "p90" }).decision, "pay");
  assert.equal(shouldPay({ price: 900000 }, check({ p75: null })).decision, "refuse");
});

test("shouldPay: accepts the inner answer as well as the whole check result", () => {
  assert.equal(shouldPay({ price: 350000 }, check().answer).decision, "pay");
});

// ---------- verifyProof, with a key made here ----------

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rawPub = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
const kid = createHash("sha256").update(rawPub).digest("base64url").slice(0, 16);
const jwk: Jwk = { kty: "OKP", crv: "Ed25519", x: rawPub.toString("base64url"), kid, use: "sig", alg: "EdDSA", status: "current" };

const SHOWN = { verdict: "within_typical_range", answer: { status: "ok", b: 2, a: [1, undefined] }, gone: undefined };

async function makeProof(over: { claims?: Record<string, unknown>; header?: Record<string, unknown>; iat?: number; exp?: number } = {}) {
  const iat = over.iat ?? Math.floor(Date.now() / 1000) - 60;
  const claims = {
    iss: "https://proofprice.com",
    iat,
    exp: over.exp ?? iat + 90 * 86400,
    jti: "abc",
    kind: "check",
    tool: "pricepaid_check_price",
    query: {},
    result: {},
    sources: [],
    answer_sha256: await answerHash(SHOWN),
    statement: "s",
    ...(over.claims ?? {}),
  };
  const head = b64u(JSON.stringify({ alg: "EdDSA", kid, typ: "proofprice-proof+jws", ...(over.header ?? {}) }));
  const body = b64u(JSON.stringify(claims));
  const sig = sign(null, Buffer.from(`${head}.${body}`), privateKey);
  return `${head}.${body}.${b64u(sig)}`;
}

test("canonicalJson follows the spec", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, undefined, { z: 1, y: undefined }] }), '{"a":[2,null,{"z":1}],"b":1}');
  assert.equal(canonicalJson(SHOWN), '{"answer":{"a":[1,null],"b":2,"status":"ok"},"verdict":"within_typical_range"}');
});

test("verifyProof: a good proof is valid and the shown answer matches", async () => {
  const jws = await makeProof();
  const r = await verifyProof(jws, { keys: [jwk], answer: SHOWN });
  assert.equal(r.valid, true);
  assert.equal(r.reason, "ok");
  assert.equal(r.kid, kid);
  assert.equal(r.answerMatches, true);
  assert.equal(r.claims?.kind, "check");
  assert.equal((await verifyProof(jws, { keys: { keys: [jwk] } })).valid, true);
});

test("verifyProof: an altered answer does not match", async () => {
  const r = await verifyProof(await makeProof(), { keys: [jwk], answer: { ...SHOWN, verdict: "below_typical_range" } });
  assert.equal(r.valid, true);
  assert.equal(r.answerMatches, false);
});

test("verifyProof: a tampered payload, wrong key, unknown kid, wrong alg or type are refused", async () => {
  const jws = await makeProof();
  const [h, , s] = jws.split(".");
  const tamperedBody = b64u(JSON.stringify({ iss: "https://proofprice.com", iat: 1, exp: 9999999999, answer_sha256: "x" }));
  assert.equal((await verifyProof(`${h}.${tamperedBody}.${s}`, { keys: [jwk] })).reason, "bad_signature");
  const other = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x as string;
  assert.equal((await verifyProof(jws, { keys: [{ ...jwk, x: other }] })).reason, "bad_signature");
  assert.equal((await verifyProof(jws, { keys: [{ ...jwk, kid: "someotherkey0000" }] })).reason, "unknown_key");
  assert.equal((await verifyProof(await makeProof({ header: { alg: "HS256" } }), { keys: [jwk] })).reason, "unsupported_alg");
  assert.equal((await verifyProof(await makeProof({ header: { typ: "JWT" } }), { keys: [jwk] })).reason, "wrong_type");
});

test("verifyProof: malformed input, wrong issuer, expiry and future dating", async () => {
  assert.equal((await verifyProof("not a proof", { keys: [jwk] })).reason, "malformed");
  assert.equal((await verifyProof("a.b", { keys: [jwk] })).reason, "malformed");
  assert.equal((await verifyProof("x".repeat(9000), { keys: [jwk] })).reason, "malformed");
  assert.equal((await verifyProof(await makeProof({ claims: { iss: "https://evil.example" } }), { keys: [jwk] })).reason, "wrong_issuer");
  const old = Math.floor(Date.now() / 1000) - 91 * 86400;
  const expired = await verifyProof(await makeProof({ iat: old }), { keys: [jwk] });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, "expired");
  assert.equal(expired.signatureValid, true);
  const future = Math.floor(Date.now() / 1000) + 3600;
  assert.equal((await verifyProof(await makeProof({ iat: future }), { keys: [jwk] })).reason, "not_yet_valid");
});

test("verifyProof: fetches the published keys when none are given, and survives a failing fetch", async () => {
  const jws = await makeProof();
  let asked = "";
  const fetchOk = (async (url: string) => {
    asked = url;
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await verifyProof(jws, { fetch: fetchOk, keysUrl: "https://keys.test/a.json" });
  assert.equal(r.valid, true);
  assert.equal(asked, "https://keys.test/a.json");
  const fetchBad = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
  assert.equal((await verifyProof(jws, { fetch: fetchBad, keysUrl: "https://keys.test/b.json" })).reason, "keys_unavailable");
});

// ---------- checkPrice, with a fake fetch ----------

test("checkPrice: sends the sentence with guard=true and returns the result and the proof", async () => {
  let seen = "";
  let ua = "";
  const f = (async (url: string, init: RequestInit) => {
    seen = url;
    ua = String((init.headers as Record<string, string>)["user-agent"]);
    return new Response(JSON.stringify(check()), { status: 200, headers: { "x-proofprice-proof": "a.b.c" } });
  }) as unknown as typeof fetch;
  const r = await checkPrice({ question: "I was quoted £350,000 for a terraced house in Bristol" }, { fetch: f });
  const u = new URL(seen);
  assert.equal(u.origin + u.pathname, "https://proofprice.com/api/v1/check");
  assert.equal(u.searchParams.get("guard"), "true");
  assert.equal(u.searchParams.get("question"), "I was quoted £350,000 for a terraced house in Bristol");
  assert.match(ua, /^price-guard\//);
  assert.equal(r.proof, "a.b.c");
  assert.equal(r.proofUrl, "https://proofprice.com/p/a.b.c");
  assert.equal(r.result.verdict, "within_typical_range");
  assert.equal(r.stale, false);
});

test("checkPrice: explicit fields and params, and a clear error for a refused request", async () => {
  let seen = "";
  const f = (async (url: string) => {
    seen = url;
    return new Response(JSON.stringify({ error: "category is required" }), { status: 400 });
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => checkPrice({ category: "rent", country: "IE", price: 2400, unit: "per month", params: { town: "Dublin" }, guard: false }, { fetch: f, baseUrl: "https://example.test/" }),
    (e: unknown) => e instanceof ProofPriceError && e.status === 400 && /category is required/.test(e.message),
  );
  const u = new URL(seen);
  assert.equal(u.origin, "https://example.test");
  assert.equal(u.searchParams.get("town"), "Dublin");
  assert.equal(u.searchParams.get("price"), "2400");
  assert.equal(u.searchParams.get("guard"), "false");
});
