// MCP Server Card with a one-line summary of every tool, the endpoint, transport, auth, links, support and icon.
// Public, no key; CORS open for browser-based clients and directory crawlers. Built from the registry (lib/mcp-card.ts).
import { buildApiServerCard } from "../../../../lib/mcp-card";
import { LITE_TOOLS, buildToolSpecs } from "../../../../lib/mcp-tools";
import { SERVICE_VERSION } from "../../../../lib/site/constants";

export const dynamic = "force-static";

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=3600",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "access-control-allow-headers": "Content-Type",
};

export async function GET() {
  const tools = buildToolSpecs().map((s) => ({ name: s.name, title: s.config.title, description: s.config.description }));
  return new Response(JSON.stringify(buildApiServerCard(SERVICE_VERSION, tools, [...LITE_TOOLS]), null, 2), { headers: HEADERS });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: HEADERS });
}
