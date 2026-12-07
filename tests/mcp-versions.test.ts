// MCP protocol readiness (Dec 2026): /api/mcp answers a client speaking any protocol version the installed SDK supports, from 2024-10-07
// up to the 2026-07-28 stateless revision, and the tools/list cache hint (ttlMs, cacheScope) is set for 2026 clients only.
// Installed: @modelcontextprotocol/server 2.3.1 (+ core 2.3.1), mcp-handler 2.3.0. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PROOFPRICE_LIBRARY_DIR = mkdtempSync(path.join(tmpdir(), "pp-mcpver-"));
delete process.env.BLOB_STORE_ID;
delete process.env.BLOB_READ_WRITE_TOKEN;

import { createProofPriceMcpHandler, TOOL_LIST_CACHE_MS } from "../lib/mcp-tools";
import { MCP_PROTOCOL_VERSIONS } from "../lib/open-book";

const handler = createProofPriceMcpHandler();
const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const META_2026 = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "version-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function rpc(method: string, params: Record<string, unknown>, extra: Record<string, string> = {}) {
  const res = await handler(
    new Request("http://localhost/api/mcp", { method: "POST", headers: { ...HEADERS, ...extra }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
  );
  const text = await res.text();
  const data = text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text;
  return { status: res.status, body: JSON.parse(data) };
}

const OLD_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

test("every older protocol version: initialize then tools/list works and the list is the same", async () => {
  let names: string[] | undefined;
  for (const v of OLD_VERSIONS) {
    const init = await rpc("initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "old-client", version: "1" } });
    assert.equal(init.status, 200, `initialize ${v}`);
    assert.equal(init.body.result.protocolVersion, v, `the server echoes ${v}`);
    assert.equal(init.body.result.serverInfo.name, "proofprice");
    assert.equal(init.body.result.capabilities.tools.listChanged, false);
    const list = await rpc("tools/list", {}, { "mcp-protocol-version": v });
    assert.equal(list.status, 200, `tools/list ${v}`);
    const got = list.body.result.tools.map((t: { name: string }) => t.name);
    assert.ok(got.includes("pricepaid_coverage") && got.includes("pricepaid_check_price"), `core tools listed for ${v}`);
    assert.deepEqual(list.body.result.tools.find((t: any) => t.name === "pricepaid_coverage").annotations.readOnlyHint, true);
    // The cache fields belong to the 2026-07-28 revision only: an older client's result carries none.
    assert.equal(list.body.result.ttlMs, undefined, `no ttlMs for ${v}`);
    assert.equal(list.body.result.cacheScope, undefined, `no cacheScope for ${v}`);
    if (names) assert.deepEqual(got, names, `same tool list for ${v}`);
    names = got;
  }
});

test("an unknown future protocol version is answered with a version this server supports, not an error", async () => {
  const init = await rpc("initialize", { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "future", version: "1" } });
  assert.equal(init.status, 200);
  assert.ok(OLD_VERSIONS.includes(init.body.result.protocolVersion), `got ${init.body.result.protocolVersion}`);
});

test("2026-07-28: tools/list carries the one-day cache hint, public, and the same tools as older versions", async () => {
  const old = await rpc("tools/list", {}, { "mcp-protocol-version": "2025-11-25" });
  const modern = await rpc("tools/list", { _meta: META_2026 }, { "mcp-method": "tools/list", "mcp-protocol-version": "2026-07-28" });
  assert.equal(modern.status, 200);
  assert.equal(modern.body.result.resultType, "complete");
  assert.equal(modern.body.result.ttlMs, TOOL_LIST_CACHE_MS);
  assert.equal(modern.body.result.ttlMs, 86_400_000);
  assert.equal(modern.body.result.cacheScope, "public");
  assert.deepEqual(
    modern.body.result.tools.map((t: { name: string }) => t.name),
    old.body.result.tools.map((t: { name: string }) => t.name),
  );
});

test("2026-07-28: server/discover carries the same cache hint and lists the versions we answer", async () => {
  const { status, body } = await rpc("server/discover", { _meta: META_2026 }, { "mcp-method": "server/discover", "mcp-protocol-version": "2026-07-28" });
  assert.equal(status, 200);
  assert.equal(body.result.ttlMs, TOOL_LIST_CACHE_MS);
  assert.equal(body.result.cacheScope, "public");
  // server/discover answers for the stateless era only; 2025-era clients connect with initialize (tested above).
  assert.ok(body.result.supportedVersions.includes("2026-07-28"));
});

test("the versions advertised on the Server Card are all ones this server really answers", async () => {
  const { body } = await rpc("server/discover", { _meta: META_2026 }, { "mcp-method": "server/discover", "mcp-protocol-version": "2026-07-28" });
  for (const v of MCP_PROTOCOL_VERSIONS) {
    if (body.result.supportedVersions.includes(v)) continue;
    const init = await rpc("initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "card-check", version: "1" } });
    assert.equal(init.body.result.protocolVersion, v, `card says ${v}, server does not answer it`);
  }
});
