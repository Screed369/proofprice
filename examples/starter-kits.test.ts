// The developer starter kits: each example folder exists, points at our lite MCP address, asks the check with a plain sentence and
// guard=true, names itself in a way our own usage meter counts as an outside app, and says the user's own model key is needed.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MCP_LITE_URL } from "../lib/site/constants";
import { isOutsideApp, isOwnClient } from "../lib/usage";

const ROOT = join(import.meta.dirname, "..");
const KITS = [
  { dir: "vercel-ai-sdk", main: "index.ts", name: "example-proofprice-vercel-ai-sdk" },
  { dir: "openai-agents", main: "main.py", name: "example-proofprice-openai-agents" },
  { dir: "langchain", main: "main.py", name: "example-proofprice-langchain" },
  { dir: "llamaindex", main: "main.py", name: "example-proofprice-llamaindex" },
  { dir: "claude-agent-sdk", main: "main.py", name: "example-proofprice-claude-agent-sdk" },
];
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("the lite address the examples use is the one the site serves", () => {
  assert.equal(MCP_LITE_URL, "https://proofprice.com/api/mcp/lite");
});

for (const kit of KITS) {
  test(`examples/${kit.dir}: files exist and point at the lite MCP address`, () => {
    for (const f of [kit.main, "README.md"]) assert.ok(existsSync(join(ROOT, "examples", kit.dir, f)), `${kit.dir}/${f} is missing`);
    const code = read(`examples/${kit.dir}/${kit.main}`);
    assert.ok(code.includes(MCP_LITE_URL), `${kit.dir} must use ${MCP_LITE_URL}`);
    assert.ok(code.includes("pricepaid_check_price"), `${kit.dir} must call pricepaid_check_price`);
    assert.match(code, /question/, `${kit.dir} must ask with a plain sentence (question)`);
    assert.match(code, /guard=true/, `${kit.dir} must ask for guard=true`);
    assert.match(code, /price_guard/, `${kit.dir} must print the ceiling`);
    assert.match(code, /proofprice\/proof/, `${kit.dir} must print the proof link`);
    assert.ok(code.includes(kit.name), `${kit.dir} must name itself ${kit.name}`);
  });

  test(`examples/${kit.dir}: the README is a quickstart that says the user's own model key is needed`, () => {
    const readme = read(`examples/${kit.dir}/README.md`);
    assert.match(readme, /2-minute quickstart/);
    assert.match(readme, /your own .*key/i);
    assert.match(readme, /needs no key/);
    assert.ok(readme.includes(MCP_LITE_URL));
  });

  test(`examples/${kit.dir}: its name is counted as an outside app, not as our own traffic`, () => {
    // "proofprice-..." names are skipped by the usage meter as our own callers, which would hide real developers who run the examples.
    assert.equal(isOwnClient(kit.name), false);
    assert.equal(isOutsideApp(kit.name), true);
  });
}

test("the Python examples list their requirements and the TypeScript one its package.json", () => {
  for (const d of ["openai-agents", "langchain", "llamaindex", "claude-agent-sdk"]) assert.ok(existsSync(join(ROOT, "examples", d, "requirements.txt")), `${d}/requirements.txt`);
  const pkg = JSON.parse(read("examples/vercel-ai-sdk/package.json"));
  assert.ok(pkg.dependencies.ai && pkg.dependencies["@ai-sdk/mcp"]);
});
