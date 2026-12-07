// Offline check of a ProofPrice Signed Price Proof, following the open spec (https://proofprice.com/proofs/spec):
// a compact JWS, EdDSA (Ed25519), header {alg, kid, typ}, issuer https://proofprice.com, 90 days. Uses only the platform's
// WebCrypto (Node 20+, Deno, Bun, current browsers), so there is nothing to install. Nothing is sent to ProofPrice except the
// one fetch of the public keys, which you can skip by passing `keys`.

import { DEFAULT_BASE_URL } from "./check.js";

export const PROOF_ISSUER = "https://proofprice.com";
export const PROOF_TYP = "proofprice-proof+jws";
export const MAX_PROOF_LENGTH = 8192;
const CLOCK_SKEW_SECONDS = 300;
const KEYS_CACHE_MS = 5 * 60 * 1000;

export interface Jwk {
  kty: string;
  crv: string;
  x: string;
  kid: string;
  use?: string;
  alg?: string;
  status?: string;
}
export interface Jwks {
  keys: Jwk[];
}

export type VerifyReason =
  | "ok"
  | "malformed"
  | "unsupported_alg"
  | "wrong_type"
  | "unknown_key"
  | "keys_unavailable"
  | "bad_signature"
  | "wrong_issuer"
  | "expired"
  | "not_yet_valid";

export interface ProofClaims {
  iss: string;
  iat: number;
  exp: number;
  jti: string;
  kind: "answer" | "check" | (string & {});
  tool: string;
  query: Record<string, unknown>;
  result: Record<string, unknown>;
  sources: { id: string; name: string; licence: string }[];
  answer_sha256: string;
  statement: string;
  [k: string]: unknown;
}

export interface VerifyResult {
  valid: boolean;
  reason: VerifyReason;
  /** True when the signature itself checks, even if the proof has expired. */
  signatureValid: boolean;
  kid?: string;
  claims?: ProofClaims;
  /** Only when you passed the answer you were shown: does it match the signed hash? */
  answerMatches?: boolean;
}

export interface VerifyOptions {
  /** The full answer or check result you were shown. If given, it is hashed and compared with the signed hash. */
  answer?: unknown;
  /** Public keys to use (the parsed keys file, or its `keys` array). Skips the network. */
  keys?: Jwks | Jwk[];
  /** Where the public keys are published. Default https://proofprice.com/.well-known/proofprice-keys.json */
  keysUrl?: string;
  fetch?: typeof fetch;
  /** The current time (seconds since 1970). Default: now. */
  now?: number;
}

const keysCache = new Map<string, { at: number; jwks: Jwks }>();

const b64urlToBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const B64URL = /^[A-Za-z0-9_-]+$/;

/** Canonical JSON as the spec defines it (sorted keys, no spaces, undefined left out). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",") + "]";
  const o = v as Record<string, unknown>;
  return (
    "{" +
    Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k]))
      .join(",") +
    "}"
  );
}

/** SHA-256 of the canonical JSON of an answer, as lowercase hex: the value in the proof's `answer_sha256` claim. */
export async function answerHash(answer: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(answer)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Fetch ProofPrice's published public keys (cached for five minutes). */
export async function fetchKeys(options: Pick<VerifyOptions, "keysUrl" | "fetch"> = {}): Promise<Jwks> {
  const url = options.keysUrl ?? `${DEFAULT_BASE_URL}/.well-known/proofprice-keys.json`;
  const cached = keysCache.get(url);
  if (cached && Date.now() - cached.at < KEYS_CACHE_MS) return cached.jwks;
  const res = await (options.fetch ?? fetch)(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`keys: HTTP ${res.status}`);
  const body = (await res.json()) as Jwks;
  if (!body || !Array.isArray(body.keys)) throw new Error("keys: unexpected file");
  keysCache.set(url, { at: Date.now(), jwks: body });
  return body;
}

function parseJson(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verify a Signed Price Proof offline. Never throws for a bad proof: it returns { valid: false, reason }.
 * A proof is valid when the shape, algorithm, type and key are right, the signature checks, the issuer is
 * https://proofprice.com, it has not expired and it is not dated in the future.
 */
export async function verifyProof(jws: string, options: VerifyOptions = {}): Promise<VerifyResult> {
  const fail = (reason: VerifyReason, extra: Partial<VerifyResult> = {}): VerifyResult => ({ valid: false, reason, signatureValid: false, ...extra });
  if (typeof jws !== "string" || jws.length > MAX_PROOF_LENGTH) return fail("malformed");
  const parts = jws.trim().split(".");
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && B64URL.test(p))) return fail("malformed");
  const [h, p, s] = parts;

  const header = parseJson(b64urlToBytes(h));
  if (!header) return fail("malformed");
  if (header.alg !== "EdDSA") return fail("unsupported_alg");
  if (header.typ !== PROOF_TYP) return fail("wrong_type");
  const kid = typeof header.kid === "string" ? header.kid : "";
  if (!kid) return fail("malformed");
  const claims = parseJson(b64urlToBytes(p)) as ProofClaims | null;
  if (!claims) return fail("malformed");

  let jwks: Jwks;
  try {
    const k = options.keys;
    jwks = k ? (Array.isArray(k) ? { keys: k } : k) : await fetchKeys(options);
  } catch {
    return fail("keys_unavailable", { kid });
  }
  const jwk = jwks.keys.find((x) => x.kid === kid && x.kty === "OKP" && x.crv === "Ed25519");
  if (!jwk) return fail("unknown_key", { kid });

  let signatureValid = false;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
    signatureValid = await crypto.subtle.verify({ name: "Ed25519" }, key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) return fail("bad_signature", { kid });

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const base = { signatureValid: true, kid, claims } as const;
  let answerMatches: boolean | undefined;
  if (options.answer !== undefined) answerMatches = (await answerHash(options.answer)) === claims.answer_sha256;
  const withMatch = (v: VerifyResult): VerifyResult => (answerMatches === undefined ? v : { ...v, answerMatches });

  if (claims.iss !== PROOF_ISSUER) return withMatch({ valid: false, reason: "wrong_issuer", ...base });
  if (typeof claims.exp !== "number" || claims.exp <= now) return withMatch({ valid: false, reason: "expired", ...base });
  if (typeof claims.iat !== "number" || claims.iat > now + CLOCK_SKEW_SECONDS) return withMatch({ valid: false, reason: "not_yet_valid", ...base });
  return withMatch({ valid: true, reason: "ok", ...base });
}
