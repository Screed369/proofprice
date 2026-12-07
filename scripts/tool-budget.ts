// Tool budget: how many tokens the MCP tool list costs an agent that reads it before asking anything.
// Builds the tool specs exactly as the MCP server does (buildToolSpecs, lib/mcp-tools.ts) and prints, per tool, an ESTIMATE of the tokens
// for title + description + input schema, with the output schema shown beside it. The estimate is characters / 4, nothing more exact.
//
//   npx tsx scripts/tool-budget.ts          table + totals
//   npx tsx scripts/tool-budget.ts --json   the same as JSON (used by tests/tool-budget.test.ts)

import { z } from "zod";
import { buildToolSpecs } from "../lib/mcp-tools";

/** Characters per token for the estimate. Stated in the output so nobody mistakes it for a tokenizer count. */
export const CHARS_PER_TOKEN = 4;
/** The per-tool target (title + description + input schema), in estimated tokens. */
export const TOOL_TARGET_TOKENS = 800;

export interface BudgetRow {
  name: string;
  /** name + title + description characters */
  textChars: number;
  descriptionChars: number;
  inputChars: number;
  outputChars: number;
  /** estimated tokens: title + description + input schema (what the per-tool target is about) */
  tokens: number;
  /** estimated tokens of the output schema, listed beside (tools/list sends it too) */
  outputTokens: number;
}

const est = (chars: number) => Math.round(chars / CHARS_PER_TOKEN);

export function measureTools(specs = buildToolSpecs()): { rows: BudgetRow[]; total: number; outputTotal: number } {
  const rows = specs.map((s) => {
    const c: any = s.config;
    const input = JSON.stringify(z.toJSONSchema(c.inputSchema, { io: "input" }));
    const output = JSON.stringify(z.toJSONSchema(c.outputSchema, { io: "output", unrepresentable: "any" }));
    const textChars = s.name.length + c.title.length + c.description.length;
    return {
      name: s.name,
      textChars,
      descriptionChars: c.description.length,
      inputChars: input.length,
      outputChars: output.length,
      tokens: est(textChars + input.length),
      outputTokens: est(output.length),
    };
  });
  return { rows, total: rows.reduce((a, r) => a + r.tokens, 0), outputTotal: rows.reduce((a, r) => a + r.outputTokens, 0) };
}

const isMain = process.argv[1] && /tool-budget\.ts$/.test(process.argv[1]);
if (isMain) {
  const { rows, total, outputTotal } = measureTools();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ charsPerToken: CHARS_PER_TOKEN, rows, total, outputTotal }, null, 1));
  } else {
    console.log(`Estimated tokens = characters / ${CHARS_PER_TOKEN} (an estimate, not a tokenizer count).`);
    console.log("tokens = name + title + description + input schema; out = output schema (also sent in tools/list)\n");
    console.log("tokens   desc(ch)  input(ch)  out    tool");
    for (const r of [...rows].sort((a, b) => b.tokens - a.tokens)) {
      console.log(`${String(r.tokens).padStart(6)}  ${String(r.descriptionChars).padStart(8)}  ${String(r.inputChars).padStart(9)}  ${String(r.outputTokens).padStart(4)}   ${r.name}${r.tokens > TOOL_TARGET_TOKENS ? "   (over target)" : ""}`);
    }
    console.log(`\n${rows.length} tools`);
    console.log(`TOTAL title+description+input: ${total} tokens (target per tool: ${TOOL_TARGET_TOKENS}; largest: ${Math.max(...rows.map((r) => r.tokens))})`);
    console.log(`TOTAL output schemas:          ${outputTotal} tokens`);
    console.log(`TOTAL everything in tools/list: ${total + outputTotal} tokens`);
  }
}
