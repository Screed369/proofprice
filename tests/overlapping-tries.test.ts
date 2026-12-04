// overlappingTries (lib/http.ts): two overlapping tries for a publisher whose cold calls are slow (World Bank, 4 Dec 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { overlappingTries, SourceError } from "../lib/http";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a slow first try is not cancelled: it wins if it finishes before the second", async () => {
  let n = 0;
  const once = async () => {
    const me = ++n;
    await sleep(me === 1 ? 60 : 200);
    return me;
  };
  assert.equal(await overlappingTries(once, { firstMs: 1000, hedgeAfterMs: 20, secondMs: 1000 }), 1);
  assert.equal(n, 2);
});

test("the second try wins when it hits a warm cache", async () => {
  let n = 0;
  const once = async () => {
    const me = ++n;
    await sleep(me === 1 ? 300 : 5);
    return me;
  };
  assert.equal(await overlappingTries(once, { firstMs: 1000, hedgeAfterMs: 20, secondMs: 1000 }), 2);
});

test("a fast first answer starts no second try", async () => {
  let n = 0;
  const once = async () => { n++; return "ok"; };
  assert.equal(await overlappingTries(once, { firstMs: 1000, hedgeAfterMs: 30, secondMs: 1000 }), "ok");
  await sleep(60);
  assert.equal(n, 1);
});

test("an early outage failure starts the second try at once; a 4xx is thrown without one", async () => {
  let n = 0;
  const flaky = async () => { if (++n === 1) throw new SourceError("Source timed out", "u"); return "second"; };
  assert.equal(await overlappingTries(flaky, { firstMs: 1000, hedgeAfterMs: 5000, secondMs: 1000 }), "second");
  let m = 0;
  const bad = async () => { m++; throw new SourceError("Source returned HTTP 404", "", 404); };
  await assert.rejects(() => overlappingTries(bad, { firstMs: 1000, hedgeAfterMs: 10, secondMs: 1000 }));
  await sleep(30);
  assert.equal(m, 1);
});

test("when both tries fail the first error is thrown", async () => {
  let n = 0;
  const down = async () => { throw new SourceError(`Source returned HTTP 503`, String(++n), 503); };
  await assert.rejects(() => overlappingTries(down, { firstMs: 1000, hedgeAfterMs: 10, secondMs: 1000 }), (e: any) => e.detail === "1");
  assert.equal(n, 2);
});
