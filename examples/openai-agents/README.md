# ProofPrice + OpenAI Agents SDK

An agent that checks a quoted price against what people actually paid, **before it agrees**. It connects to ProofPrice's remote MCP server with `MCPServerStreamableHttp`, asks `pricepaid_check_price` with a plain sentence and `guard=true`, and prints the verdict, the spending ceiling and a link to a Signed Price Proof.

## 2-minute quickstart

You need Python 3.10+ and **your own OpenAI key**. ProofPrice itself needs no key and no sign-up.

```bash
cd examples/openai-agents
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export OPENAI_API_KEY=sk-...               # your key, not ours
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
- The SDK's `custom_data_extractor` hook receives each raw MCP result, so the example can keep `structuredContent` (the check) and `_meta["proofprice/proof"]` (the signed proof) without asking the model to repeat them.
- This SDK does not let you set the MCP client name, so the example identifies itself with the user agent `example-proofprice-openai-agents/0.1`.
- The model is the SDK's default; set `MODEL=...` to choose another.

ProofPrice returns evidence, not advice. Check the proof offline with [`@proofprice/price-guard`](../../packages/price-guard) or at `https://proofprice.com/p/<proof>`.
