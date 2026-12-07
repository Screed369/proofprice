"""An agent that checks a quoted price with ProofPrice before it agrees to it. OpenAI Agents SDK + the ProofPrice lite MCP address.

Run:  OPENAI_API_KEY=... python main.py        (ProofPrice itself needs no key.)
"""

import asyncio
import os
import sys
from collections.abc import Mapping

from agents import Agent, Runner
from agents.items import ToolCallOutputItem
from agents.mcp import MCPServerStreamableHttp

MCP_URL = "https://proofprice.com/api/mcp/lite"
CLIENT_NAME = "example-proofprice-openai-agents"
QUOTE = sys.argv[1] if len(sys.argv) > 1 else "I was quoted £350,000 for a terraced house in Bristol."

INSTRUCTIONS = (
    "You are a buying agent. Before you agree to any quoted price, call pricepaid_check_price once, passing the user's sentence "
    "unchanged as `question` and guard=true. Then say whether to agree, ask a human or refuse, quoting the verdict and the ceiling "
    "from the tool result. Never agree to a price you have not checked. This is evidence, not advice."
)


def plain(value):
    """The SDK hands over read-only mappings; copy them into plain dicts and lists so they can be stored."""
    if isinstance(value, Mapping):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    return value


def keep_raw_result(ctx):
    """Called with every MCP tool result: keep the structured check and the Signed Price Proof (in _meta) for printing."""
    return plain({"check": ctx.structured_content, "proof": (ctx.result_meta or {}).get("proofprice/proof")})


async def main() -> None:
    async with MCPServerStreamableHttp(
        name="proofprice",
        params={"url": MCP_URL, "headers": {"user-agent": f"{CLIENT_NAME}/0.1"}},
        cache_tools_list=True,
        client_session_timeout_seconds=60,
        custom_data_extractor=keep_raw_result,
    ) as server:
        agent = Agent(
            name="Buying agent",
            instructions=INSTRUCTIONS,
            mcp_servers=[server],
            model=os.environ.get("MODEL") or None,  # None = the SDK's default model
        )
        result = await Runner.run(agent, QUOTE)

    for item in result.new_items:
        if isinstance(item, ToolCallOutputItem) and item.custom_data and item.custom_data.get("check"):
            check = item.custom_data["check"]
            guard = (check.get("answer", {}).get("extra") or {}).get("price_guard") or {}
            proof = item.custom_data.get("proof") or {}
            print("\n--- ProofPrice check ---")
            print("Verdict:", check.get("verdict"))
            print("Ceiling:", guard.get("text") if guard.get("status") == "ceiling" else f"none ({guard.get('reason')})")
            print("Proof:  ", proof.get("view_url", "(no proof returned)"))
    print("\n--- Agent says ---\n" + str(result.final_output))


if __name__ == "__main__":
    asyncio.run(main())
