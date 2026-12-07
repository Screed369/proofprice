# ProofPrice + Claude Agent SDK

An agent that checks a quoted price against what people actually paid, **before it agrees**. It gives the Claude Agent SDK (Python) ProofPrice's remote MCP server as its only tool, asks `pricepaid_check_price` with a plain sentence and `guard=true`, and prints the verdict, the spending ceiling and a link to a Signed Price Proof.

## 2-minute quickstart

You need Python 3.10+ and **your own Anthropic key**. ProofPrice itself needs no key and no sign-up.

```bash
cd examples/claude-agent-sdk
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt            # includes the Claude Code runtime the SDK drives
export ANTHROPIC_API_KEY=sk-ant-...        # your key, not ours
python main.py
python main.py "The landlord wants €2,400 a month for a 2-bed flat in Dublin."   # your own quote
```

Expected shape of the output:

```
--- Agent says ---
...

--- ProofPrice check ---
Verdict: within_typical_range
Ceiling: A ceiling a shopper could sign into a mandate: 615000 GBP per home (90th percentile of 8621 recorded prices, ...)
Proof:   https://proofprice.com/p/eyJhbGciOiJFZERTQSIs...
```

## How it works

- MCP address: `https://proofprice.com/api/mcp/lite` (five tools: price check, home sales, rents, fuel now, coverage), added with `mcp_servers={"proofprice": {"type": "http", "url": ...}}`. The tool's full name for the SDK is `mcp__proofprice__pricepaid_check_price`.
- Built-in tools are switched off (`tools=[]`) and only the price check is allowed, so the agent cannot do anything else.
- A `PostToolUse` hook runs after the check and prints the verdict, the ceiling (`answer.extra.price_guard`) and the proof link.
- This SDK does not let you set the MCP client name, so the example identifies itself with the user agent `example-proofprice-claude-agent-sdk/0.1`.
- **The proof link:** the signed proof travels in the MCP result's `_meta["proofprice/proof"]`. Whether the Claude Code runtime hands `_meta` to hooks depends on its version. If your version does not, the line says so; the verdict and ceiling still print (they are in the result text). To always get the proof, call the REST check with [`@proofprice/price-guard`](../../packages/price-guard) (`X-ProofPrice-Proof` header).
- The model is the SDK's default; set `MODEL=...` to choose another.

ProofPrice returns evidence, not advice.
