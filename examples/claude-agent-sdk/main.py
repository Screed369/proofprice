"""An agent that checks a quoted price with ProofPrice before it agrees to it. Claude Agent SDK (Python) + the ProofPrice lite MCP address.

Run:  ANTHROPIC_API_KEY=... python main.py        (ProofPrice itself needs no key.)
"""

import asyncio
import json
import os
import sys

from claude_agent_sdk import AssistantMessage, ClaudeAgentOptions, HookMatcher, TextBlock, query

MCP_URL = "https://proofprice.com/api/mcp/lite"
CLIENT_NAME = "example-proofprice-claude-agent-sdk"
CHECK_TOOL = "mcp__proofprice__pricepaid_check_price"  # mcp__<server name>__<tool name>
QUOTE = sys.argv[1] if len(sys.argv) > 1 else "I was quoted £350,000 for a terraced house in Bristol."

PROMPT = (
    "You are a buying agent. Before you agree to any quoted price, call pricepaid_check_price once, passing the user's sentence "
    "unchanged as `question` and guard=true. Then say whether to agree, ask a human or refuse, quoting the verdict and the ceiling "
    "from the tool result. Never agree to a price you have not checked. This is evidence, not advice."
)


def find_key(obj, key):
    """Look for `key` anywhere inside nested dicts and lists."""
    if isinstance(obj, dict):
        if key in obj:
            return obj[key]
        return next((hit for v in obj.values() if (hit := find_key(v, key)) is not None), None)
    if isinstance(obj, list):
        return next((hit for v in obj if (hit := find_key(v, key)) is not None), None)
    return None


def read_check(tool_response):
    """The check result is the JSON that follows the one-line summary in the tool's text."""
    texts = []

    def collect(o):
        if isinstance(o, str):
            texts.append(o)
        elif isinstance(o, dict):
            collect(o.get("text") or o.get("content") or "")
        elif isinstance(o, list):
            for x in o:
                collect(x)

    collect(tool_response)
    for text in texts:
        start = text.find("{")
        if start >= 0:
            try:
                return json.loads(text[start:])
            except ValueError:
                continue
    return None


async def show_check(input_data, tool_use_id, context):
    """A PostToolUse hook: runs after each price check and prints the verdict, the ceiling and the proof link."""
    response = input_data.get("tool_response")
    check = read_check(response) or {}
    guard = (check.get("answer", {}).get("extra") or {}).get("price_guard") or {}
    proof = find_key(response, "proofprice/proof") or {}
    print("\n--- ProofPrice check ---")
    print("Verdict:", check.get("verdict"))
    print("Ceiling:", guard.get("text") if guard.get("status") == "ceiling" else f"none ({guard.get('reason')})")
    print("Proof:  ", proof.get("view_url") or "(this Claude Code version did not pass the proof on; see README)")
    return {}


async def main() -> None:
    options = ClaudeAgentOptions(
        system_prompt=PROMPT,
        model=os.environ.get("MODEL"),  # None = the default model
        tools=[],  # no built-in tools: the agent can only use ProofPrice
        mcp_servers={"proofprice": {"type": "http", "url": MCP_URL, "headers": {"user-agent": f"{CLIENT_NAME}/0.1"}}},
        strict_mcp_config=True,
        allowed_tools=[CHECK_TOOL],
        max_turns=5,
        hooks={"PostToolUse": [HookMatcher(matcher=CHECK_TOOL, hooks=[show_check])]},
    )
    print("--- Agent says ---")
    async for message in query(prompt=QUOTE, options=options):
        if isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, TextBlock):
                    print(block.text)


if __name__ == "__main__":
    asyncio.run(main())
