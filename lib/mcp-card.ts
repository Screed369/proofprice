// The MCP Server Card served at /api/mcp/server-card: one JSON file with what a directory (or an agent) needs to list the server and
// decide whether to connect: name, identifier, description, version, endpoint, transport, auth, a one-line summary of every tool,
// links, support and icon. Built from the registry, so a new tool or source appears here without anyone editing this file.
//
// Shape: the draft Server Card (SEP-2127) as far as it is settled (name, title, description, version, websiteUrl, repository, icons,
// remotes with supportedProtocolVersions and authentication). The spec is still moving, so the fields a directory reads most
// (endpoint, transport, auth, tools, links, support) are also given flat, in plain words. The older card at
// /.well-known/mcp-server-card (lib/open-book.ts) is unchanged.

import { CONTACT, MCP_LITE_URL, MCP_URL, SITE_NAME, SITE_URL } from "./site/constants";
import { MCP_PROTOCOL_VERSIONS, MCP_REGISTRY_NAME } from "./open-book";

/** The 64 px PNG in public/ (under 10 KB: the Claude directory asks for a PNG or JPEG icon below that size). */
export const CARD_ICON_PATH = "/icon-64.png";

export interface CardTool {
  name: string;
  title: string;
  description: string;
}

/** The first sentence of a tool description: what the tool is, in the words an agent would search for. */
export function firstSentence(text: string, max = 160): string {
  const t = text.replace(/\s+/g, " ").trim();
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  const s = m ? m[0] : t;
  return s.length <= max ? s : `${s.slice(0, max - 1).replace(/[ ,;:.]+$/, "")}…`;
}

export function buildApiServerCard(version: string, tools: CardTool[], liteTools: string[] = []) {
  return {
    name: SITE_NAME,
    identifier: MCP_REGISTRY_NAME,
    title: SITE_NAME,
    description: "Prices people actually paid, from official open data: homes, rents, fuel, energy, food, medicines. Every answer gives a range with sample size, period, confidence, source and licence.",
    version,
    websiteUrl: SITE_URL,
    repository: { url: "https://github.com/Screed369/proofprice", source: "github" },
    icons: [{ src: `${SITE_URL}${CARD_ICON_PATH}`, mimeType: "image/png", sizes: ["64x64"] }],
    endpoint: MCP_URL,
    transport: "streamable-http",
    auth: "none",
    remotes: [
      { type: "streamable-http", url: MCP_URL, supportedProtocolVersions: MCP_PROTOCOL_VERSIONS, authentication: { type: "none" } },
      { type: "streamable-http", url: MCP_LITE_URL, supportedProtocolVersions: MCP_PROTOCOL_VERSIONS, authentication: { type: "none" }, description: "Short tool list: the same tools and answers, only the most used few." },
    ],
    // the same server with a short tool list (agents choose better from fewer tools): only tools of the main list, nothing new
    lite: { endpoint: MCP_LITE_URL, transport: "streamable-http", auth: "none", tools: liteTools },
    capabilities: { tools: { listChanged: false } },
    tools: tools.map((t) => ({ name: t.name, title: t.title, summary: firstSentence(t.description) })),
    links: {
      connect: `${SITE_URL}/connect`,
      lite: MCP_LITE_URL,
      privacy: `${SITE_URL}/privacy`,
      terms: `${SITE_URL}/terms`,
      openapi: `${SITE_URL}/openapi.json`,
      llms: `${SITE_URL}/llms.txt`,
      coverage: `${SITE_URL}/api/v1/coverage`,
      pricing: `${SITE_URL}/pricing`,
      serverCardLegacy: `${SITE_URL}/.well-known/mcp-server-card`,
    },
    support: { email: CONTACT, url: `${SITE_URL}/connect` },
  };
}
