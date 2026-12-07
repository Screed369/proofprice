# ProofPrice + LlamaIndex

An agent that checks a quoted price against what people actually paid, **before it agrees**. It connects to ProofPrice's remote MCP server with `llama-index-tools-mcp`, builds a `FunctionAgent`, and prints the verdict, the spending ceiling and a link to a Signed Price Proof.

## 2-minute quickstart

You need Python 3.10+ and **your own Anthropic key** (any LlamaIndex LLM works: swap the `llm=` line). ProofPrice itself needs no key and no sign-up.

```bash
cd examples/llamaindex
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export ANTHROPIC_API_KEY=sk-ant-...        # your key, not ours
python main.py
python main.py "The landlord wants €2,400 a month for a 2-bed flat in Dublin."   # your own quote
```

Expected shape of the output:

```
--- ProofPrice check ---
Verdict: within_typical_range
Ceiling: A ceiling a shopper could sign into a mandate: 615000 GBP per home (90th percentile of 8621 recorded prices, ...)
Proof:   https://proofprice.com/p/eyJhbGciOiJFZERTQSIs...

--- Agent says ---
...
```

## How it works

- MCP address: `https://proofprice.com/api/mcp/lite` (five tools: price check, home sales, rents, fuel now, coverage).
- `McpToolSpec(client=...)` turns the MCP tools into LlamaIndex tools. A three-line subclass of `BasicMCPClient` keeps each raw price-check result, so the example can read `structuredContent` (the check) and `_meta["proofprice/proof"]` (the signed proof).
- This client does not let you set the MCP client name, so the example identifies itself with the user agent `example-proofprice-llamaindex/0.1`.
- The model is `claude-sonnet-5-5` unless you set `MODEL=...`.

ProofPrice returns evidence, not advice. Check the proof offline with [`@proofprice/price-guard`](../../packages/price-guard) or at `https://proofprice.com/p/<proof>`.
