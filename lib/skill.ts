// The ProofPrice agent skill (Agent Skills format): when to call which tool, how to read an answer, how to cite, the Price Proof
// check and the price-guard pattern. The text lives in docs/skill/proofprice/SKILL.md (the file people copy); this module reads
// nothing from disk at run time (Vercel does not ship docs/), so tests/skill.test.ts pins the two copies to be identical.
export const SKILL_PATH = "/skills/proofprice/SKILL.md";
export const SKILL_MD = `---
name: proofprice
description: Check what people actually paid for something (fuel, homes, rent, groceries, medicines, energy, contracts and more), and whether a price you are about to pay is typical, using ProofPrice's official-data evidence with a signed proof. Use before an agent pays, haggles or advises on a price, or when asked "what did people pay for X, here, recently?".
---

# ProofPrice: typical prices actually paid, with proof

ProofPrice answers one question: **what did people actually pay for X, here, recently?** It returns a typical range built from official open data, with sample size, period, confidence, source and licence. It is the referee ("was this price typical, and what is the proof?"), not a shelf-price catalogue. It gives evidence, never advice, and never says a price is "fair" or "guaranteed".

- MCP server (no key, no sign-in): https://proofprice.com/api/mcp
- REST: https://proofprice.com/api/v1/<category> (GET, JSON, CORS open)
- Full reference: https://proofprice.com/llms-full.txt

## Which tool to call

1. **You have a price in hand and want to know if it is typical** → \`pricepaid_check_price\` (REST \`/api/v1/check\`). Give \`category\`, \`country\`, the category's own parameters and \`price\` (optional: \`currency\`, \`unit\`, \`includes\`). This is the default for "should I pay this?".
2. **You want the typical range itself** → the category tool, for example \`pricepaid_fuel_prices_now\`, \`pricepaid_home_sales\`, \`pricepaid_rent_prices\`, \`pricepaid_grocery_prices\`, \`pricepaid_medicine_prices\`, \`pricepaid_energy_prices\`, \`pricepaid_contract_prices\`. Each tool's description starts with the kind of price it returns.
3. **You want to know how prices moved** → the matching \`..._history\` tool (for example \`pricepaid_fuel_price_history\`), where the price library holds enough days.
4. **You do not know whether a country or category is covered** → \`pricepaid_coverage\` (REST \`/api/v1/coverage\`). It lists sources, licences and update frequency. Check it before telling a user "no data".

Always pass a two-letter \`country\` (ISO 3166-1 alpha-2). Never convert currencies or units yourself to make a comparison fit: if the asked price and the evidence differ in currency or unit, the verdict is \`cannot_judge\`, and that is the honest answer.

## How to read an answer

- \`status\`: only \`ok\` carries figures. Anything else (no match, insufficient data) has no number: do not make one up.
- \`price.value\` and \`price.measure\`: the headline figure and what kind of figure it is (\`median\` of records, or an official \`average\`/\`median\`).
- \`price.typical_low\` and \`price.typical_high\`: the 10th and 90th percentiles, the **typical range**. For official statistics these can be null, because the publisher gives one figure and no distribution.
- \`sample_size\` (n): fewer than 5 records is never published. For some official statistics n is null because the publisher states no count. Say so; do not guess.
- \`period\` and \`as_of\` / \`data_as_of\` / \`data_age_days\`: how recent the evidence is. Quote the period with every figure.
- \`confidence\` (low, medium, high) and \`reliability\` (\`record_level\`, \`official_with_count\`, \`official_median_no_count\`, \`thin\`, \`stale\`, \`insufficient_data\`). For an official average "high" means the publisher is official, not that a record count was checked.
- \`price_type\`: \`transaction\` (a price paid), \`official_statistic\`, \`contract_price\`, \`reimbursement_price\`, \`posted_price\` or \`posted_pump_price\`. **Posted prices are displayed prices, not prices paid**: never describe them as what people paid.
- **Stale**: \`extra.stale: true\` (REST header \`X-ProofPrice-Stale\`) means the official source did not answer and the figure is ProofPrice's own copy from the date shown in \`period\`. Still usable, but say the date.
- \`suggestions\` and \`notice\`: short things to try next, and the standing caveat. Pass the notice on when you quote the answer.

## Citing

Cite the \`source.name\`, \`source.publisher\`, \`source.attribution\` and \`source.licence\` that come with the answer, with the period and n. Quote ranges as "a typical range of X to Y (n = N, period P, source S)". Never present a range as an asking price, never call it "fair", and never present an official average as an individual sale.

## Price Proofs: check, and pass them on

Every \`ok\` answer and every real verdict carries a **Signed Price Proof**: an Ed25519 JWS, in the REST response header \`X-ProofPrice-Proof\` (plus a \`Link\` header to a page a person can open) or in the MCP result at \`_meta["proofprice/proof"]\` (\`jws\`, \`verify_url\`, \`view_url\`). The answer itself is unchanged.

- Keep the proof with the figure when you hand it to a user or another agent.
- Verify for free, no key: \`GET https://proofprice.com/api/v1/proofs/verify?proof=<jws>\` returns \`valid\`, \`reason\`, \`expired\`, \`claims\` and a plain \`human_summary\`. POST \`{"proof": "<jws>", "answer": <full answer>}\` to confirm the answer you hold is the one that was signed.
- Offline: public keys at https://proofprice.com/.well-known/proofprice-keys.json. Proofs expire 90 days after signing.
- Errors, no-match, insufficient-data and \`cannot_judge\` results are never signed. No proof means no verified claim: say so.

## The price-guard pattern: check before paying

Use this when an agent is about to spend money on a user's behalf, or is asked to sign a spending limit.

1. Call \`pricepaid_check_price\` with the intended \`price\` and \`guard=true\`.
2. Read \`verdict\`: \`within_typical_range\`, \`above_typical_range\`, \`below_typical_range\`, \`about_average\`, \`above_average\`, \`below_average\` or \`cannot_judge\`.
3. Read \`answer.extra.price_guard\`. When \`status\` is \`ceiling\`, \`ceilings\` holds the 75th and 90th percentile of recorded prices ("a ceiling a shopper could sign into a mandate"), with \`n\`, \`period\` and the source. Use the figure, with the period and n, as the evidence behind a spending limit. When \`status\` is \`none\`, there is **no ceiling** (fewer than 5 records, one official figure with no range, or no evidence): do not invent one.
4. If the verdict is \`above_typical_range\` or \`above_average\`, tell the user the asked price is above what people typically paid and show the range. Use \`negotiate=buyer\` for evidence to quote when haggling, \`negotiate=seller\` when selling.
5. **Hand back to the human** when the verdict is \`cannot_judge\`, when \`confidence\` is low or \`reliability\` is \`thin\`, \`stale\` or \`insufficient_data\`, when the price type is posted rather than paid, or when the amount at stake is large. A ceiling is evidence about past prices, not permission to spend.
6. Store the proof (and \`answer_id\`) with the decision, so the reasoning can be checked later.

## Limits

- Aggregates only; nothing about an individual's home or purchase.
- Evidence about past, recorded prices. It does not value one particular item, and it is not financial, legal or tax advice.
- Free forever for the standard tools; premium calls and agent payments are described at https://proofprice.com/pricing.
- Contact: hello@proofprice.com
`;
