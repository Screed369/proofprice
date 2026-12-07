# ProofPrice + LangChain

An agent that checks a quoted price against what people actually paid, **before it agrees**. It connects to ProofPrice's remote MCP server with `langchain-mcp-adapters`, builds a LangChain agent with `create_agent`, and prints the verdict, the spending ceiling and a link to a Signed Price Proof.

## 2-minute quickstart

You need Python 3.10+ and **your own Anthropic key** (any LangChain chat model works: change the model string). ProofPrice itself needs no key and no sign-up.

```bash
cd examples/langchain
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

- MCP address: `https://proofprice.com/api/mcp/lite` (five tools: price check, home sales, rents, fuel now, coverage), transport `streamable_http`.
- The client introduces itself as `example-proofprice-langchain` (`session_kwargs` with `client_info`).
- A tool interceptor sees the raw MCP result, so the example keeps `structuredContent` (the check) and `_meta["proofprice/proof"]` (the signed proof) for printing.
- To use another model, set `MODEL=provider:model` (for example `openai:...`) and install that provider's LangChain package.

ProofPrice returns evidence, not advice. Check the proof offline with [`@proofprice/price-guard`](../../packages/price-guard) or at `https://proofprice.com/p/<proof>`.
