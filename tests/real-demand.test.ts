// The real-demand meter (lib/usage.ts, real_demand in GET /api/v1/usage): who outside uses ProofPrice, through which address, with which
// options. No network. Checks the classification (our own callers, probes and crawlers are left out), the counts per address, the
// option and proof counters, the referrers, and that nothing about a caller is written.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  BLOB_PREFIX, checkDemandKinds, flushUsage, isOutsideApp, memoryStore, pendingUsage, recordDemand, recordUsage, referrerHost, resetUsage, setUsageStore,
  summariseUsage, usageReport, visitorOf,
} from "../lib/usage";
import type { UsageFile, UsageRow } from "../lib/usage";
import { countProofPageView } from "../lib/usage-pages";
import { withInitializeCount } from "../lib/mcp-tools";

const ON = { BLOB_READ_WRITE_TOKEN: "test-token-not-real" };
const NOW = new Date("2026-12-10T12:00:00Z");
const IP = "198.51.100.23";
const UA = "AgentFramework/9.1 (very-unique-fingerprint)";
const req = (ip = IP, ua = UA) => new Request("https://proofprice.com/api/v1/check", { headers: { "x-forwarded-for": `${ip}, 10.0.0.1`, "user-agent": ua } });

let mem = memoryStore();
beforeEach(() => {
  resetUsage(NOW.getTime());
  mem = memoryStore();
  setUsageStore(mem);
});

const row = (day: string, tool: string, client: string, key = "", count = 1): UsageRow => ({ day, tool, country: "", key, status: "ok", client, count });

test("who counts as an outside app: not our own callers, smoke tests, monitors, the librarian, directory probes or crawlers", () => {
  for (const n of ["claude-ai", "cursor", "my-agent", "chatgpt", "langchain-mcp-adapters", "openai-mcp"]) assert.equal(isOutsideApp(n), true, n);
  for (const n of [
    "", "proofprice-smoke", "proofprice-check", "proofprice-monitor", "proofprice-anything", "smoke-test", "librarian", "proofprice-librarian", "uptime-monitor", "glama",
    "smithery-probe", "mcpindex-trust", "wellknown-prober", "web-crawler", "mcp-health-check", "reliability-bureau-spike", "factanker-probe",
  ]) assert.equal(isOutsideApp(n), false, n || "(no name)");
});

test("which options a check call used: guard, basket and question, in any spelling the check itself accepts", () => {
  assert.deepEqual(checkDemandKinds({ guard: true }), ["guard"]);
  assert.deepEqual(checkDemandKinds({ guard: "true" }), ["guard"]);
  assert.deepEqual(checkDemandKinds({ guard: "1", items: "[{}]", question: "Is it fair?" }), ["guard", "basket", "question"]);
  assert.deepEqual(checkDemandKinds({ guard: false }), []);
  assert.deepEqual(checkDemandKinds({ guard: "false", items: "", question: "  " }), []);
  assert.deepEqual(checkDemandKinds({ items: [{ a: 1 }] }), ["basket"]);
  assert.deepEqual(checkDemandKinds({ category: "rent" }), []);
});

test("a referrer keeps its host name only; our own site, bare addresses and odd values are dropped", () => {
  assert.equal(referrerHost("https://www.Example.com/some/path?token=secret#frag"), "example.com");
  assert.equal(referrerHost("http://news.ycombinator.com/item?id=1"), "news.ycombinator.com");
  for (const v of ["", undefined, null, "not a url", "ftp://example.com/x", "https://proofprice.com/trust", "https://www.proofprice.com/", "https://app.proofprice.com/x", "http://localhost:3000/", "https://203.0.113.9/x", "javascript:alert(1)"]) {
    assert.equal(referrerHost(v), "", String(v));
  }
});

test("demand rows are not questions: they stay out of every other total and out of the sessions", () => {
  recordDemand("guard", { address: "mcp", client: "claude-ai", visitor: visitorOf(req()) }, NOW, ON);
  recordDemand("proof_verify_api", { address: "rest", visitor: visitorOf(req()) }, NOW, ON);
  assert.deepEqual(pendingUsage().map((r) => [r.tool, r.key, r.client, r.count]).sort(), [["demand:guard", "mcp", "claude-ai", 1], ["demand:proof_verify_api", "rest", "", 1]]);
  const files = [{ rows: pendingUsage() }];
  const r = summariseUsage(files, NOW);
  assert.equal(r.real_questions, 0);
  assert.equal(r.total_questions, 0);
  assert.equal(r.by_tool!.length, 0);
  assert.deepEqual(r.by_status, {});
  assert.deepEqual(r.clients!.other_apps, []);
  assert.equal(r.real_demand!.last_7_days.check_price_guard_calls, 1);
  assert.equal(r.real_demand!.last_7_days.proof_verifications.api, 1);
});

test("our own checks, probes, crawlers and internal apps are never tallied as demand", () => {
  const probe = visitorOf(req("192.0.2.1", "Glama-Probe/1.0"));
  const bot = visitorOf(req("192.0.2.2", "Mozilla/5.0 (compatible; GPTBot/1.2)"));
  const human = visitorOf(req());
  assert.equal(probe?.probe, true);
  assert.equal(bot?.crawler, true);
  recordDemand("guard", { address: "rest", visitor: probe }, NOW, ON);
  recordDemand("question", { address: "rest", visitor: bot }, NOW, ON);
  recordDemand("basket", { address: "rest", own: true, visitor: human }, NOW, ON);
  recordDemand("guard", { address: "mcp", client: "proofprice-smoke", visitor: human }, NOW, ON);
  recordDemand("guard", { address: "mcp", client: "uptime-monitor", visitor: human }, NOW, ON);
  recordDemand("guard", { address: "mcp", client: "librarian", visitor: human }, NOW, ON);
  assert.deepEqual(pendingUsage(), []);
  recordDemand("guard", { address: "lite", client: "cursor", visitor: human }, NOW, ON);
  assert.equal(pendingUsage().length, 1);
  // switched off: nothing at all
  resetUsage(NOW.getTime());
  recordDemand("guard", { address: "mcp", visitor: human }, NOW, {});
  assert.deepEqual(pendingUsage(), []);
  // rows written some other way by an internal app are left out of the totals as well
  const r = summariseUsage([{ rows: [row("2026-12-10", "demand:guard", "proofprice-smoke", "mcp", 4), row("2026-12-10", "demand:guard", "claude-ai", "mcp", 2)] }], NOW);
  assert.equal(r.real_demand!.last_7_days.check_price_guard_calls, 2);
});

test("windows: the last 7 and 30 days, named apps counted once each, option and proof counters, top referrers", () => {
  const rows: UsageRow[] = [
    // apps: handshake rows and question rows with a client
    row("2026-12-10", "mcp_initialize", "claude-ai", "", 5),
    row("2026-12-09", "mcp_initialize", "cursor", "", 2),
    row("2026-12-05", "mcp_initialize", "my-agent", "", 1),
    row("2026-12-01", "mcp_initialize", "old-agent", "", 1), // inside 30 days, outside 7
    row("2026-12-10", "mcp_initialize", "glama", "", 9), // directory probe
    row("2026-12-10", "mcp_initialize", "proofprice-smoke", "", 9),
    row("2026-12-10", "mcp_initialize", "web-crawler", "", 9),
    row("2026-12-10", "mcp_initialize", "librarian", "", 9),
    row("2026-11-05", "mcp_initialize", "ancient-agent", "", 1), // outside 30 days
    // options
    row("2026-12-10", "demand:guard", "claude-ai", "mcp", 3),
    row("2026-12-08", "demand:guard", "", "rest", 2),
    row("2026-11-25", "demand:guard", "", "rest", 4), // 30 days only
    row("2026-12-10", "demand:basket", "", "lite", 2),
    row("2026-12-10", "demand:question", "cursor", "lite", 6),
    row("2026-12-02", "demand:question", "", "rest", 1), // 30 days only
    // proofs
    row("2026-12-10", "demand:proof_verify_api", "", "rest", 7),
    row("2026-12-09", "demand:proof_page", "", "rest", 3),
    row("2026-11-30", "demand:proof_page", "", "rest", 5),
    // referrers
    row("2026-12-10", "demand:referrer", "", "news.ycombinator.com", 4),
    row("2026-12-09", "demand:referrer", "", "github.com", 2),
    row("2026-12-09", "demand:referrer", "", "news.ycombinator.com", 1),
    row("2026-11-28", "demand:referrer", "", "example.org", 9),
  ];
  const r = summariseUsage([{ rows }], NOW, 30).real_demand!;
  const w7 = r.last_7_days;
  const w30 = r.last_30_days;
  assert.deepEqual([w7.from, w7.to], ["2026-12-04", "2026-12-10"]);
  assert.deepEqual([w30.from, w30.to], ["2026-11-11", "2026-12-10"]);
  assert.equal(w7.named_apps, 3);
  assert.deepEqual(w7.named_app_names, ["claude-ai", "cursor", "my-agent"]);
  assert.equal(w30.named_apps, 4);
  assert.deepEqual(w30.named_app_names, ["claude-ai", "cursor", "my-agent", "old-agent"]);
  assert.deepEqual([w7.check_price_guard_calls, w30.check_price_guard_calls], [5, 9]);
  assert.deepEqual([w7.basket_calls, w30.basket_calls], [2, 2]);
  assert.deepEqual([w7.question_calls, w30.question_calls], [6, 7]);
  assert.deepEqual(w7.proof_verifications, { api: 7, page: 3, total: 10 });
  assert.deepEqual(w30.proof_verifications, { api: 7, page: 8, total: 15 });
  assert.deepEqual(w7.top_referrers, [{ host: "news.ycombinator.com", views: 5 }, { host: "github.com", views: 2 }]);
  assert.deepEqual(w30.top_referrers.map((x) => x.host), ["example.org", "news.ycombinator.com", "github.com"]);
  assert.match(r.note, /Page views are metered only on \/p\/<proof> pages/);
});

test("sessions per address: real apps only, one count per visitor per address per day; the lite address is its own", async () => {
  const saved = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token-not-real";
  try {
    const ask = (handler: (r: Request) => Promise<Response>, ip: string, ua: string, name?: string) =>
      handler(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip, "user-agent": ua },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x", arguments: {}, ...(name ? { _meta: { "io.modelcontextprotocol/clientInfo": { name } } } : {}) } }),
        }),
      );
    const inner = async () => {
      // a stand-in for the MCP handler: one tool call counted the way guarded() counts it, after the request body has been read
      await new Promise((r) => setTimeout(r, 15));
      recordUsage({ tool: "pricepaid_check_price", country: "IE", key: "dublin", status: "ok" }, NOW, ON);
      return new Response("{}");
    };
    const main = withInitializeCount(inner, ON, "mcp");
    const lite = withInitializeCount(inner, ON, "lite");
    await ask(main, "192.0.2.10", "agent-a", "cursor");
    await ask(main, "192.0.2.10", "agent-a", "cursor"); // same visitor again: still one session
    await ask(lite, "192.0.2.10", "agent-a", "cursor"); // the same visitor on the lite address: one more, on that address
    await ask(lite, "192.0.2.11", "agent-b", "claude-ai");
    await ask(lite, "192.0.2.12", "Glama-Probe/1.0"); // probe: not a real app
    await ask(lite, "192.0.2.13", "Mozilla/5.0 (compatible; GPTBot/1.2)"); // crawler
    await ask(withInitializeCount(inner, ON, "lite"), "192.0.2.14", "agent-c", "proofprice-smoke"); // our own check: not counted at all
    await new Promise((r) => setTimeout(r, 60));
    // REST callers record with the visitor given and no MCP context
    recordUsage({ tool: "pricepaid_rent_prices", country: "IE", key: "", status: "ok", visitor: visitorOf(req("192.0.2.20", "agent-d")) }, NOW, ON);
    await flushUsage(NOW, ON);
    const report = await usageReport(new Date(NOW.getTime() + 1000), ON, mem);
    const w = report.real_demand!.last_7_days;
    assert.deepEqual(w.sessions_by_address, { mcp: 1, lite: 2, rest: 1 });
    assert.ok(w.named_apps >= 2 && w.named_app_names.includes("cursor") && w.named_app_names.includes("claude-ai"), JSON.stringify(w.named_app_names));
    assert.ok(!w.named_app_names.includes("proofprice-smoke"));
    // nothing about a caller is written
    const written = mem.writes.map((x) => x.pathname + "\n" + x.body).join("\n");
    for (const secret of ["192.0.2.", "agent-a", "agent-d", "Glama-Probe", "GPTBot", "very-unique-fingerprint"]) assert.ok(!written.includes(secret), `${secret} must not be written`);
  } finally {
    if (saved === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = saved;
  }
});

test("a proof page view counts once and keeps only the referring host name; probes and our own checks are skipped", async () => {
  process.env.BLOB_READ_WRITE_TOKEN = "test-token-not-real";
  try {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
    countProofPageView(h({ "user-agent": UA, "x-forwarded-for": IP, referer: "https://www.reddit.com/r/x/comments/1/abc?utm=1" }), ON);
    countProofPageView(h({ "user-agent": UA, "x-forwarded-for": IP }), ON); // no referrer
    countProofPageView(h({ "user-agent": "Glama-Probe/1.0", "x-forwarded-for": "192.0.2.5", referer: "https://glama.ai/x" }), ON); // probe
    countProofPageView(h({ "user-agent": "proofprice-smoke/1.0", "x-forwarded-for": "192.0.2.6", referer: "https://example.net/" }), ON); // our own
    countProofPageView(h({ "user-agent": UA, "x-forwarded-for": IP, referer: "https://proofprice.com/proofs" }), ON); // our own site
    const rows = pendingUsage();
    assert.deepEqual(rows.map((r) => [r.tool, r.key, r.count]).sort(), [["demand:proof_page", "rest", 3], ["demand:referrer", "reddit.com", 1]]);
    await flushUsage(NOW, ON);
    const written = [...mem.files.values()].join("\n");
    assert.ok(!written.includes("comments/1") && !written.includes("utm=1") && !written.includes(IP) && !written.includes("very-unique-fingerprint"));
    const file = JSON.parse([...mem.files.entries()].find(([p]) => p.startsWith(BLOB_PREFIX))![1]) as UsageFile;
    assert.ok(file.rows.every((r) => !r.tool.startsWith("demand:") || r.status === "ok"));
  } finally {
    delete process.env.BLOB_READ_WRITE_TOKEN;
  }
});

test("the report always carries real_demand, with zeros before anything is counted", async () => {
  const r = await usageReport(NOW, ON, mem);
  assert.equal(r.enabled, true);
  const d = r.real_demand!;
  assert.equal(d.last_7_days.named_apps, 0);
  assert.deepEqual(d.last_7_days.sessions_by_address, { mcp: 0, lite: 0, rest: 0 });
  assert.deepEqual(d.last_30_days.proof_verifications, { api: 0, page: 0, total: 0 });
  assert.deepEqual(d.last_30_days.top_referrers, []);
  assert.match(r.fields!.real_demand, /last 7 and 30 days/);
});
