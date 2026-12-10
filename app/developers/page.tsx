import { Breadcrumbs } from "../_components/Breadcrumbs";
import { CHECK_REST, CHECK_TOOL } from "../../lib/check";
import { MCP_LITE_URL, MCP_URL, SITE_URL } from "../../lib/open-book";
import { pageMetadata } from "../../lib/site/meta";
import { NAME_YOUR_APP } from "../../lib/usage";

export const dynamic = "force-static";

export const metadata = pageMetadata({
  title: "Developers: starter kits and the price guard",
  description:
    "Small runnable starters for the Vercel AI SDK, OpenAI Agents SDK, LangChain, LlamaIndex and the Claude Agent SDK, plus a zero-dependency kit that decides pay, ask a human or refuse. No ProofPrice key needed.",
  path: "/developers",
});

const REPO = "https://github.com/Screed369/proofprice/tree/main";

const KITS = [
  { dir: "vercel-ai-sdk", name: "Vercel AI SDK", lang: "TypeScript", how: "@ai-sdk/mcp" },
  { dir: "openai-agents", name: "OpenAI Agents SDK", lang: "Python", how: "MCPServerStreamableHttp" },
  { dir: "langchain", name: "LangChain", lang: "Python", how: "langchain-mcp-adapters" },
  { dir: "llamaindex", name: "LlamaIndex", lang: "Python", how: "llama-index-tools-mcp" },
  { dir: "claude-agent-sdk", name: "Claude Agent SDK", lang: "Python", how: "built-in remote MCP" },
];

export default function Developers() {
  return (
    <main>
      <Breadcrumbs items={[{ name: "Home", path: "/" }, { name: "Developers" }]} />
      <h1>Developers: check a price before your agent pays it</h1>
      <p className="lede">
        Think of a spending rule with a receipt book behind it. Before an agent agrees to a quote, it looks up what people actually paid, gets a
        ceiling, and is told to pay, ask a human or refuse. These starters show the whole loop in about 40 lines each.
      </p>

      <h2>The address</h2>
      <p>
        ProofPrice is a free, read-only MCP server. No ProofPrice key, no sign-up. For agents, use the short list of five tools (price check, home
        sales, rents, fuel now, coverage):
      </p>
      <pre className="selectall">
        <code>{MCP_LITE_URL}</code>
      </pre>
      <p>
        The full list of tools is at <code>{MCP_URL}</code>. Where a framework has no MCP client, the same check is a plain request:{" "}
        <code>
          GET {SITE_URL}
          {CHECK_REST}
        </code>
        . More ways to connect: <a href="/connect">/connect</a>.
      </p>
      <p>
        Independent check of our tool definitions and endpoint health:{" "}
        <a href="https://glama.ai/mcp/connectors/com.proofprice/pricepaid">
          <img
            src="https://glama.ai/mcp/connectors/com.proofprice/pricepaid/badges/score.svg"
            alt="ProofPrice MCP connector on Glama"
            width={110}
            height={20}
          />
        </a>{" "}
        (<a href="https://glama.ai/mcp/connectors/com.proofprice/pricepaid">ProofPrice on Glama</a>).
      </p>

      <h2>Name your app (optional, one line)</h2>
      <p>
        {NAME_YOUR_APP} On MCP, set <code>clientInfo.name</code> to your app&apos;s own name. On REST, add <code>?app=your-app</code> (or an{" "}
        <code>X-ProofPrice-App</code> header). It names software, never a person, and we count only the name and the question, not who asked.
      </p>
      <pre className="selectall">{`GET ${SITE_URL}/api/v1/fuel?country=IT&area=TE&fuel=methane&app=your-app`}</pre>

      <h2>Starter kits</h2>
      <p>
        Each is a small runnable folder with a two-minute README. Each asks <code>{CHECK_TOOL}</code> with one plain sentence and{" "}
        <code>guard=true</code>, then prints the verdict, the ceiling and a link to the signed price statement. You need your own model key; ProofPrice needs
        none.
      </p>
      <ul>
        {KITS.map((k) => (
          <li key={k.dir}>
            <a href={`${REPO}/examples/${k.dir}`}>{k.name}</a> ({k.lang}, {k.how})
          </li>
        ))}
      </ul>

      <h2>The price guard kit</h2>
      <p>
        <a href={`${REPO}/packages/price-guard`}>@proofprice/price-guard</a> is a TypeScript package with no dependencies. It has three functions:
      </p>
      <ul>
        <li>
          <code>checkPrice()</code> asks ProofPrice and returns the check, the proof and a link to it.
        </li>
        <li>
          <code>verifyProof(jws)</code> checks a signed price statement (the proof) offline against our <a href="/.well-known/proofprice-keys.json">published keys</a>,
          following the <a href="/proofs/spec">open spec</a>.
        </li>
        <li>
          <code>shouldPay(quote, answer, policy)</code> answers <code>pay</code> (at or under the 75th percentile of recorded prices),{" "}
          <code>ask_human</code> (between the 75th and 90th percentile, or the evidence is thin or stale) or <code>refuse</code> (above the 90th
          percentile, unless your policy allows it), with the reason in words.
        </li>
      </ul>
      <p>
        Evidence, not advice: a ceiling is the 75th or 90th percentile of what was recorded, and a proof shows what the official records said at signing time.
        It does not say a price is fair. Read the <a href="/proofs">signed price statements page</a> for what one does and does not prove.
      </p>
      <p className="muted small">Contact: hello@proofprice.com. Code is MIT licensed.</p>
    </main>
  );
}
