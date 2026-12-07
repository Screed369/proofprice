"""An agent that checks a quoted price with ProofPrice before it agrees to it. LlamaIndex + llama-index-tools-mcp + the ProofPrice lite MCP address.

Run:  ANTHROPIC_API_KEY=... python main.py        (ProofPrice itself needs no key.)
"""

import asyncio
import os
import sys

from llama_index.core.agent.workflow import FunctionAgent
from llama_index.llms.anthropic import Anthropic
from llama_index.tools.mcp import BasicMCPClient, McpToolSpec

MCP_URL = "https://proofprice.com/api/mcp/lite"
CLIENT_NAME = "example-proofprice-llamaindex"
QUOTE = sys.argv[1] if len(sys.argv) > 1 else "I was quoted £350,000 for a terraced house in Bristol."

PROMPT = (
    "You are a buying agent. Before you agree to any quoted price, call pricepaid_check_price once, passing the user's sentence "
    "unchanged as `question` and guard=true. Then say whether to agree, ask a human or refuse, quoting the verdict and the ceiling "
    "from the tool result. Never agree to a price you have not checked. This is evidence, not advice."
)

raw_results = []  # the raw MCP results of the price checks, kept to print the ceiling and the proof link


class RecordingClient(BasicMCPClient):
    """The stock MCP client, plus a copy of each price-check result (structuredContent and _meta) for printing."""

    async def call_tool(self, tool_name, arguments=None, progress_callback=None):
        result = await super().call_tool(tool_name, arguments, progress_callback)
        if tool_name == "pricepaid_check_price":
            raw_results.append(result)
        return result


async def main() -> None:
    client = RecordingClient(MCP_URL, headers={"user-agent": f"{CLIENT_NAME}/0.1"}, timeout=60)
    tools = await McpToolSpec(client=client).to_tool_list_async()
    agent = FunctionAgent(
        name="buying_agent",
        description="Checks a quoted price against what people actually paid before agreeing.",
        tools=tools,
        llm=Anthropic(model=os.environ.get("MODEL", "claude-sonnet-5-5")),
        system_prompt=PROMPT,
    )
    answer = await agent.run(user_msg=QUOTE)

    for raw in raw_results:
        # MCP SDK v2 names the field structured_content, v1 structuredContent.
        check = getattr(raw, "structured_content", None) or getattr(raw, "structuredContent", None) or {}
        guard = (check.get("answer", {}).get("extra") or {}).get("price_guard") or {}
        proof = (raw.meta or {}).get("proofprice/proof") or {}
        print("\n--- ProofPrice check ---")
        print("Verdict:", check.get("verdict"))
        print("Ceiling:", guard.get("text") if guard.get("status") == "ceiling" else f"none ({guard.get('reason')})")
        print("Proof:  ", proof.get("view_url", "(no proof returned)"))
    print("\n--- Agent says ---\n" + str(answer))


if __name__ == "__main__":
    asyncio.run(main())
