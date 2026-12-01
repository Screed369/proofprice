import test from "node:test";
import assert from "node:assert/strict";
import { isTransientError, shouldRetry } from "../lib/library/harvest-retry";

test("harvest retry: timeouts, resets and 5xx are tried again", () => {
  for (const m of [
    "Source timed out",
    "ca-farm-prices timed out after 600s",
    "Could not reach the official source (UND_ERR_CONNECT_TIMEOUT)",
    "read ECONNRESET",
    "AAFC file HTTP 502",
    "BAG premium file HTTP 503",
    "fetch failed",
  ]) assert.equal(isTransientError(m), true, m);
});

test("harvest retry: refusals, parser errors and data-check holds are not", () => {
  for (const m of [
    "SEPA catalogue returned HTTP 403",
    "HTTP 400",
    "Not a zip file",
    "Data check held back 1 key (BAKED BEANS median 0.4 vs 1.38)",
    "harvest returned no rows",
    "every row had fewer than 5 records",
  ]) assert.equal(isTransientError(m), false, m);
});

test("harvest retry: only a source that was healthy on its previous harvest", () => {
  assert.equal(shouldRetry(null, "Source timed out"), true);
  assert.equal(shouldRetry("Source timed out", "Source timed out"), false);
  assert.equal(shouldRetry(null, "HTTP 403"), false);
});
