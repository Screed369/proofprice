# ProofPrice Open Price Proof Spec, v1 (Dec 2026)

Canonical page: https://proofprice.com/proofs/spec. Generated from lib/proofs/spec.ts; do not edit by hand.

## 1. What this is

A Signed Price Proof is a small statement, signed by ProofPrice, of what the official records behind one price answer (or one price check) showed at one moment. It travels beside the answer and can be checked by anyone, for free, without trusting whoever shows it. This document describes the format exactly as the code writes it today. It is an open description: you may implement a verifier in any language.

Version of this document: v1 (Dec 2026). Issuer: `https://proofprice.com`. Contact: hello@proofprice.com.

## 2. Format

A proof is a compact JWS (RFC 7515): three base64url strings (no padding) joined by dots, header.payload.signature. The header and the payload are JSON written with JSON.stringify. The signature is Ed25519 (RFC 8037, JOSE algorithm name `EdDSA`) over the ASCII bytes of the first two parts joined by a dot, exactly as they appear in the proof. A proof is about 1.5 KB; our verifier refuses anything longer than 8192 characters.

## 3. Header

| Field | Value | Meaning |
| --- | --- | --- |
| `alg` | `EdDSA` | Ed25519. No other algorithm is ever used; refuse anything else. |
| `kid` | 16 characters | Key id. Look it up in the published keys (section 7). It is the first 16 characters of the base64url of the SHA-256 of the raw 32-byte public key. |
| `typ` | `proofprice-proof+jws` | Marks a ProofPrice proof. Refuse any other value. |

The header has exactly these three fields (`alg`, `kid`, `typ`).

## 4. Payload claims

Top-level claims, in the order they are written: `iss`, `iat`, `exp`, `jti`, `kind`, `tool`, `query`, `result`, `sources`, `answer_sha256`, `statement`.

| Claim | Type | Meaning |
| --- | --- | --- |
| `iss` | string | Always `https://proofprice.com`. Refuse any other issuer. |
| `iat` | integer | When it was signed, seconds since 1970 (UTC). |
| `exp` | integer | Expiry: `iat` plus 90 days (section 8). |
| `jti` | string | A random unique id for this proof (12 random bytes, base64url). |
| `kind` | string | `answer` for a price answer, `check` for a price check (a verdict on a price you were offered). |
| `tool` | string | The MCP tool or REST endpoint that produced it. |
| `query` | object | The question asked, compacted: keys sorted, empty values dropped, text trimmed and no longer than 120 characters. |
| `result` | object | The figures (below). |
| `sources` | array | One entry: the source that produced the figure. |
| `answer_sha256` | string | SHA-256 (lowercase hex) of the full answer or check result as canonical JSON (section 5). |
| `statement` | string | Always: "ProofPrice signed what the official records it cites showed at this time. Evidence, not a valuation, guarantee or offer." |

`result` on every proof: `category`, `country`, `area`, `item`, `currency`, `unit`, `value`, `measure`, `median`, `p10`, `p90`, `n`, `period`, `as_of`, `price_type`, `stale`.

| result member | Meaning |
| --- | --- |
| `category`, `country`, `area`, `item` | What was asked about and where. `country` is an upper-case ISO code or null; `area` and `item` are the place and item from the query, or null. |
| `currency`, `unit` | For example EUR and per litre. |
| `value`, `measure` | The headline figure and what it is (for example median, or average for an official statistic). |
| `median`, `p10`, `p90` | The median and the 10th and 90th percentile, or null when the source publishes only an official average or median. |
| `n` | The number of records behind the figure, or the string `no_count` when the publisher gives no count. Never fewer than 5 records for a figure we work out ourselves. |
| `period` | `{ `from`, `to` }`: the dates the records cover (either may be null). |
| `as_of` | The date of the newest data behind the figure. |
| `price_type` | What kind of price it is: for example transaction (a recorded sale), posted pump price, posted price, contract price, reimbursement price or official statistic. |
| `stale` | true when the answer came from ProofPrice's own copy because the official source did not respond when the question was asked. |

`result` on a check (`kind` is `check`) also holds: `verdict`, `asked`, `vs_median_percent`. `verdict` is the check's verdict, `asked` is `{ `price`, `currency`, `unit` }` (the price you asked about) and `vs_median_percent` is how far it is from the median, or null.

Each entry of `sources` has `id`, `name`, `licence`: the source id, its name and a short licence name (the first sentence of the licence, at most 120 characters; the full wording is inside the answer, whose hash is signed, and on the sources page).

Only answers with status `ok` and checks with a real verdict are signed. Errors, no_matches, insufficient_data and cannot_judge are never signed.

## 5. The answer hash and canonical JSON

`answer_sha256` lets you confirm that the answer you were shown is the one that was signed. It is the SHA-256, written as lowercase hex, of the UTF-8 bytes of the canonical JSON of the body the caller received: the whole answer for `answer`, the whole check result (including its inner answer) for `check`.

- Object members are written in sorted key order (plain string order of the key text), with no spaces or line breaks.
- Strings, numbers, true, false and null are written exactly as JSON.stringify writes them.
- Members whose value is undefined are left out, as JSON does. In an array an undefined entry is written as null.
- This is the style of RFC 8785 (JSON Canonicalization Scheme) as produced by JavaScript; the code in section 9 shows it in full.

Hash the answer exactly as you received it: do not reformat or drop fields first.

## 6. Where a proof is delivered

- REST: the response header `x-proofprice-proof` (shown as X-ProofPrice-Proof) holds the proof, and a `Link` header points to https://proofprice.com/p/<proof>; rel="proof", a page a person can open.
- MCP: the tool result's `_meta["proofprice/proof"]` holds { jws, verify_url, view_url }.
- The answer itself is never changed: the proof travels beside it. If signing is unavailable the answer goes out without a proof.

## 7. Key discovery, rotation and retired keys

The public keys are published at https://proofprice.com/.well-known/proofprice-keys.json as JSON with the members `issuer`, `typ`, `proof_lifetime_days`, `docs` and `keys`. `keys` is a JWKS (RFC 7517). Each key has `kty`, `crv`, `x`, `kid`, `use`, `alg`, `status`: `kty` is `OKP`, `crv` is `Ed25519`, `x` is the raw 32-byte public key in base64url, `kid` is as in section 3, `use` is `sig` and `alg` is `EdDSA`. Public keys only: no private key is ever published. The file is served with open CORS and may be cached for five minutes.

The current signing key is listed first. When a key is rotated its public half moves to the list of retired keys and stays in the file with `status` set to `retired`, so proofs it signed keep checking until they expire. Always pick the key by the proof's `kid`, never by position. An empty `keys` list means proofs are switched off on that deployment.

## 8. Expiry and the rules for a valid proof

A proof expires 90 days after it is signed (`exp` = `iat` + 7776000 seconds). An expired proof still has a genuine signature, but it is not valid: it tells you what the records showed on that day, not that the figure is current. A proof is valid only when all of these hold: the shape is a compact JWS; `alg` is `EdDSA`; `typ` is `proofprice-proof+jws`; `kid` names a published key; the signature checks; `iss` is `https://proofprice.com`; `exp` is in the future; and `iat` is not more than 5 minutes ahead of your clock.

## 9. How to check a proof

Offline, in TypeScript with the jose library. This is the whole check, including the optional answer hash:

```ts
// npm i jose   (any JOSE library that supports EdDSA / Ed25519 works)
import { createRemoteJWKSet, compactVerify } from "jose";

const JWKS = createRemoteJWKSet(new URL("https://proofprice.com/.well-known/proofprice-keys.json"));

export async function checkProof(jws: string, shownAnswer?: unknown) {
  // 1. signature, with the key named by the header kid (current or retired)
  const { payload, protectedHeader } = await compactVerify(jws, JWKS, { algorithms: ["EdDSA"] });
  if (protectedHeader.typ !== "proofprice-proof+jws") throw new Error("not a ProofPrice proof");

  // 2. the claims
  const claims = JSON.parse(new TextDecoder().decode(payload));
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== "https://proofprice.com") throw new Error("wrong issuer");
  if (claims.exp <= now) throw new Error("expired");
  if (claims.iat > now + 300) throw new Error("dated in the future");

  // 3. optional: is the answer you were shown the one that was signed?
  let answerMatches: boolean | undefined;
  if (shownAnswer !== undefined) {
    const canonical = (v: any): string =>
      v === null || typeof v !== "object"
        ? JSON.stringify(v) ?? "null"
        : Array.isArray(v)
          ? "[" + v.map((x) => (x === undefined ? "null" : canonical(x))).join(",") + "]"
          : "{" + Object.keys(v).sort().filter((k) => v[k] !== undefined)
              .map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
    const bytes = new TextEncoder().encode(canonical(shownAnswer));
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    answerMatches = hex === claims.answer_sha256;
  }
  return { claims, kid: protectedHeader.kid, answerMatches };
}
```

Or use the free endpoint (no key, never charged, open CORS, nothing stored): `GET /api/v1/proofs/verify?proof=<proof>` or `POST /api/v1/proofs/verify` with `{"proof": "<proof>", "answer": <optional full answer>}`. It answers `valid`, `reason` (ok, malformed, unsupported_alg, wrong_type, unknown_key, bad_signature, wrong_issuer, expired or not_yet_valid), `signature_valid`, `expired`, `kid`, `claims`, `human_summary`, `keys_url`, `statement` and, when you sent the answer, `answer_matches`. A person can also open https://proofprice.com/p/<proof>.

```bash
# GET: just the proof
curl -s "https://proofprice.com/api/v1/proofs/verify?proof=<proof>"

# POST: the proof and the full answer you were shown (to confirm they belong together)
curl -s -X POST https://proofprice.com/api/v1/proofs/verify -H 'content-type: application/json' \
  -d '{"proof": "<proof>", "answer": { ...the answer or check result... }}'
```

## 10. What a proof proves, and what it does not

A valid proof proves:

- which dataset (the source and its licence), which period and which method produced the figure, as recorded in the claims;
- that ProofPrice signed those claims at the time in `iat`;
- that neither the claims nor, if you check the hash, the answer have been altered since: change one character and the check fails.

A valid proof does not prove:

- that the price is right, fair, a good deal or the price for one particular item: it is evidence of what official records showed, not a valuation, guarantee or offer;
- that the official source itself is correct: we pass on what the publisher published;
- that the figure is still current: read `as_of`, `period` and `stale`, and the expiry;
- who is showing it to you, or that they are acting honestly: anyone can show a genuine proof.

This sentence is signed into every proof: "ProofPrice signed what the official records it cites showed at this time. Evidence, not a valuation, guarantee or offer."

## 11. Versions

This is v1 (Dec 2026). A test in the ProofPrice code base fails if the claim names, header, constants or file listed here differ from what the code writes, so this document cannot drift silently. The same text is in the repository as docs/price-proof-spec.md.
