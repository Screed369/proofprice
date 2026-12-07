// The lite MCP address: the same server as /api/mcp with a short tool list (five existing tools: price check, home sales, rents,
// fuel now, coverage). Same handler, same answers, same Signed Price Proofs, same annotations and output schemas.
// Agents choose the right tool less often as a tool list grows, so clients that want few tools connect here. The tool list is
// LITE_TOOLS in lib/mcp-tools.ts; no tool exists here that the main address does not have.

import { LITE_TOOLS, createProofPriceMcpHandler, withInitializeCount } from "../../../../lib/mcp-tools";

const handler = withInitializeCount(createProofPriceMcpHandler(undefined, { tools: LITE_TOOLS }), process.env, "lite");

export { handler as GET, handler as POST };
export const maxDuration = 60;
