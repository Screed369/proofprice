# ProofPrice + Vercel AI SDK

An agent that checks a quoted price against what people actually paid, **before it agrees**. It connects to ProofPrice's remote MCP server with `@ai-sdk/mcp`, asks `pricepaid_check_price` with a plain sentence and `guard=true`, and prints the verdict, the spending ceiling and a link to a Signed Price Proof.

## 2-minute quickstart

You need Node 20+ and **your own model key** (this example uses Anthropic). ProofPrice itself needs no key and no sign-up.

```bash
cd examples/vercel-ai-sdk
npm install
export ANTHROPIC_API_KEY=sk-ant-...        # your key, not ours
npm start
npm start -- "The landlord wants €2,400 a month for a 2-bed flat in Dublin."   # your own quote
```

Expected shape of the output:

```
--- ProofPrice check ---
Verdict:  within_typical_range
Ceiling:  A ceiling a shopper could sign into a mandate: 615000 GBP per home (90th percentile of 8621 recorded prices, ...)
Proof:    https://proofprice.com/p/eyJhbGciOiJFZERTQSIs...

--- Agent says ---
...
```

## How it works

- MCP address: `https://proofprice.com/api/mcp/lite` (five tools: price check, home sales, rents, fuel now, coverage). The full list of tools is at `https://proofprice.com/api/mcp`.
- The client introduces itself as `example-proofprice-vercel-ai-sdk`.
- `generateText({ tools: await mcp.tools(), stopWhen: isStepCount(5) })` lets the model call the tool; the example then reads the raw tool result for the verdict, `answer.extra.price_guard` (the ceiling: 75th and 90th percentile of recorded prices) and `_meta["proofprice/proof"]` (the signed proof).
- To use another model, change the `model:` line, or set `MODEL=...`.

ProofPrice returns evidence, not advice. Where a price is a posted price rather than a price paid, the answer says so. Check the proof offline with [`@proofprice/price-guard`](../../packages/price-guard) or at `https://proofprice.com/p/<proof>`.
