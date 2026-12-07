import type { CheckResultLike } from "./types.js";

export const DEFAULT_BASE_URL = "https://proofprice.com";
export const USER_AGENT = "price-guard/0.1.0 (+https://proofprice.com/developers)";

export interface CheckInput {
  /** One plain sentence with the price, for example "I was quoted EUR 2,400 a month for a 2-bed in Dublin". Fills any field you leave out. */
  question?: string;
  category?: string;
  country?: string;
  price?: number;
  currency?: string;
  unit?: string;
  includes?: string;
  /** Ask for the spending ceiling (75th and 90th percentile). Default true: shouldPay() needs it. */
  guard?: boolean;
  /** The category's own parameters (town, bedrooms, fuel ...). */
  params?: Record<string, string | number | boolean>;
}

export interface CheckOptions {
  baseUrl?: string;
  /** Your own fetch (tests, proxies, older runtimes). Default: the global fetch. */
  fetch?: typeof fetch;
  /** Request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
}

export interface CheckResponse {
  result: CheckResultLike;
  /** The Signed Price Proof (a compact JWS), or null when signing was unavailable. */
  proof: string | null;
  /** A page a person can open to see the proof, or null. */
  proofUrl: string | null;
  /** True when the live source was down and the answer is ProofPrice's own copy from the last 7 days. */
  stale: boolean;
}

export class ProofPriceError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = "ProofPriceError";
  }
}

/** Ask ProofPrice whether a quoted price is typical (REST: GET /api/v1/check). No key needed. */
export async function checkPrice(input: CheckInput, options: CheckOptions = {}): Promise<CheckResponse> {
  const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const f = options.fetch ?? fetch;
  const q = new URLSearchParams();
  const put = (k: string, v: unknown) => {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  };
  for (const [k, v] of Object.entries(input.params ?? {})) put(k, v);
  for (const k of ["question", "category", "country", "price", "currency", "unit", "includes"] as const) put(k, input[k]);
  q.set("guard", input.guard === false ? "false" : "true");

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), options.timeoutMs ?? 30000);
  let res: Response;
  try {
    res = await f(`${base}/api/v1/check?${q.toString()}`, { headers: { accept: "application/json", "user-agent": USER_AGENT }, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new ProofPriceError(msg, res.status, body);
  }
  const proof = res.headers.get("x-proofprice-proof");
  return {
    result: body as CheckResultLike,
    proof: proof || null,
    proofUrl: proof ? `${base}/p/${proof}` : null,
    stale: res.headers.get("x-proofprice-stale") !== null,
  };
}
