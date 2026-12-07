// The Server Card at /api/mcp/server-card: identity, endpoint, transport, auth, a one-line summary of every tool, links, support, icon.
// Also that the card is listed where discovery links live (llms.txt, llms-full.txt, openapi.json, sitemap paths). No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PROOFPRICE_LIBRARY_DIR = mkdtempSync(path.join(tmpdir(), "pp-card-"));
delete process.env.BLOB_STORE_ID;
delete process.env.BLOB_READ_WRITE_TOKEN;

import { GET, OPTIONS } from "../app/api/mcp/server-card/route";
import { buildToolSpecs } from "../lib/mcp-tools";
import { firstSentence, CARD_ICON_PATH } from "../lib/mcp-card";
import { buildLlmsFullTxt, PUBLIC_PATHS, MCP_PROTOCOL_VERSIONS } from "../lib/open-book";
import { buildLlmsTxt, buildOpenApi } from "../lib/openapi";
import { SERVICE_VERSION } from "../lib/site/constants";

test("the card names the service, the endpoint, transport, no auth, support and the version", async () => {
  const res = await GET();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const card: any = await res.json();
  assert.equal(card.name, "ProofPrice");
  assert.equal(card.identifier, "com.proofprice/pricepaid");
  assert.equal(card.version, SERVICE_VERSION);
  assert.ok(card.description.length > 40);
  assert.equal(card.endpoint, "https://proofprice.com/api/mcp");
  assert.equal(card.transport, "streamable-http");
  assert.equal(card.auth, "none");
  assert.deepEqual(card.remotes[0], { type: "streamable-http", url: card.endpoint, supportedProtocolVersions: MCP_PROTOCOL_VERSIONS, authentication: { type: "none" } });
  assert.equal(card.support.email, "hello@proofprice.com");
  assert.equal(card.links.connect, "https://proofprice.com/connect");
  assert.equal(card.links.privacy, "https://proofprice.com/privacy");
  assert.ok(!/key|secret|token/i.test(JSON.stringify(card).replace(/"auth":"none"/, "")), "no secret-looking words");
  assert.equal((await OPTIONS()).status, 204);
});

test("the card lists every tool the server lists, each with a one-line summary taken from its description", async () => {
  const card: any = await (await GET()).json();
  const specs = buildToolSpecs();
  assert.deepEqual(card.tools.map((t: any) => t.name), specs.map((s) => s.name));
  for (const t of card.tools) {
    assert.ok(t.title && t.summary, t.name);
    assert.ok(t.summary.length <= 160, `${t.name} summary is short`);
  }
  const rent = card.tools.find((t: any) => t.name === "pricepaid_rent_prices");
  assert.match(rent.summary, /^Rents tenants actually pay/);
});

test("the icon is a PNG under 10 KB that exists in public/ and is named on the card", async () => {
  const card: any = await (await GET()).json();
  assert.equal(card.icons[0].src, `https://proofprice.com${CARD_ICON_PATH}`);
  assert.equal(card.icons[0].mimeType, "image/png");
  const file = path.join(process.cwd(), "public", CARD_ICON_PATH);
  assert.ok(statSync(file).size < 10 * 1024, "icon below 10 KB");
  assert.deepEqual([...readFileSync(file).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "PNG signature");
});

test("firstSentence cuts at the first full stop and never runs long", () => {
  assert.equal(firstSentence("Rents tenants pay. More text here."), "Rents tenants pay.");
  assert.ok(firstSentence("x".repeat(400)).length <= 160);
});

test("the card is linked from llms.txt, llms-full.txt, openapi.json and the public paths", () => {
  assert.match(buildLlmsTxt("https://proofprice.com"), /https:\/\/proofprice\.com\/api\/mcp\/server-card/);
  assert.match(buildLlmsFullTxt("https://proofprice.com"), /https:\/\/proofprice\.com\/api\/mcp\/server-card/);
  assert.equal((buildOpenApi("https://proofprice.com") as any).info["x-mcp-server-card"], "https://proofprice.com/api/mcp/server-card");
  assert.ok(PUBLIC_PATHS.includes("/api/mcp/server-card"));
});

test("no ai-catalog file is served (not part of this work)", () => {
  assert.throws(() => statSync(path.join(process.cwd(), "public", ".well-known", "ai-catalog.json")));
});
