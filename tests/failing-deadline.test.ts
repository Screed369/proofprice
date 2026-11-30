import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "pp-deadline-"));
process.env.PROOFPRICE_LIBRARY_DIR = dir;

import { ANSWER_DEADLINE_MS, FAILING_SOURCE_DEADLINE_MS, SOURCE_PLUGINS, effectiveDeadlineMs } from "../lib/registry";

const withCopy = SOURCE_PLUGINS.find((s) => s.harvest && s.historyKey && !s.staleMaxDays)!;
const withoutCopy = SOURCE_PLUGINS.find((s) => !s.harvest || !s.historyKey)!;
const now = new Date("2026-11-30T12:00:00Z");

function setMeta(id: string, m: object) {
  mkdirSync(path.join(dir, id), { recursive: true });
  writeFileSync(path.join(dir, id, "meta.json"), JSON.stringify({ source: id, currency: "EUR", unit: "x", first_date: null, last_date: null, days: 1, last_harvest_at: null, last_rows: 1, ...m }));
}

test("a source that cannot answer from a copy keeps the full wait", () => {
  assert.equal(effectiveDeadlineMs(withoutCopy, ANSWER_DEADLINE_MS, now), ANSWER_DEADLINE_MS);
});

test("an outage-like collector error shortens the wait only inside the copy window", () => {
  const id = withCopy.info.id;
  setMeta(id, { last_error: null, last_ok_at: "2026-11-30T05:00:00Z" });
  assert.equal(effectiveDeadlineMs(withCopy, ANSWER_DEADLINE_MS, now), ANSWER_DEADLINE_MS, "healthy collector");
  setMeta(id, { last_error: "Source timed out", last_ok_at: "2026-11-28T05:00:00Z" });
  assert.equal(effectiveDeadlineMs(withCopy, ANSWER_DEADLINE_MS, now), FAILING_SOURCE_DEADLINE_MS, "failing 2 days, copy is fresh");
  setMeta(id, { last_error: "data check held back 1 key", last_ok_at: "2026-11-28T05:00:00Z" });
  assert.equal(effectiveDeadlineMs(withCopy, ANSWER_DEADLINE_MS, now), ANSWER_DEADLINE_MS, "a data-check hold is not an outage");
  setMeta(id, { last_error: "Source timed out", last_ok_at: "2026-10-01T05:00:00Z" });
  assert.equal(effectiveDeadlineMs(withCopy, ANSWER_DEADLINE_MS, now), ANSWER_DEADLINE_MS, "copy too old to serve, so wait the full time");
  assert.equal(effectiveDeadlineMs(withCopy, 5_000, now), 5_000, "never longer than the base");
});
