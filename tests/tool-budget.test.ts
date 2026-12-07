// Tool budget (Dec 2026, directory review): the tool list is read in full by an agent before it asks anything, so each tool stays small and
// reads like a plain description, not an instruction. scripts/tool-budget.ts prints the table. Estimate = characters / 4.
import test from "node:test";
import assert from "node:assert/strict";
import { buildToolSpecs } from "../lib/mcp-tools";
import { measureTools, CHARS_PER_TOKEN, TOOL_TARGET_TOKENS } from "../scripts/tool-budget";

// Measured 7 Dec 2026: 36850 estimated tokens before the rewrite, about 18700 after. Per-tool target about 800, hard limit 1000.
const TOTAL_LIMIT = 21_000;
const TOOL_LIMIT = 1_000;

test("the estimate is characters / 4 and the script counts every tool", () => {
  const specs = buildToolSpecs();
  const { rows, total } = measureTools(specs);
  assert.equal(CHARS_PER_TOKEN, 4);
  assert.equal(rows.length, specs.length);
  const first: any = specs[0].config;
  assert.ok(rows[0].tokens > 0 && rows[0].descriptionChars === first.description.length);
  assert.equal(total, rows.reduce((a, r) => a + r.tokens, 0));
});

test("no tool is far over the per-tool target and the total stays low", () => {
  const { rows, total } = measureTools();
  for (const r of rows) assert.ok(r.tokens <= TOOL_LIMIT, `${r.name} is about ${r.tokens} tokens (target ${TOOL_TARGET_TOKENS}, limit ${TOOL_LIMIT}): shorten its description or parameter notes`);
  assert.ok(total <= TOTAL_LIMIT, `tool list is about ${total} tokens (limit ${TOTAL_LIMIT})`);
});

test("descriptions start with what the tool is and give no instructions to the model", () => {
  for (const s of buildToolSpecs()) {
    const d: string = (s.config as any).description;
    assert.doesNotMatch(d, /^(Use this|You must|Always|Call this|Give the)/i, `${s.name} starts like an instruction`);
    assert.doesNotMatch(d, /\b(you must|must always|always call|call this first|do not forget)\b/i, `${s.name} instructs the model`);
  }
});

test("every category tool describes itself with the price type honestly: no asking price is called paid", () => {
  for (const s of buildToolSpecs()) {
    const d: string = (s.config as any).description;
    if (/asking (price|rent)/i.test(d)) assert.match(d, /\bNot for\b[^.]*asking|not asking/i, `${s.name} mentions asking prices only to exclude them`);
  }
});
