"""An agent that checks a quoted price with ProofPrice before it agrees to it. LangChain + langchain-mcp-adapters + the ProofPrice lite MCP address.

Run:  ANTHROPIC_API_KEY=... python main.py        (ProofPrice itself needs no key.)
"""

import asyncio
import os
import sys

from langchain.agents import create_agent
from langchain_mcp_adapters.client import MultiServerMCPClient
from mcp.types import Implementation

MCP_URL = "https://proofprice.com/api/mcp/lite"
CLIENT_NAME = "example-proofprice-langchain"
QUOTE = sys.argv[1] if len(sys.argv) > 1 else "I was quoted £350,000 for a terraced house in Bristol."

PROMPT = (
    "You are a buying agent. Before you agree to any quoted price, call pricepaid_check_price once, passing the user's sentence "
    "unchanged as `question` and guard=true. Then say whether to agree, ask a human or refuse, quoting the verdict and the ceiling "
    "from the tool result. Never agree to a price you have not checked. This is evidence, not advice."
)

raw_results = []  # the raw MCP results of the price checks, kept to print the ceiling and the proof link


async def keep_raw_result(request, handler):
    """A tool interceptor: sees the raw MCP result (structuredContent and _meta) before LangChain turns it into text."""
    result = await handler(request)
    if request.name == "pricepaid_check_price":
        raw_results.append(result)
    return result


async def main() -> None:
    client = MultiServerMCPClient(
        {
            "proofprice": {
                "transport": "streamable_http",
                "url": MCP_URL,
                "session_kwargs": {"client_info": Implementation(name=CLIENT_NAME, version="0.1.0")},
            }
        },
        tool_interceptors=[keep_raw_result],
    )
    tools = await client.get_tools()
    agent = create_agent(os.environ.get("MODEL", "anthropic:claude-sonnet-5-5"), tools, system_prompt=PROMPT)
    out = await agent.ainvoke({"messages": [{"role": "user", "content": QUOTE}]})

    for raw in raw_results:
        # MCP SDK v2 names the field structured_content, v1 structuredContent.
        check = getattr(raw, "structured_content", None) or getattr(raw, "structuredContent", None) or {}
        guard = (check.get("answer", {}).get("extra") or {}).get("price_guard") or {}
        proof = (raw.meta or {}).get("proofprice/proof") or {}
        print("\n--- ProofPrice check ---")
        print("Verdict:", check.get("verdict"))
        print("Ceiling:", guard.get("text") if guard.get("status") == "ceiling" else f"none ({guard.get('reason')})")
        print("Proof:  ", proof.get("view_url", "(no proof returned)"))
    final = out["messages"][-1].content
    print("\n--- Agent says ---\n" + (final if isinstance(final, str) else "".join(b.get("text", "") for b in final if isinstance(b, dict))))


if __name__ == "__main__":
    asyncio.run(main())
