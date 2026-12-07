// The ProofPrice agent skill: the served text equals the file in docs/, uses the Agent Skills front matter, names only tools that
// exist, never calls a price "fair" or "guaranteed", and is linked from llms.txt, llms-full.txt and the public paths.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SKILL_MD, SKILL_PATH } from "../lib/skill";
import { buildToolSpecs } from "../lib/mcp-tools";
import { buildLlmsTxt } from "../lib/openapi";
import { buildLlmsFullTxt, PUBLIC_PATHS } from "../lib/open-book";
import { GET } from "../app/skills/proofprice/SKILL.md/route";

test("served skill equals docs/skill/proofprice/SKILL.md", () => {
  assert.equal(SKILL_MD, readFileSync("docs/skill/proofprice/SKILL.md", "utf8"));
});

test("front matter has name and description in the Agent Skills format", () => {
  const m = SKILL_MD.match(/^---\nname: proofprice\ndescription: (.+)\n---\n/);
  assert.ok(m, "front matter");
  assert.ok(m![1].length < 1024);
});

test("every pricepaid_ tool named in the skill exists", () => {
  const real = new Set(buildToolSpecs().map((s) => s.name));
  const named = SKILL_MD.match(/pricepaid_[a-z_]+/g) ?? [];
  assert.ok(named.length > 5);
  for (const n of named) assert.ok(real.has(n), `unknown tool ${n}`);
});

test("wording: no fair, guaranteed or verified price; covers the guard pattern and hand-back", () => {
  assert.doesNotMatch(SKILL_MD.replace(/never[^.]*"fair"[^.]*"guaranteed"/i, ""), /\bfair price|guaranteed price|verified price/i);
  assert.match(SKILL_MD, /guard=true/);
  assert.match(SKILL_MD, /Hand back to the human/);
  assert.match(SKILL_MD, /X-ProofPrice-Proof/);
  assert.match(SKILL_MD, /api\/v1\/proofs\/verify/);
});

test("linked from llms.txt, llms-full.txt and the public paths; route serves markdown", async () => {
  const url = `https://proofprice.com${SKILL_PATH}`;
  assert.ok(buildLlmsTxt("https://proofprice.com").includes(url));
  assert.ok(buildLlmsFullTxt("https://proofprice.com").includes(url));
  assert.ok(PUBLIC_PATHS.includes(SKILL_PATH));
  const res = await GET();
  assert.match(res.headers.get("content-type") ?? "", /text\/markdown/);
  assert.equal(await res.text(), SKILL_MD);
});
