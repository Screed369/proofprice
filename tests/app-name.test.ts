// An app may tell us its own name (?app=, X-ProofPrice-App, MCP clientInfo.name). It is only counted: no price, limit or answer changes.
// Pins: name validation, the free allowance unchanged by a name, nothing personal stored, the named-apps count. No network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { appNameOfRequest, NAME_YOUR_APP, validAppName, recordUsage, pendingUsage, resetUsage, summariseUsage, withoutOwnParam, setUsageSink } from "../lib/usage";
import { gateCall, paymentRequiredBody } from "../lib/payments/gate";
import { readGateConfig } from "../lib/payments/config";
import { PREMIUM } from "../lib/payments/prices";
import { resetQuota } from "../lib/payments/quota";
import type { Facilitator } from "../lib/payments/facilitator";

const NOW = new Date("2026-11-14T12:00:00Z");
const ON = { BLOB_READ_WRITE_TOKEN: "test-token-not-real" };
const cfg = readGateConfig({ PROOFPRICE_X402_ENABLED: "true", PROOFPRICE_X402_PAY_TO: "0x1111111111111111111111111111111111111111" })!;
const facilitator: Facilitator = { async verify() { return { isValid: true }; }, async settle() { return { success: true, transaction: "0x1", network: cfg.caip2 }; } };

beforeEach(() => {
  resetUsage(NOW.getTime());
  setUsageSink(null);
  resetQuota();
});

test("name validation: letters, digits, dot, dash, underscore, space; at most 40; anything else is ignored", () => {
  assert.equal(validAppName("My-App_2.0 beta"), "my-app_2.0 beta");
  assert.equal(validAppName("  rent-bot  "), "rent-bot");
  assert.equal(validAppName("a".repeat(40)), "a".repeat(40));
  assert.equal(validAppName("a".repeat(41)), "");
  for (const bad of ["", "   ", "jane@example.com", "name;drop", "app/1", "héllo", "<b>x</b>", "a,b", null, undefined, 42]) assert.equal(validAppName(bad), "", String(bad));
});

test("REST: ?app= or X-ProofPrice-App; the query wins; an invalid value is ignored; ?app= never reaches the price parameters", () => {
  assert.equal(appNameOfRequest({ url: "https://proofprice.com/api/v1/rent?country=IE&app=my-bot" }), "my-bot");
  assert.equal(appNameOfRequest({ url: "https://proofprice.com/api/v1/rent?country=IE", headers: new Headers({ "x-proofprice-app": "Header App" }) }), "header app");
  assert.equal(appNameOfRequest({ url: "https://proofprice.com/api/v1/rent?app=q-app", headers: new Headers({ "x-proofprice-app": "h-app" }) }), "q-app");
  assert.equal(appNameOfRequest({ url: "https://proofprice.com/api/v1/rent?app=me@x.com", headers: new Headers({ "x-proofprice-app": "h-app" }) }), "h-app");
  assert.equal(appNameOfRequest({ url: "https://proofprice.com/api/v1/rent?app=me@x.com" }), "");
  assert.deepEqual([...withoutOwnParam(new URLSearchParams("country=IE&app=my-bot&ppcheck=1")).keys()], ["country"]);
});

test("a name changes no limit: the free allowance and the prices are what they were", async () => {
  assert.equal(PREMIUM.check.freePerDay, 20);
  assert.equal(PREMIUM.history.freePerDay, 10);
  const run = async (address: string) =>
    gateCall({ cfg, facilitator, key: "check", callerAddress: address, resourceUrl: "https://proofprice.com/api/v1/check", run: async () => ({ status: "ok" }), chargeable: () => true, now: NOW });
  let served = 0;
  while ((await run("203.0.113.1")).kind === "served") served++;
  assert.equal(served, PREMIUM.check.freePerDay);
});

test("the sentence about naming an app promises nothing in return, and the 402 notice does not mention it", () => {
  assert.doesNotMatch(NAME_YOUR_APP, /allowance|free|cheaper|discount/i);
  assert.match(NAME_YOUR_APP, /No personal data/);
  const body: any = paymentRequiredBody(cfg, "check", "https://proofprice.com/api/v1/check");
  assert.doesNotMatch(body.notice, /app's name|higher free/i);
});

test("nothing personal is stored: a name is the only extra thing, and a person-like value is dropped", () => {
  recordUsage({ tool: "pricepaid_rent_prices", country: "IE", key: "dublin", status: "ok", client: validAppName("Rent Finder 1") }, NOW, ON);
  recordUsage({ tool: "pricepaid_rent_prices", country: "IE", key: "dublin", status: "ok", client: validAppName("jane.doe@example.com") }, NOW, ON);
  const rows = pendingUsage();
  assert.deepEqual(rows.map((r) => r.client).sort(), ["", "rent finder 1"]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["client", "count", "country", "day", "key", "status", "tool"]);
  assert.ok(!JSON.stringify(rows).includes("example.com"));
});

test("/api/v1/usage counts named apps that asked a real question; probes, crawlers, handshakes and proofprice-* are left out", () => {
  const row = (client: string, tool: string, count = 1) => ({ day: "2026-11-14", tool, country: "IE", key: "dublin", status: "ok" as const, client, count });
  const r = summariseUsage(
    [{ rows: [
      row("rent finder", "pricepaid_rent_prices", 3),
      row("rent finder", "pricepaid_check_price"),
      row("home helper", "pricepaid_home_sales"),
      row("connect only", "mcp_initialize"), // handshake only: did not ask
      row("glama", "pricepaid_rent_prices"), // directory probe
      row("smithery-probe", "pricepaid_rent_prices"),
      row("web-crawler", "pricepaid_rent_prices"),
      row("proofprice-smoke", "pricepaid_rent_prices"),
      row("proofprice-builder", "pricepaid_rent_prices"),
      row("", "pricepaid_rent_prices"), // no name
    ] }],
    new Date("2026-11-14T18:00:00Z"),
  );
  assert.equal(r.named_apps_asking, 2);
  assert.ok(r.fields!.named_apps_asking);
  assert.ok(r.by_client && r.clients && r.real_questions !== undefined, "existing fields are kept");
});

test("named_apps_by_week counts distinct named outside apps per 7-day block, newest first, never names", () => {
  const row = (day: string, client: string, tool = "pricepaid_rent_prices") => ({ day, tool, country: "IE", key: "dublin", status: "ok" as const, client, count: 1 });
  const r = summariseUsage(
    [{ rows: [
      row("2026-11-14", "rent finder"),
      row("2026-11-13", "rent finder"), // same app again in the same block: counted once
      row("2026-11-12", "home helper"),
      row("2026-11-05", "old app"), // an earlier block
      row("2026-11-14", "glama"), // directory probe
      row("2026-11-14", "proofprice-smoke"), // ours
      row("2026-11-14", "handshake only", "mcp_initialize"),
    ] }],
    new Date("2026-11-14T18:00:00Z"),
  );
  const w = r.named_apps_by_week!;
  assert.equal(w[0].to, "2026-11-14");
  assert.equal(w[0].from, "2026-11-08");
  assert.equal(w[0].named_apps, 2);
  assert.equal(w[1].named_apps, 1);
  assert.ok(r.fields!.named_apps_by_week);
  assert.ok(!JSON.stringify(w).includes("rent finder"));
});
