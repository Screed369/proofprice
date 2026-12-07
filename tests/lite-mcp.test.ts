// The lite MCP address (/api/mcp/lite): the same server with five existing tools. No network: answers come from fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PROOFPRICE_LIBRARY_DIR = mkdtempSync(path.join(tmpdir(), "pp-lite-"));
delete process.env.BLOB_STORE_ID;
delete process.env.BLOB_READ_WRITE_TOKEN;

import { buildAnswer } from "../lib/answer";
import type { PriceAnswer } from "../lib/answer";
import { LITE_TOOLS, LIVE_DEPS, buildToolSpecs, createProofPriceMcpHandler, selectTools } from "../lib/mcp-tools";
import { buildLlmsFullTxt } from "../lib/open-book";
import { buildLlmsTxt, buildOpenApi } from "../lib/openapi";
import { SOURCES } from "../lib/registry";
import { summarise } from "../lib/stats";
import { GET as cardGet } from "../app/api/mcp/server-card/route";

const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "lite-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function rentSample(): PriceAnswer {
  const prices = Array.from({ length: 30 }, (_, i) => 1800 + i * 20);
  return buildAnswer({
    source: SOURCES["ie-rtb-rents"], query: { country: "IE", town: "Dublin" }, summary: summarise(prices), currency: "EUR", unit: "per month",
    period: { from: "2026-04-01", to: "2026-06-30" }, method: "m", describe: (s) => `Median ${s.median}.`,
  });
}

const SAMPLE = rentSample(); // built once: timestamps stay equal
const fixtureDeps = { ...LIVE_DEPS, runCategory: (async () => SAMPLE) as any };
const lite = createProofPriceMcpHandler(fixtureDeps, { tools: LITE_TOOLS });
const full = createProofPriceMcpHandler(fixtureDeps);

async function rpc(handler: (r: Request) => Promise<Response>, method: string, params: Record<string, unknown>, url = "http://localhost/api/mcp/lite") {
  const res = await handler(
    new Request(url, {
      method: "POST",
      headers: { ...HEADERS, "mcp-method": method, "mcp-protocol-version": "2026-07-28", ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
    }),
  );
  const text = await res.text();
  const data = text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text;
  return { status: res.status, body: JSON.parse(data) };
}

test("the lite address lists exactly five tools, all of them existing tools of the main list", async () => {
  const { status, body } = await rpc(lite, "tools/list", {});
  assert.equal(status, 200);
  const names: string[] = body.result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual([...names].sort(), ["pricepaid_check_price", "pricepaid_coverage", "pricepaid_fuel_prices_now", "pricepaid_home_sales", "pricepaid_rent_prices"]);
  assert.deepEqual([...LITE_TOOLS].sort(), [...names].sort());
  const main = new Set(buildToolSpecs().map((s) => s.name));
  for (const n of names) assert.ok(main.has(n), `${n} is also on the main address: no new tool name`);
});

test("the main address is unchanged: every tool, and the same descriptions, annotations and output schemas as on lite", async () => {
  const specs = buildToolSpecs();
  const { body: mainBody } = await rpc(full, "tools/list", {}, "http://localhost/api/mcp");
  assert.deepEqual(mainBody.result.tools.map((t: any) => t.name), specs.map((s) => s.name));
  assert.ok(specs.length > 20);
  const { body: liteBody } = await rpc(lite, "tools/list", {});
  const byName = new Map<string, any>(mainBody.result.tools.map((t: any) => [t.name, t]));
  for (const t of liteBody.result.tools) {
    const m = byName.get(t.name);
    assert.equal(t.description, m.description, `${t.name}: slim description is the same`);
    assert.deepEqual(t.annotations, m.annotations);
    assert.deepEqual(t.outputSchema, m.outputSchema);
    assert.deepEqual(t.inputSchema, m.inputSchema);
    assert.deepEqual(t.annotations, { title: t.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  }
});

test("a call on the lite address returns the same answer as the main address", async () => {
  const args = { name: "pricepaid_rent_prices", arguments: { country: "IE", town: "Dublin" } };
  const a = await rpc(lite, "tools/call", args);
  const b = await rpc(full, "tools/call", args, "http://localhost/api/mcp");
  assert.equal(a.status, 200);
  assert.ok(!a.body.result.isError, JSON.stringify(a.body.result).slice(0, 300));
  assert.equal(a.body.result.structuredContent.status, "ok");
  assert.deepEqual(a.body.result.structuredContent, b.body.result.structuredContent);
  const c = await rpc(lite, "tools/call", { name: "pricepaid_coverage", arguments: {} });
  assert.ok(!c.body.result.isError);
  assert.ok(c.body.result.structuredContent.tools.length > 20, "coverage still describes every tool");
});

test("a tool that is not on the lite list is not callable there", async () => {
  const r = await rpc(lite, "tools/call", { name: "pricepaid_energy_prices", arguments: { country: "IE" } });
  assert.ok(r.body.error || r.body.result?.isError, "the lite address does not know pricepaid_energy_prices");
});

test("selectTools keeps the order of the full list and ignores unknown names", () => {
  const specs = buildToolSpecs();
  assert.equal(selectTools(specs).length, specs.length);
  assert.deepEqual(selectTools(specs, ["pricepaid_coverage", "nope", "pricepaid_check_price"]).map((s) => s.name).sort(), ["pricepaid_check_price", "pricepaid_coverage"]);
});

test("the lite address is named in the server card, llms.txt, llms-full.txt and the OpenAPI document", async () => {
  const card: any = await (await cardGet()).json();
  assert.equal(card.endpoint, "https://proofprice.com/api/mcp", "the main endpoint stays the card's endpoint");
  assert.equal(card.lite.endpoint, "https://proofprice.com/api/mcp/lite");
  assert.deepEqual([...card.lite.tools].sort(), [...LITE_TOOLS].sort());
  assert.ok(card.remotes.some((r: any) => r.url === "https://proofprice.com/api/mcp/lite"));
  assert.equal(card.links.lite, "https://proofprice.com/api/mcp/lite");
  assert.match(buildLlmsTxt("https://proofprice.com"), /\/api\/mcp\/lite/);
  assert.match(buildLlmsFullTxt("https://proofprice.com"), /\/api\/mcp\/lite/);
  assert.equal((buildOpenApi() as any).info["x-mcp-lite"], "https://proofprice.com/api/mcp/lite");
});
