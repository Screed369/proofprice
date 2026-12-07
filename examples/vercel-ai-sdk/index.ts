// An agent that checks a quoted price with ProofPrice before it agrees to it. Vercel AI SDK + the ProofPrice lite MCP address.
// Run: ANTHROPIC_API_KEY=... npm start   (ProofPrice itself needs no key.)
import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";
import { generateText, isStepCount } from "ai";

const MCP_URL = "https://proofprice.com/api/mcp/lite";
const QUOTE = process.argv[2] ?? "I was quoted £350,000 for a terraced house in Bristol.";

const mcp = await createMCPClient({
  transport: { type: "http", url: MCP_URL },
  clientName: "example-proofprice-vercel-ai-sdk",
});

try {
  const { text, steps } = await generateText({
    model: anthropic(process.env.MODEL ?? "claude-sonnet-5-5"),
    tools: await mcp.tools(),
    stopWhen: isStepCount(5),
    system:
      "You are a buying agent. Before you agree to any quoted price, call pricepaid_check_price once, passing the user's sentence unchanged " +
      "as `question` and guard=true. Then say whether to agree, ask a human or refuse, quoting the verdict and the ceiling from the tool result. " +
      "Never agree to a price you have not checked. This is evidence, not advice.",
    prompt: QUOTE,
  });

  // The raw tool result: verdict, the guard ceiling and the Signed Price Proof (in _meta).
  for (const step of steps) {
    for (const call of step.toolResults) {
      if (call.toolName !== "pricepaid_check_price") continue;
      const out = call.output as { structuredContent?: Record<string, any>; _meta?: Record<string, any> };
      const check = out.structuredContent;
      const guard = check?.answer?.extra?.price_guard;
      const proof = out._meta?.["proofprice/proof"];
      console.log("\n--- ProofPrice check ---");
      console.log("Verdict: ", check?.verdict);
      console.log("Ceiling: ", guard?.status === "ceiling" ? guard.text : `none (${guard?.reason ?? "guard not returned"})`);
      console.log("Proof:   ", proof?.view_url ?? "(no proof returned)");
    }
  }
  console.log("\n--- Agent says ---\n" + text);
} finally {
  await mcp.close();
}
