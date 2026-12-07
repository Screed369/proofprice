# @proofprice/price-guard

Check a price before your AI agent pays it.

Think of it as a spending rule with a receipt book behind it: before the agent agrees to a quote, it looks up what people actually paid (from official records), gets a ceiling, and is told to **pay**, **ask a human** or **refuse**. Every answer comes with a signed proof that anyone can check offline.

- No ProofPrice key, no sign-up. The service is free and read-only.
- Zero dependencies. Signature checking uses the platform's built-in WebCrypto (Node 20+, Deno, Bun, browsers).
- Evidence, not advice: ProofPrice compares a price with past recorded prices. It does not say a price is "fair".

```bash
npm i @proofprice/price-guard
```

## 2-minute quickstart

```ts
import { checkPrice, shouldPay, verifyProof } from "@proofprice/price-guard";

// 1. Ask in one plain sentence. guard=true is on by default, so you also get a ceiling.
const { result, proof, proofUrl } = await checkPrice({
  question: "I was quoted £350,000 for a terraced house in Bristol",
});

// 2. Decide.
const judgement = shouldPay({ price: 350000, currency: "GBP", unit: "per home" }, result);
console.log(judgement.decision, judgement.reason);
// pay  The quote 350,000 GBP is at or under the 75th percentile ceiling of 455,000 GBP (8621 recorded prices, ...)

// 3. Keep the receipt: check the proof offline against ProofPrice's published keys.
if (proof) {
  const v = await verifyProof(proof, { answer: result }); // answer is optional: it also checks the answer was not edited
  console.log(v.valid, v.answerMatches, proofUrl);
}
```

## API

### `checkPrice(input, options?)`

Calls `GET https://proofprice.com/api/v1/check`. Returns `{ result, proof, proofUrl, stale }`.

`input`: `question` (a plain sentence with the price) and/or `category`, `country`, `price`, `currency`, `unit`, `includes`, plus `params` (the category's own parameters such as `town`). `guard` defaults to `true`. `options`: `baseUrl`, `fetch`, `timeoutMs`. Throws `ProofPriceError` (with `status` and `body`) when the request is refused.

### `shouldPay(quote, answer, policy?)`

`quote`: `{ price, currency?, unit? }`. `answer`: the check result from `checkPrice` (the inner answer also works). Pure and deterministic. Returns `{ decision, reason, evidence }`.

| Situation | Decision |
| --- | --- |
| Quote at or under the 75th percentile of recorded prices | `pay` |
| Between the 75th and the 90th percentile | `ask_human` |
| Above the 90th percentile | `refuse` (or `ask_human` if `policy.aboveP90 = "ask_human"`) |
| Thin evidence (fewer records than `minSampleSize`), stale data, an answer from ProofPrice's older copy, no ceiling, no evidence, or a different currency or unit | `ask_human` |

Policy (all optional): `payUpTo: "p75" | "p90"` (default `p75`), `aboveP90: "refuse" | "ask_human"` (default `refuse`), `minSampleSize` (default 20), `maxDataAgeDays` (default 400). Currencies are never converted.

### `verifyProof(jws, options?)`

Checks a Signed Price Proof offline following the [open spec](https://proofprice.com/proofs/spec): EdDSA signature against the key named by the proof's `kid`, type, issuer, expiry (90 days) and clock. Never throws for a bad proof; it returns `{ valid, reason, signatureValid, kid, claims, answerMatches? }`, where `reason` is `ok`, `malformed`, `unsupported_alg`, `wrong_type`, `unknown_key`, `keys_unavailable`, `bad_signature`, `wrong_issuer`, `expired` or `not_yet_valid`. Pass `answer` to confirm the answer you were shown is the one that was signed. Pass `keys` to avoid any network call; otherwise the public keys are fetched from `https://proofprice.com/.well-known/proofprice-keys.json` and cached for five minutes.

A valid proof proves what the records showed at signing time. It does not prove the price is right or fair, or that whoever shows it is honest.

Also exported: `fetchKeys`, `canonicalJson`, `answerHash`.

## Use it in an agent loop

Give your agent a tool that calls `checkPrice` then `shouldPay`, and only let it complete a purchase when the decision is `pay`. For `ask_human`, send the `reason` and `proofUrl` to a person. See the framework starters at <https://proofprice.com/developers>.

## Data and licences

Every answer names its source and licence; quote the answer's `attribution` line when you show a figure. Contact: hello@proofprice.com.

MIT licence.
