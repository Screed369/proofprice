// Anonymous usage counting. OFF unless a Vercel Blob store is connected to the project: nothing is counted, stored or sent
// unless BLOB_STORE_ID (a connected store, signed in with Vercel's OIDC token) or BLOB_READ_WRITE_TOKEN exists.
// Simon approved counting on 15 Oct 2026, and anonymous visitor sessions on 21 Oct 2026. The private store "proofprice-usage"
// (Dublin) is connected.
//
// 1. QUESTION COUNTS. One tally per day, tool (or REST category), country asked about, a normalised place/item key (lower case,
//    trimmed, at most 60 characters; a postcode is cut to its first part), status (ok / insufficient_data / no_matches /
//    unsupported / bad_request / error) and, when the AI app sent it, the MCP clientInfo.name. "mcp_initialize" rows are connection handshakes,
//    not questions: the report keeps them apart. The country is the country ASKED ABOUT, never where the caller is.
//
// 2. ANONYMOUS SESSIONS (privacy-first, in the style of cookieless analytics such as Plausible). A session is one visitor on one
//    UTC day. To tell visitors apart without knowing who they are:
//    a. Inside the request only, the IP address and user agent are turned into a one-way SHA-256 digest held in memory. The raw IP
//       address and user agent are never stored, logged or written anywhere; the digest itself is never written either.
//    b. Each UTC day has its own random 32-byte salt, created by the first flush of that day and kept in the private Blob store
//       (usage-salt/<day>.json) and in memory. At flush time the in-memory digest is replaced by HMAC-SHA256(day salt, digest), cut to
//       32 hex characters. Only that salted hash goes to the private store, inside the day's small files (usage/<day>/...).
//    c. The app name is not part of the hash (a stateless MCP server only hears it on initialize, so it would split one visitor in
//       two). Instead each hashed session carries only its client group: "directory_checks" (a known directory probe or health
//       checker, by app name or user agent; see DIRECTORY_CHECK_NAMES / DIRECTORY_CHECK_PATTERNS), "crawlers" (a search-engine, AI-
//       training or SEO crawler, or a generic bot, by user agent; see isCrawlerUA), "named_apps" (any other app that sent a name) or
//       "unnamed". Plus its question count, handshake count and tools used. Crawlers are web robots that follow links on our public
//       pages: their hits are not questions, so they are tallied apart (client "web-crawler", reported as crawler_questions) and are
//       not part of real_questions. AI fetchers started by a person ("-User" agents such as ChatGPT-User or Claude-User) are real
//       demand and are not crawlers. As with directory checks, only the yes/no class is kept, never the user agent.
//    d. When a day is closed (at the first flush or report at least CLOSE_GRACE_MS after midnight UTC), its small files are reduced
//       to one summary (usage-daily/<day>.json) holding counts only: distinct sessions; sessions per tool; per client group the
//       sessions, questions, handshakes and top tools; and how many sessions asked 0, 1, 2-5, 6-20 or 21+ questions. The small files
//       (with the hashes) and the day's salt are then deleted, and the in-memory salt is dropped. Without the salt nobody, including
//       us, can link a hash to a visitor or to the same visitor on another day.
//    e. A session seen on several days counts once per day, so the 30-day total is visitor-days, not people.
//
// 3. FULL 30 DAYS. The old report read only the newest 500 small files (about 3 days). Now finished days are compacted into one
//    summary file each, so the 30-day report reads about 30 summaries plus the open day's small files (cap MAX_FILES_READ, newest
//    first; if the cap is ever hit the report says so in coverage.capped). Compaction is idempotent: each summary lists the files it
//    merged, so two instances compacting at once never count a file twice.
//
// Never stored: IP addresses, user agents, unsalted digests, prices, free text or any other identifier.
// How: tallies are batched in memory and written to Vercel Blob (@vercel/blob, a private store) at most every few minutes. A
// serverless instance that is frozen before its next flush loses its pending tallies, so counts can be a little low; they are never
// invented. GET /api/v1/usage reads the last 30 days back as totals. The public privacy notice (app/privacy) describes this.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { InputError } from "./http";

export const USAGE_STATUSES = ["ok", "insufficient_data", "no_matches", "unsupported", "bad_request", "error"] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

/** Opaque visitor digest for one request. `pre` lives in memory only and is salted before anything is written. */
export interface Visitor {
  pre: string;
  /** True when the user agent looks like a directory probe or health checker. Only this yes/no is kept, never the user agent. */
  probe: boolean;
  /** True when the user agent is a search/AI/SEO crawler or generic bot (isCrawlerUA). Only this yes/no is kept, never the user agent. */
  crawler?: boolean;
}

export interface UsageEvent {
  /** MCP tool name, or the REST category's tool name. */
  tool: string;
  country?: unknown;
  /** Already-normalised place/item key (see usageKey). */
  key?: string | null;
  status: UsageStatus;
  /** MCP clientInfo.name, only if the client sent it. */
  client?: unknown;
  /** True for our own checks (smoke test, monitors, builders): the call is not counted at all. */
  own?: boolean;
  /** The request's visitor digest (visitorOf). Omitted: taken from the MCP request context, if any. null: no session. */
  visitor?: Visitor | null;
  /** Which address took the call: "mcp", "lite" or "rest". Omitted: the MCP request context's address, else "rest". */
  address?: string;
}

// ---------- the real-demand meter: which outside apps use which address and which options ----------

/** The addresses a question can come in on. */
export const USAGE_ADDRESSES = ["mcp", "lite", "rest"] as const;
export type UsageAddress = (typeof USAGE_ADDRESSES)[number];
export function usageAddress(v: unknown): UsageAddress {
  const s = String(v ?? "").toLowerCase().trim();
  return (USAGE_ADDRESSES as readonly string[]).includes(s) ? (s as UsageAddress) : "rest";
}

/** What a demand row counts (tool = "demand:<kind>"): calls that used an option, checks of a proof, page views by referrer. Never questions. */
export const DEMAND_KINDS = ["guard", "basket", "compare", "question", "proof_verify_api", "proof_page", "referrer", "app"] as const;
export type DemandKind = (typeof DEMAND_KINDS)[number];
export const DEMAND_PREFIX = "demand:";
export function isDemandTool(tool: unknown): boolean {
  return String(tool ?? "").startsWith(DEMAND_PREFIX);
}

/** Which price-check options a call used (pure; the arguments are only looked at, never kept). */
const isPlainObj = (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
export function checkDemandKinds(args: Record<string, unknown>): DemandKind[] {
  const out: DemandKind[] = [];
  const g = args.guard;
  if (g === true || g === 1 || /^(true|1|yes|ceiling)$/i.test(String(g ?? "").trim())) out.push("guard");
  if (Array.isArray(args.items) || (typeof args.items === "string" && args.items.trim() !== "")) out.push("basket");
  if ((isPlainObj(args.compare) || (typeof args.compare === "string" && args.compare.trim() !== ""))) out.push("compare");
  if (typeof args.question === "string" && args.question.trim() !== "") out.push("question");
  return out;
}

/** A referrer reduced to its host name (lower case, letters, digits, dots and hyphens), or "" for none, ours, or anything odd. The path,
 *  query and everything else in the header are dropped. A bare IP address is never kept. */
export function referrerHost(raw: unknown): string {
  try {
    const u = new URL(String(raw ?? "").trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!/^[a-z0-9]([a-z0-9.-]{0,58}[a-z0-9])?$/.test(h) || /^\d+(\.\d+){3}$/.test(h)) return "";
    return h === "proofprice.com" || h.endsWith(".proofprice.com") || h === "localhost" ? "" : h;
  } catch {
    return "";
  }
}

/** An outside app is a named app that is not ours: not one of our own checks, not proofprice-*, not a smoke test, monitor or librarian,
 *  not a directory probe and not a crawler. */
export const INTERNAL_CLIENT_PATTERN = /^proofprice|smoke|monitor|librarian/;
export function isOutsideApp(name: unknown): boolean {
  const n = String(name ?? "").toLowerCase().trim();
  if (!n) return false;
  return !isOwnClient(n) && !INTERNAL_CLIENT_PATTERN.test(n) && !isDirectoryCheck(n) && !isCrawlerClient(n);
}

// ---------- our own checks are not customers ----------

/** MCP client names used by our own checks. A call from one of these is simply not counted. */
export const OWN_CLIENTS = ["proofprice-smoke", "proofprice-check"] as const;
/** Any of our own callers (smoke, librarian, monitor, builder, jarvis ...) labels itself 'proofprice-<name>/...' in its user agent or MCP client name. It is only compared, never stored or counted. */
export const OWN_UA_PREFIX = "proofprice-";
/** REST: add ppcheck=1 to a request and it is not counted. */
export const OWN_QUERY_PARAM = "ppcheck";

export function isOwnClient(name: unknown): boolean {
  const n = String(name ?? "").toLowerCase().trim();
  return (OWN_CLIENTS as readonly string[]).includes(n) || n.startsWith(OWN_UA_PREFIX);
}

const truthy = (v: unknown) => v === true || v === 1 || /^(1|true|yes)$/i.test(String(v ?? "").trim());

/** True when a request says it is one of our own checks: ppcheck=1, or the smoke test's user agent. Nothing is kept: the answer is a
 *  yes or no used only to skip the count. */
export function isOwnRequest(req: Request): boolean {
  try {
    if (truthy(new URL(req.url).searchParams.get(OWN_QUERY_PARAM))) return true;
    return (req.headers.get("user-agent") ?? "").toLowerCase().startsWith(OWN_UA_PREFIX);
  } catch {
    return false;
  }
}

/** The query without ppcheck, so the marker never reaches a source or a cache key inside the answer. */
export function withoutOwnParam(q: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of q.entries()) if (k !== OWN_QUERY_PARAM && k !== APP_QUERY_PARAM) out.append(k, v);
  return out;
}

// ---------- an app may tell us its own name (optional) ----------

/** REST: ?app=your-app. The same name an MCP client sends as clientInfo.name. It names software, never a person. */
export const APP_QUERY_PARAM = "app";
/** REST: the same thing as a header. */
export const APP_HEADER = "x-proofprice-app";
/** Names starting with this are ours (smoke tests, checks, builders): kept out of the bonus and out of the named-apps count. */
export const OWN_APP_PREFIX = "proofprice-";
/** The one sentence that tells callers they may name their app (MCP instructions, coverage rules). It promises nothing in return. */
export const NAME_YOUR_APP = "Optional: tell us your app's name (clientInfo.name on MCP, or ?app=your-app on REST) so we can count which apps use ProofPrice. No personal data; it changes no answer and no limit.";

/** The app name, or "" when there is none or it is not allowed. Letters, digits, dot, dash, underscore and space; at most 40
 *  characters. Anything else (a symbol, an @ sign, a longer text) means the whole value is ignored, not trimmed into something else,
 *  so an email address or a sentence can never end up stored as a name. Lower-case, so "MyApp" and "myapp" count together. */
export function validAppName(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.trim();
  if (!t || t.length > 40 || !/^[A-Za-z0-9._ -]+$/.test(t)) return "";
  return t.toLowerCase();
}

/** The app name a REST or MCP-over-HTTP request carries: ?app= first, then the X-ProofPrice-App header. Nothing else is read. */
export function appNameOfRequest(req: { url?: string; headers?: Headers | null } | null | undefined): string {
  try {
    const q = req?.url ? new URL(req.url, "http://localhost").searchParams.get(APP_QUERY_PARAM) : null;
    return validAppName(q) || validAppName(req?.headers?.get(APP_HEADER));
  } catch {
    return "";
  }
}

// ---------- directory probes and health checkers ----------

/** App names of known MCP directories, probes and health checkers. They test that the server answers; they are not customers. */
export const DIRECTORY_CHECK_NAMES = [
  "glama",
  "smithery-probe",
  "mcpindex-trust",
  "agentrank-probe",
  "rokmcp-probe",
  "wellknown-prober",
  "toolvetprobe",
  "proofbench-probe",
  "factanker-probe",
  "mcp.market-uptime",
  "mcpbeat",
  "reliability-bureau-spike",
] as const;
/** Any app name (or user agent) matching one of these is also a directory check: *probe*, *prober*, *uptime*, health checkers,
 *  monitors, watchers, scanners, crawlers, bots, observatories, audits, snapshots, inventories, harvesters, collectors, research
 *  scans, "*-trust" scorers and "*-check(s)" checkers. Reviewed against the app names seen on 15-21 Oct 2026. */
export const DIRECTORY_CHECK_PATTERNS: readonly RegExp[] = [
  /probe/, /uptime/, /health/, /monitor/, /watch/, /scanner/, /crawler/, /mcpindex/, /bot$/, /observatory/, /audit/, /snapshot/,
  /inventory/, /harvester/, /collector/, /research/, /[-_ ]trust$/, /[-_ ]checks?$/,
];

export function isDirectoryCheck(name: unknown): boolean {
  const n = String(name ?? "").toLowerCase().trim();
  if (!n) return false;
  return (DIRECTORY_CHECK_NAMES as readonly string[]).includes(n) || DIRECTORY_CHECK_PATTERNS.some((p) => p.test(n));
}

// ---------- web crawlers (robots that follow links, as opposed to people and apps that ask) ----------

/** Reserved app name written on question rows made by crawlers. Those rows are reported as crawler_questions, not real_questions. */
export const CRAWLER_CLIENT = "web-crawler";
export function isCrawlerClient(name: unknown): boolean {
  return String(name ?? "").toLowerCase().trim() === CRAWLER_CLIENT;
}

/** Known search, AI-training, SEO and social-preview crawlers by name. */
export const CRAWLER_NAMES = [
  "googlebot", "google-extended", "googleother", "adsbot-google", "mediapartners-google", "bingbot", "bingpreview", "msnbot", "gptbot",
  "oai-searchbot", "claudebot", "claude-searchbot", "anthropic-ai", "perplexitybot", "ccbot", "bytespider", "amazonbot", "applebot",
  "ahrefsbot", "semrushbot", "mj12bot", "dotbot", "yandexbot", "baiduspider", "duckduckbot", "petalbot", "facebookexternalhit",
  "facebot", "meta-externalagent", "twitterbot", "linkedinbot", "slackbot", "discordbot", "telegrambot", "ia_archiver",
  "cohere-ai", "diffbot", "youbot", "sogou", "seznambot", "screaming frog", "dataforseobot", "barkrowler", "serpstatbot",
] as const;
/** Generic robot words in a user agent. */
export const CRAWLER_PATTERN = /bot|crawler|spider|slurp/i;
/** AI fetchers that run because a person asked (ChatGPT-User, Claude-User, Perplexity-User, MistralAI-User, DuckAssistBot, ...). They
 *  are real demand, so they are never crawlers even when a generic pattern would match. */
export const USER_INITIATED_PATTERN = /[-_ ]user\b|duckassistbot|meta-externalfetcher|gemini-deep-research|google-agent/i;

/** True when a user agent is a known search/AI/SEO crawler or a generic bot. Used only for a yes/no; the user agent is never kept. */
export function isCrawlerUA(ua: unknown): boolean {
  const u = String(ua ?? "").toLowerCase().trim();
  if (!u) return false;
  if (USER_INITIATED_PATTERN.test(u)) return false;
  return (CRAWLER_NAMES as readonly string[]).some((n) => u.includes(n)) || CRAWLER_PATTERN.test(u);
}

/** Rows for these tools are connection handshakes, not questions. */
export const HANDSHAKE_TOOLS = ["mcp_initialize"] as const;
export function isHandshake(tool: string): boolean {
  return (HANDSHAKE_TOOLS as readonly string[]).includes(tool) || /^mcp_/.test(tool);
}

// ---------- the visitor digest (request time, memory only) ----------

/** The caller's IP address as Vercel passes it. Used only to compute the in-memory digest below; never kept. */
function ipOf(req: Request): string {
  const h = req.headers;
  const v = h.get("x-vercel-forwarded-for") ?? h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "";
  return v.split(",")[0].trim();
}

/** One-way digest of the request's IP address and user agent, for counting distinct visitors per day. It is held in memory only and
 *  salted with the day's random salt before anything is written. Returns null when the request carries neither. */
export function visitorOf(req: Request): Visitor | null {
  try {
    const ip = ipOf(req);
    const ua = (req.headers.get("user-agent") ?? "").trim();
    if (!ip && !ua) return null;
    const pre = createHash("sha256").update(`proofprice-visitor\n${ip}\n${ua}`).digest("hex");
    // a health checker or monitor (UptimeRobot, ...) stays a directory check; any other crawler or bot is a crawler
    const crawler = isCrawlerUA(ua) && !/uptime|health|monitor|probe/i.test(ua);
    return { pre, probe: !crawler && isDirectoryCheck(ua), crawler };
  } catch {
    return null;
  }
}

/** Per-request context for MCP calls: set by withInitializeCount (lib/mcp-tools.ts) and read when a tool call finishes. */
export interface UsageContext {
  own: boolean;
  visitor?: Visitor | null;
  /** The app name, if this request carried one (initialize, or clientInfo in _meta). */
  client?: string;
  /** The MCP address that took this request: "mcp" or "lite". */
  address?: UsageAddress;
}
const ownStore = new AsyncLocalStorage<UsageContext>();
export function runWithOwnFlag<T>(fn: (flag: UsageContext) => T): T {
  const flag: UsageContext = { own: false };
  return ownStore.run(flag, () => fn(flag));
}

// ---------- stored shapes ----------

export interface UsageRow {
  day: string;
  tool: string;
  country: string;
  key: string;
  status: UsageStatus;
  client: string;
  count: number;
}

export const CLIENT_GROUPS = ["directory_checks", "crawlers", "named_apps", "unnamed"] as const;
export type ClientGroup = (typeof CLIENT_GROUPS)[number];

/** One hashed session in a small file of an open day. `h` is HMAC-SHA256(day salt, digest), 32 hex characters. */
export interface SessionRecord {
  h: string;
  g: ClientGroup;
  /** questions (real tool calls) */
  q: number;
  /** handshakes */
  hs: number;
  /** questions per tool */
  tools: Record<string, number>;
  /** questions per address (mcp, lite, rest). Absent on sessions recorded before the lite address existed. */
  addr?: Record<string, number>;
}

export interface UsageFile {
  version: 1 | 2;
  flushed_at: string;
  day?: string;
  rows: UsageRow[];
  sessions?: SessionRecord[];
}

export const SESSION_BUCKETS = ["0", "1", "2-5", "6-20", "21+"] as const;
export type SessionBucket = (typeof SESSION_BUCKETS)[number];

export interface GroupStats {
  sessions: number;
  questions: number;
  handshakes: number;
  tools: Record<string, { sessions: number; questions: number }>;
}

/** Counts only: what is left of a day's sessions once the day is closed. */
export interface DaySessions {
  total: number;
  by_group: Record<ClientGroup, GroupStats>;
  questions_per_session: Record<SessionBucket, number>;
  /** distinct sessions per tool */
  by_tool: Record<string, number>;
  /** distinct real-app sessions (named or unnamed, not directory checks or crawlers) per address that took a question. Absent before the lite address existed. */
  by_address?: Record<string, number>;
}

export interface DailySummary {
  version: 2;
  day: string;
  compacted_at: string;
  /** Small files already merged into this summary (so a file is never counted twice). */
  merged: string[];
  rows: UsageRow[];
  /** null when the day was recorded before sessions were counted, or its hashes could not be read. */
  sessions: DaySessions | null;
}

/** Flush at most this often (milliseconds). */
export const FLUSH_MS = 5 * 60 * 1000;
/** Most distinct tallies held in memory between flushes; further new tallies are dropped (counts only ever fall short, never grow). */
export const MAX_PENDING = 5000;
export const MAX_PENDING_SESSIONS = 5000;
export const KEY_MAX = 60;
export const BLOB_PREFIX = "usage/";
export const DAILY_PREFIX = "usage-daily/";
export const SALT_PREFIX = "usage-salt/";
/** A day is closed this long after its midnight UTC: late flushes from other instances get this long to arrive. */
export const CLOSE_GRACE_MS = 60 * 60 * 1000;
/** A flush checks for days to close at most this often per instance. */
export const COMPACT_EVERY_MS = 30 * 60 * 1000;
/** Most small files the report reads (newest first). After compaction this is normally the open day or two only. */
export const MAX_FILES_READ = 3000;

type Env = Record<string, string | undefined>;

/** Counting is on only when a Blob store is connected (BLOB_STORE_ID, used with Vercel's OIDC sign-in) or a Blob read-write token
 * exists. Checked on every call, so disconnecting the store (and redeploying) switches it off. */
export function usageEnabled(env: Env = process.env): boolean {
  const has = (v: string | undefined) => Boolean(v && v.trim());
  return has(env.BLOB_STORE_ID) || has(env.BLOB_READ_WRITE_TOKEN);
}

// ---------- normalising what is counted ----------

const PLACE_KEYS = ["town", "postcode_district", "postcode", "area", "region", "county", "department", "state", "province", "city", "commune"];
const ITEM_KEYS = ["property_type", "house_type", "bedrooms", "fuel", "medicine", "product", "energy", "service", "land_type", "consumption_band"];

function clean(v: unknown): string {
  return String(v ?? "").toLowerCase().replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
}

/** The place and item a question was about, as one short lower-case key. Free text and numbers such as prices are never part of it. */
export function usageKey(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of [...PLACE_KEYS, ...ITEM_KEYS]) {
    let v = clean(params[k]);
    if (!v || v === "any") continue;
    if (k === "postcode") v = v.split(" ")[0].slice(0, 4); // outward part only: a neighbourhood, never a street
    parts.push(v);
  }
  return parts.join(" / ").slice(0, KEY_MAX).trim();
}

export function usageCountry(v: unknown): string {
  const s = clean(v).toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : "";
}

export function usageClient(v: unknown): string {
  return clean(v).replace(/[^a-z0-9 ._-]/g, "").slice(0, 40).trim();
}

export function statusOfAnswer(answer: { status?: unknown } | null | undefined): UsageStatus {
  const s = String(answer?.status ?? "");
  return (USAGE_STATUSES as readonly string[]).includes(s) ? (s as UsageStatus) : "ok";
}

/**
 * A request for a country or category we do not cover is "unsupported"; a request the caller got wrong (a missing or invalid parameter,
 * an InputError) is "bad_request", so it is not counted as our error and not mistaken for "no_matches"; any other failure is "error".
 */
export function statusOfError(e: unknown): UsageStatus {
  const msg = String((e as any)?.message ?? e ?? "");
  if (/\bNot yet:|are available for|category is required|Unknown endpoint/i.test(msg)) return "unsupported";
  return e instanceof InputError ? "bad_request" : "error";
}

export function sessionBucket(questions: number): SessionBucket {
  if (questions <= 0) return "0";
  if (questions === 1) return "1";
  if (questions <= 5) return "2-5";
  if (questions <= 20) return "6-20";
  return "21+";
}

const GROUP_RANK: Record<ClientGroup, number> = { crawlers: 3, directory_checks: 2, named_apps: 1, unnamed: 0 };
const strongerGroup = (a: ClientGroup, b: ClientGroup): ClientGroup => (GROUP_RANK[a] >= GROUP_RANK[b] ? a : b);
function groupOf(client: string, probe: boolean, crawler = false): ClientGroup {
  if (crawler || isCrawlerClient(client)) return "crawlers";
  if (probe || isDirectoryCheck(client)) return "directory_checks";
  return client ? "named_apps" : "unnamed";
}

// ---------- the store (private Vercel Blob; tests use memoryStore) ----------

export interface UsageStore {
  /** Pathnames under a prefix. */
  list(prefix: string): Promise<string[]>;
  read<T = unknown>(pathname: string): Promise<T | null>;
  /** overwrite false: fail if the pathname already exists. */
  write(pathname: string, data: unknown, overwrite: boolean): Promise<void>;
  del(pathnames: string[]): Promise<void>;
}

export const blobStore: UsageStore = {
  async list(prefix) {
    const { list } = await import("@vercel/blob");
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      out.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor && out.length < 50000);
    return out;
  },
  async read(pathname) {
    const { get } = await import("@vercel/blob");
    const res = await get(pathname, { access: "private" });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    return (await new Response(res.stream).json()) as any;
  },
  async write(pathname, data, overwrite) {
    const { put } = await import("@vercel/blob");
    await put(pathname, JSON.stringify(data), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: overwrite });
  },
  async del(pathnames) {
    if (!pathnames.length) return;
    const { del } = await import("@vercel/blob");
    for (let i = 0; i < pathnames.length; i += 100) await del(pathnames.slice(i, i + 100));
  },
};

/** An in-memory store (tests). `writes` keeps every write, in order, so a test can inspect exactly what would have been stored. */
export function memoryStore(): UsageStore & { files: Map<string, string>; writes: { pathname: string; body: string }[] } {
  const files = new Map<string, string>();
  const writes: { pathname: string; body: string }[] = [];
  return {
    files,
    writes,
    async list(prefix) {
      return [...files.keys()].filter((k) => k.startsWith(prefix));
    },
    async read(pathname) {
      const v = files.get(pathname);
      return v === undefined ? null : JSON.parse(v);
    },
    async write(pathname, data, overwrite) {
      if (!overwrite && files.has(pathname)) throw new Error("This blob already exists");
      const body = JSON.stringify(data);
      files.set(pathname, body);
      writes.push({ pathname, body });
    },
    async del(pathnames) {
      for (const p of pathnames) files.delete(p);
    },
  };
}

let store: UsageStore = blobStore;
/** Tests replace the store so nothing touches the network. null puts the Blob store back. */
export function setUsageStore(s: UsageStore | null): void {
  store = s ?? blobStore;
}

export type UsageSink = (file: UsageFile, pathname: string) => Promise<void>;
/** Older test hook: an in-memory store whose usage files are also handed to `s`. */
export function setUsageSink(s: UsageSink | null): void {
  if (!s) return setUsageStore(null);
  const mem = memoryStore();
  setUsageStore({
    ...mem,
    async write(pathname, data, overwrite) {
      if (pathname.startsWith(BLOB_PREFIX)) await s(data as UsageFile, pathname);
      await mem.write(pathname, data, overwrite);
    },
  });
}

// ---------- the in-memory batch ----------

interface PendingSession {
  probe: boolean;
  crawler: boolean;
  client: string;
  q: number;
  hs: number;
  tools: Record<string, number>;
  addr: Record<string, number>;
}

const pending = new Map<string, UsageRow>();
/** day -> visitor digest -> tallies. Memory only: digests are salted at flush time and never written as they are. */
const pendingSessions = new Map<string, Map<string, PendingSession>>();
let pendingSessionCount = 0;
let lastFlush = Date.now();
let flushing = false;
let lastCompact = 0;
let compacting = false;
/** day -> salt (hex), memory copy of usage-salt/<day>.json. Dropped once the day is closed. */
const salts = new Map<string, string>();

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const dayEndMs = (day: string) => Date.parse(`${day}T00:00:00Z`) + 86400000;
const isClosed = (day: string, now: Date) => now.getTime() >= dayEndMs(day) + CLOSE_GRACE_MS;

export function recordUsage(ev: UsageEvent, now: Date = new Date(), env: Env = process.env): void {
  if (!usageEnabled(env)) return; // OFF: do nothing at all
  const ctx = ownStore.getStore();
  if (ev.own || isOwnClient(ev.client) || ctx?.own) return; // our own checks are skipped, not recorded
  try {
    const visitor = ev.visitor !== undefined ? ev.visitor : ctx?.visitor;
    const row: UsageRow = {
      day: dayOf(now),
      tool: clean(ev.tool).slice(0, 60),
      country: usageCountry(ev.country),
      key: clean(ev.key).slice(0, KEY_MAX),
      status: ev.status,
      // a crawler's hits are tallied apart under a reserved name: they are not questions (see crawler_questions)
      client: visitor?.crawler ? CRAWLER_CLIENT : usageClient(ev.client),
      count: 1,
    };
    const id = JSON.stringify([row.day, row.tool, row.country, row.key, row.status, row.client]);
    const have = pending.get(id);
    if (have) have.count++;
    else if (pending.size < MAX_PENDING) pending.set(id, row);

    if (visitor && visitor.pre) {
      let day = pendingSessions.get(row.day);
      if (!day) pendingSessions.set(row.day, (day = new Map()));
      let s = day.get(visitor.pre);
      if (!s && pendingSessionCount < MAX_PENDING_SESSIONS) {
        day.set(visitor.pre, (s = { probe: false, crawler: false, client: "", q: 0, hs: 0, tools: {}, addr: {} }));
        pendingSessionCount++;
      }
      if (s) {
        s.probe ||= visitor.probe;
        s.crawler ||= visitor.crawler === true;
        const name = row.client || usageClient(ctx?.client);
        if (name) {
          if (isDirectoryCheck(name)) s.probe = true;
          s.client ||= name;
        }
        if (isHandshake(row.tool)) s.hs++;
        else {
          s.q++;
          s.tools[row.tool] = (s.tools[row.tool] ?? 0) + 1;
          const a = usageAddress(ev.address ?? ctx?.address);
          s.addr[a] = (s.addr[a] ?? 0) + 1;
        }
      }
    }
    // an app that names itself in the request itself (the stateless protocol has no initialize) is still a named app: one count per day,
    // app and address, apart from the question rows
    if (!isHandshake(row.tool) && !visitor?.crawler && ctx?.client) recordDemand("app", { address: ev.address }, now, env);
    if (now.getTime() - lastFlush >= FLUSH_MS) void flushUsage(now, env);
  } catch {
    /* counting must never break an answer */
  }
}

/** Tally one use of an option or a proof check, for the real-demand meter (GET /api/v1/usage, real_demand). One more count on a daily
 *  row named demand:<kind>; the key is the address (guard, basket, question) or the referrer's host name (referrer); the client is the
 *  app name if the caller sent one. It is not a question and starts no session. Our own checks, directory probes, crawlers and
 *  internal apps are not counted. Nothing about the caller is kept. */
export function recordDemand(
  kind: DemandKind,
  ev: { address?: string; key?: string; client?: unknown; own?: boolean; visitor?: Visitor | null } = {},
  now: Date = new Date(),
  env: Env = process.env,
): void {
  if (!usageEnabled(env)) return;
  const ctx = ownStore.getStore();
  if (ev.own || ctx?.own) return;
  try {
    const visitor = ev.visitor !== undefined ? ev.visitor : ctx?.visitor;
    if (visitor?.crawler || visitor?.probe) return;
    const client = usageClient(ev.client ?? ctx?.client);
    if (client && !isOutsideApp(client)) return;
    const key = kind === "referrer" ? clean(ev.key).slice(0, KEY_MAX) : usageAddress(ev.key ?? ev.address ?? ctx?.address);
    const row: UsageRow = { day: dayOf(now), tool: `${DEMAND_PREFIX}${kind}`, country: "", key, status: "ok", client, count: 1 };
    const id = JSON.stringify([row.day, row.tool, row.country, row.key, row.status, row.client]);
    const have = pending.get(id);
    if (have) have.count++;
    else if (pending.size < MAX_PENDING) pending.set(id, row);
    if (now.getTime() - lastFlush >= FLUSH_MS) void flushUsage(now, env);
  } catch {
    /* counting must never break an answer */
  }
}

export function pendingUsage(): UsageRow[] {
  return [...pending.values()];
}

/** Pending session tallies, without their digests (tests and diagnostics). */
export function pendingSessionsSummary(): { day: string; group: ClientGroup; q: number; hs: number }[] {
  const out: { day: string; group: ClientGroup; q: number; hs: number }[] = [];
  for (const [day, m] of pendingSessions) for (const s of m.values()) out.push({ day, group: groupOf(s.client, s.probe, s.crawler), q: s.q, hs: s.hs });
  return out;
}

export function resetUsage(at: number = Date.now()): void {
  pending.clear();
  pendingSessions.clear();
  pendingSessionCount = 0;
  salts.clear();
  lastFlush = at;
  lastCompact = 0;
  flushing = false;
  compacting = false;
}

/** The day's salt: from memory, else from the store, else (only for the current day) a new random one. Never for a closed day. */
async function saltFor(day: string, now: Date, create: boolean): Promise<string | null> {
  for (const d of [...salts.keys()]) if (isClosed(d, now)) salts.delete(d); // a closed day's salt is forgotten
  if (isClosed(day, now)) return null;
  const have = salts.get(day);
  if (have) return have;
  const path = `${SALT_PREFIX}${day}.json`;
  const read = async () => {
    const f = await store.read<{ salt?: string }>(path).catch(() => null);
    return f && typeof f.salt === "string" && /^[0-9a-f]{64}$/.test(f.salt) ? f.salt : null;
  };
  let salt = await read();
  if (!salt && create) {
    const fresh = randomBytes(32).toString("hex");
    try {
      await store.write(path, { day, salt: fresh, note: "Random salt for counting distinct visitors on this day only. Deleted when the day is closed." }, false);
      salt = fresh;
    } catch {
      salt = await read(); // another instance created it first
    }
  }
  if (salt) salts.set(day, salt);
  return salt;
}

/** HMAC-SHA256(day salt, in-memory digest), cut to 32 hex characters. */
export function saltedHash(salt: string, pre: string): string {
  return createHmac("sha256", Buffer.from(salt, "hex")).update(pre).digest("hex").slice(0, 32);
}

/** Write the pending tallies: one aggregate file per day. Returns the number of tallies written. Failures keep the question tallies
 *  for the next try. Sessions of a day that is already closed are dropped (its salt is gone), so they can only fall short. */
export async function flushUsage(now: Date = new Date(), env: Env = process.env): Promise<number> {
  if (!usageEnabled(env) || flushing || (pending.size === 0 && pendingSessions.size === 0)) {
    lastFlush = now.getTime();
    if (usageEnabled(env)) maybeCompact(now, env);
    return 0;
  }
  flushing = true;
  let written = 0;
  try {
    const rowsByDay = new Map<string, [string, UsageRow][]>();
    for (const [id, r] of pending) {
      const list = rowsByDay.get(r.day) ?? [];
      list.push([id, { ...r }]); // a snapshot: tallies added during the write are kept
      rowsByDay.set(r.day, list);
    }
    const sessionsByDay = new Map(pendingSessions);
    pendingSessions.clear();
    pendingSessionCount = 0;
    const days = [...new Set([...rowsByDay.keys(), ...sessionsByDay.keys()])].sort();
    for (const day of days) {
      const rows = rowsByDay.get(day) ?? [];
      const sess = sessionsByDay.get(day);
      try {
        let sessions: SessionRecord[] | undefined;
        if (sess && sess.size) {
          const salt = await saltFor(day, now, !isClosed(day, now));
          if (salt) {
            sessions = [...sess].map(([pre, s]) => ({ h: saltedHash(salt, pre), g: groupOf(s.client, s.probe, s.crawler), q: s.q, hs: s.hs, tools: s.tools, addr: s.addr }));
          }
        }
        if (!rows.length && !sessions?.length) continue;
        const file: UsageFile = { version: 2, flushed_at: now.toISOString(), day, rows: rows.map(([, r]) => r), ...(sessions?.length ? { sessions } : {}) };
        const pathname = `${BLOB_PREFIX}${day}/${now.getTime()}-${randomBytes(4).toString("hex")}.json`;
        await store.write(pathname, file, false);
        for (const [id, r] of rows) {
          const cur = pending.get(id);
          if (!cur) continue;
          cur.count -= r.count;
          if (cur.count <= 0) pending.delete(id);
        }
        written += rows.length + (sessions?.length ?? 0);
      } catch (e) {
        console.warn("[usage] flush failed:", String((e as any)?.message ?? e).slice(0, 200));
        if (sess && !isClosed(day, now)) restoreSessions(day, sess); // try again next time
      }
    }
    lastFlush = now.getTime(); // do not retry on every request
    return written;
  } finally {
    flushing = false;
    maybeCompact(now, env);
  }
}

function restoreSessions(day: string, sess: Map<string, PendingSession>): void {
  let m = pendingSessions.get(day);
  if (!m) pendingSessions.set(day, (m = new Map()));
  for (const [pre, s] of sess) {
    const cur = m.get(pre);
    if (!cur) {
      if (pendingSessionCount >= MAX_PENDING_SESSIONS) continue;
      m.set(pre, s);
      pendingSessionCount++;
      continue;
    }
    cur.probe ||= s.probe;
    cur.crawler ||= s.crawler;
    cur.client ||= s.client;
    cur.q += s.q;
    cur.hs += s.hs;
    for (const [t, n] of Object.entries(s.tools)) cur.tools[t] = (cur.tools[t] ?? 0) + n;
    for (const [a, n] of Object.entries(s.addr)) cur.addr[a] = (cur.addr[a] ?? 0) + n;
  }
}

function maybeCompact(now: Date, env: Env): void {
  if (compacting || now.getTime() - lastCompact < COMPACT_EVERY_MS) return;
  lastCompact = now.getTime();
  compacting = true;
  void compactUsage(now, env)
    .catch((e) => console.warn("[usage] compaction failed:", String((e as any)?.message ?? e).slice(0, 200)))
    .finally(() => {
      compacting = false;
    });
}

// ---------- closing a day: many small files -> one summary of counts, hashes and salt deleted ----------

const emptyGroup = (): GroupStats => ({ sessions: 0, questions: 0, handshakes: 0, tools: {} });

/** Distinct sessions of one day, reduced to counts (pure). Records with the same hash are one session. */
export function reduceSessions(records: SessionRecord[]): DaySessions {
  const merged = new Map<string, SessionRecord>();
  for (const r of records) {
    if (!r || typeof r.h !== "string" || !(CLIENT_GROUPS as readonly string[]).includes(r.g)) continue;
    const cur = merged.get(r.h);
    if (!cur) {
      merged.set(r.h, { h: r.h, g: r.g, q: r.q || 0, hs: r.hs || 0, tools: { ...(r.tools ?? {}) }, addr: { ...(r.addr ?? {}) } });
      continue;
    }
    cur.g = strongerGroup(cur.g, r.g);
    cur.q += r.q || 0;
    cur.hs += r.hs || 0;
    for (const [t, n] of Object.entries(r.tools ?? {})) cur.tools[t] = (cur.tools[t] ?? 0) + n;
    cur.addr = cur.addr ?? {};
    for (const [a, n] of Object.entries(r.addr ?? {})) cur.addr[a] = (cur.addr[a] ?? 0) + n;
  }
  const out: DaySessions = {
    total: 0,
    by_group: { directory_checks: emptyGroup(), crawlers: emptyGroup(), named_apps: emptyGroup(), unnamed: emptyGroup() },
    questions_per_session: { "0": 0, "1": 0, "2-5": 0, "6-20": 0, "21+": 0 },
    by_tool: {},
    by_address: {},
  };
  for (const s of merged.values()) {
    out.total++;
    if (s.g === "named_apps" || s.g === "unnamed") for (const [a, n] of Object.entries(s.addr ?? {})) if (n > 0) out.by_address![a] = (out.by_address![a] ?? 0) + 1;
    const g = out.by_group[s.g];
    g.sessions++;
    g.questions += s.q;
    g.handshakes += s.hs;
    out.questions_per_session[sessionBucket(s.q)]++;
    for (const [t, n] of Object.entries(s.tools)) {
      const gt = (g.tools[t] ??= { sessions: 0, questions: 0 });
      gt.sessions++;
      gt.questions += n;
      out.by_tool[t] = (out.by_tool[t] ?? 0) + 1;
    }
  }
  return out;
}

function addRows(into: Map<string, UsageRow>, rows: UsageRow[] | undefined): void {
  for (const r of rows ?? []) {
    if (!r || !Number.isFinite(r.count) || r.count <= 0) continue;
    const id = JSON.stringify([r.day, r.tool, r.country, r.key, r.status, r.client]);
    const cur = into.get(id);
    if (cur) cur.count += r.count;
    else into.set(id, { ...r });
  }
}

const SMALL_FILE = /^usage\/(\d{4}-\d{2}-\d{2})\/[^/]+\.json$/;
const SALT_FILE = /^usage-salt\/(\d{4}-\d{2}-\d{2})\.json$/;

export interface CompactResult {
  compacted: string[];
  deleted_files: number;
  deleted_salts: number;
  /** closed days still holding small files (the time budget ran out) */
  remaining: string[];
}

/** Close every finished day (at least CLOSE_GRACE_MS after its midnight UTC), oldest first, within a time budget: merge its small
 *  files into usage-daily/<day>.json (counts only), then delete the small files and the day's salt. Safe to run on several instances
 *  at once and to repeat. */
export async function compactUsage(
  now: Date = new Date(),
  env: Env = process.env,
  s: UsageStore = store,
  opts: { budgetMs?: number; maxDays?: number } = {},
): Promise<CompactResult> {
  const res: CompactResult = { compacted: [], deleted_files: 0, deleted_salts: 0, remaining: [] };
  if (!usageEnabled(env)) return res;
  const started = Date.now();
  const budget = opts.budgetMs ?? 20_000;
  const maxDays = opts.maxDays ?? 400;
  for (const d of [...salts.keys()]) if (isClosed(d, now)) salts.delete(d);
  const byDay = new Map<string, string[]>();
  for (const p of await s.list(BLOB_PREFIX)) {
    const m = SMALL_FILE.exec(p);
    if (!m || !isClosed(m[1], now)) continue;
    const list = byDay.get(m[1]) ?? [];
    list.push(p);
    byDay.set(m[1], list);
  }
  const days = [...byDay.keys()].sort();
  for (const day of days) {
    if (res.compacted.length >= maxDays || Date.now() - started > budget) {
      res.remaining.push(day);
      continue;
    }
    const path = `${DAILY_PREFIX}${day}.json`;
    const existing = await s.read<DailySummary>(path).catch(() => null);
    const already = new Set(existing?.merged ?? []);
    const names = byDay.get(day)!.filter((n) => !already.has(n));
    const rows = new Map<string, UsageRow>();
    addRows(rows, existing?.rows);
    const records: SessionRecord[] = [];
    const readOk: string[] = [];
    for (let i = 0; i < names.length; i += 16) {
      const got = await Promise.all(names.slice(i, i + 16).map((n) => s.read<UsageFile>(n).then((f) => [n, f] as const).catch(() => [n, null] as const)));
      for (const [n, f] of got) {
        if (!f || !Array.isArray(f.rows)) continue; // unreadable now: left for the next run
        readOk.push(n);
        addRows(rows, f.rows);
        if (Array.isArray(f.sessions)) records.push(...f.sessions);
      }
    }
    // Hashes can be merged into distinct sessions only before the day has a summary. Hashes in a late file are dropped (counts only
    // fall short), and deleted with the file.
    const sessions = existing ? existing.sessions : records.length ? reduceSessions(records) : null;
    const summary: DailySummary = {
      version: 2,
      day,
      compacted_at: now.toISOString(),
      merged: [...already, ...readOk].sort(),
      rows: [...rows.values()],
      sessions,
    };
    await s.write(path, summary, true);
    const toDelete = byDay.get(day)!.filter((n) => already.has(n) || readOk.includes(n));
    await s.del(toDelete);
    res.deleted_files += toDelete.length;
    res.compacted.push(day);
  }
  // Every closed day's salt is deleted, whether or not the day had files.
  const oldSalts = (await s.list(SALT_PREFIX)).filter((p) => {
    const m = SALT_FILE.exec(p);
    return m && isClosed(m[1], now) && !res.remaining.includes(m[1]);
  });
  await s.del(oldSalts);
  res.deleted_salts = oldSalts.length;
  return res;
}

// ---------- reading it back: GET /api/v1/usage ----------

type Named = { client: string; handshakes: number; questions: number };

export interface SessionTotals {
  total: number;
  directory_checks: number;
  /** search/AI/SEO crawlers and generic bots (not part of real_apps). Added 22 Oct 2026. */
  crawlers: number;
  /** named_apps + unnamed: everything that is not a directory check or a crawler */
  real_apps: number;
  named_apps: number;
  unnamed: number;
}

export interface UsageReport {
  enabled: boolean;
  service: string;
  message?: string;
  period?: { from: string; to: string; days: number };
  /** Real questions (tool calls) from outside, excluding handshakes and our own checks. The number to watch. */
  real_questions?: number;
  /** Hits on our API from search/AI/SEO crawlers and generic bots following links on public pages. Not questions: kept out of real_questions. */
  crawler_questions?: number;
  /** Connection handshakes (mcp_initialize) from outside. Not questions. */
  handshakes?: number;
  /** Legacy: every recorded row in the period, handshakes and older rows from our own checks included. */
  total_questions?: number;
  /** Legacy: total_questions minus older rows from our own named checks (handshakes included). See real_questions. */
  outside_questions?: number;
  own_checks?: { questions: number; clients: string[]; note: string };
  by_day?: {
    day: string;
    questions: number;
    outside_questions: number;
    /** real questions (see real_questions) that came back ok */
    answered: number;
    real_questions: number;
    /** The same real questions split by status (ok, bad_request, error, no_matches, ...), so a fall in the answered share can be told apart: a wrong request, a failing source or a place with no data. */
    real_by_status: Record<string, number>;
    /** crawler hits that day (not in real_questions) */
    crawler_questions: number;
    handshakes: number;
    sessions: SessionTotals | null;
  }[];
  /** Legacy: every row by tool, handshakes included. */
  by_tool?: { tool: string; questions: number }[];
  /** Real questions from outside, by tool. */
  questions_by_tool?: { tool: string; questions: number }[];
  /** Legacy name for by_country_asked_about (handshakes have no country). */
  by_country?: { country: string; questions: number }[];
  /** The country each question was ABOUT (the country parameter), never where the caller is. */
  by_country_asked_about?: { country: string; questions: number }[];
  by_status?: Record<string, number>;
  /** Legacy: every named client together. See clients. */
  by_client?: { client: string; questions: number }[];
  /** Named apps (MCP clientInfo.name or REST ?app=) that asked at least one real question in the period. Directory probes, crawlers
   *  and our own proofprice-* names are left out. Added 14 Nov 2026. */
  named_apps_asking?: number;
  /** The same count, week by week: distinct named outside apps that asked a real question in each 7-day block, newest first
   *  (block 0 = the last 7 days). Counts only, never names. Added 12 Dec 2026. */
  named_apps_by_week?: { from: string; to: string; named_apps: number }[];
  clients?: { directory_checks: Named[]; other_apps: Named[]; note: string };
  sessions?: SessionTotals & {
    days_with_data: number;
    questions_per_session: Record<SessionBucket, number>;
    by_tool: { tool: string; sessions: number }[];
    top_tools_by_group: Record<ClientGroup, { tool: string; sessions: number; questions: number }[]>;
    by_group: Record<ClientGroup, { sessions: number; questions: number; handshakes: number }>;
    note: string;
  };
  coverage?: { days: number; days_with_data: number; days_from_summaries: number; days_from_small_files: number; small_files_read: number; capped: boolean };
  top_unanswered?: { tool: string; country: string; key: string; status: string; questions: number }[];
  /** Real questions that were refused as a wrong request (status bad_request), most frequent first: shows which callers send wrong parameters, apart from places with no data. */
  top_bad_requests?: { tool: string; country: string; key: string; status: string; questions: number }[];
  /** Real questions that ended in our own error (status error), most frequent first, by tool and country: shows which tool to fix first for the directory health badge. */
  top_errors?: { tool: string; country: string; key: string; status: string; questions: number }[];
  /** Outside demand for the last 7 and 30 days: named apps, sessions per address, option calls, proof checks, referrers. */
  real_demand?: RealDemand;
  fields?: Record<string, string>;
  note: string;
}

export const OWN_CHECKS_NOTE =
  "Our own smoke test and monitors are no longer counted. Rows from our own checks that were recorded before this change are shown here, not as outside questions. Older smoke-test tool calls carried no app name, so a few may still sit in the outside number.";

export const USAGE_NOTE =
  "Anonymous aggregate counts only: no IP addresses, user agents or other identifiers are stored. Distinct visitors are counted per day with a one-way hash salted with a random value that changes every day and is deleted, together with the hashes, shortly after the day ends (UTC). Counts can fall a little short because tallies are batched in memory and written every few minutes.";

export const SESSIONS_NOTE =
  "A session is one visitor (IP address plus user agent, hashed with a salt that changes every UTC day) on one day. The same visitor on several days counts once per day, so totals over the period are visitor-days. Directory checks are known directory probes and health checkers; crawlers are search, AI-training and SEO robots; real apps are everything else.";

export const CLIENTS_NOTE = "Directory checks are known directory probes and health checkers (a list kept in lib/usage.ts); other apps are every other app name sent when connecting.";

export const FIELD_NOTES: Record<string, string> = {
  top_bad_requests: "Real questions refused as a wrong request (bad_request), most frequent first, by tool, country and place or item asked about. Tells callers who send wrong parameters apart from places with no data (top_unanswered).",
  top_errors: "Real questions that ended in an error on our side (status error), most frequent first, by tool, country and place or item asked about. The first rows are the best place to look for a source that needs a library copy (stale-if-error).",
  real_questions: "Tool calls from outside: the questions actually asked. Search/AI/SEO crawlers and bots are not included (see crawler_questions); AI fetchers started by a person are.",
  crawler_questions: "Hits from known web crawlers and bots that follow links on our public pages. Not questions, so not in real_questions.",
  handshakes: "Connection handshakes (mcp_initialize). An app connecting, not a question.",
  by_country_asked_about: "The country each question was about (its country parameter). Not the caller's location, which is never recorded.",
  by_country: "Old name for by_country_asked_about, kept for compatibility.",
  total_questions: "Old total: every recorded row, handshakes included. Use real_questions.",
  outside_questions: "Old total without our own checks, handshakes included. Use real_questions.",
  named_apps_by_week: "The same count week by week: distinct named outside apps that asked a real question in each 7-day block, newest first. Counts only, never names. A block that reaches back past the period shows only the days inside it.",
  named_apps_asking: "How many different apps that gave us their own name (MCP clientInfo.name, or ?app= / X-ProofPrice-App on REST) asked at least one real question in the period. Directory probes, crawlers and our own proofprice-* names are left out. An app name is software, never a person.",
  sessions: "Distinct anonymous visitors per day, summed over the period (visitor-days). Recorded from 21 Oct 2026.",
  real_demand: "Outside use over the last 7 and 30 days: distinct named apps, sessions per address (/api/mcp, /api/mcp/lite, REST), price checks with guard=true, baskets, plain-sentence questions, proof checks and top referrer host names. Our own callers, probes and crawlers are left out.",
};

const top = <T extends { questions: number }>(a: T[], n: number) => a.sort((x, y) => y.questions - x.questions).slice(0, n);

const totalsOf = (s: DaySessions): SessionTotals => ({
  total: s.total,
  directory_checks: s.by_group.directory_checks.sessions,
  crawlers: s.by_group.crawlers?.sessions ?? 0,
  real_apps: s.by_group.named_apps.sessions + s.by_group.unnamed.sessions,
  named_apps: s.by_group.named_apps.sessions,
  unnamed: s.by_group.unnamed.sessions,
});

// ---------- real demand: who outside uses it, through which address, with which options ----------

export interface DemandWindow {
  from: string;
  to: string;
  /** Distinct app names (clientInfo.name) that connected or asked, leaving out our own callers, directory probes and crawlers. */
  named_apps: number;
  /** The app names behind named_apps, most active first (at most 20). */
  named_app_names: string[];
  /** Distinct sessions (visitor-days of real apps) that asked at least one question, per address. */
  sessions_by_address: Record<UsageAddress, number>;
  /** Calls that used the option. */
  check_price_guard_calls: number;
  basket_calls: number;
  compare_calls: number;
  question_calls: number;
  /** Checks of a Signed Price Proof: through the API and on the /p/<proof> page. */
  proof_verifications: { api: number; page: number; total: number };
  /** Host names that sent visitors to a /p/<proof> page (the only page views the meter sees), most first. */
  top_referrers: { host: string; views: number }[];
}

export interface RealDemand {
  last_7_days: DemandWindow;
  last_30_days: DemandWindow;
  note: string;
}

export const REAL_DEMAND_NOTE =
  "Outside use only: our own checks, anything named proofprice-*, smoke tests, monitors, the librarian, directory probes and crawlers are left out. Sessions are visitor-days (see sessions). Guard, basket and question calls count calls that used that option, on any address. Page views are metered only on /p/<proof> pages, so referrers are those pages' referrers (host name only, never the address of the page). Counted from the day each meter was added; earlier days show zero.";

/** The real-demand block for the last 7 and 30 days ending at `now` (pure). Rows of demand:<kind> are the option tallies; every other
 *  row counts only for its app name. `sessions` is each day's distinct-session counts, where known. */
export function buildRealDemand(files: { rows?: UsageRow[] }[], sessions: Record<string, DaySessions>, now: Date = new Date()): RealDemand {
  const make = (days: number): DemandWindow => {
    const to = dayOf(now);
    const from = dayOf(new Date(now.getTime() - (days - 1) * 86400000));
    const apps = new Map<string, number>();
    const sums = { guard: 0, basket: 0, compare: 0, question: 0, api: 0, page: 0 };
    const refs = new Map<string, number>();
    for (const f of files) {
      for (const r of f.rows ?? []) {
        if (!r || r.day < from || r.day > to || !Number.isFinite(r.count) || r.count <= 0) continue;
        if (isOutsideApp(r.client)) apps.set(r.client, (apps.get(r.client) ?? 0) + r.count);
        if (!isDemandTool(r.tool)) continue;
        // a row written by an internal app or crawler is never counted (the recorder already skips them; this also cleans older or hand-made rows)
        if (r.client && !isOutsideApp(r.client)) continue;
        const kind = r.tool.slice(DEMAND_PREFIX.length);
        if (kind === "guard") sums.guard += r.count;
        else if (kind === "basket") sums.basket += r.count;
        else if (kind === "compare") sums.compare += r.count;
        else if (kind === "question") sums.question += r.count;
        else if (kind === "proof_verify_api") sums.api += r.count;
        else if (kind === "proof_page") sums.page += r.count;
        else if (kind === "referrer" && r.key) refs.set(r.key, (refs.get(r.key) ?? 0) + r.count);
      }
    }
    const byAddress: Record<UsageAddress, number> = { mcp: 0, lite: 0, rest: 0 };
    for (const [day, s] of Object.entries(sessions)) {
      if (day < from || day > to) continue;
      for (const [a, n] of Object.entries(s.by_address ?? {})) byAddress[usageAddress(a)] += n;
    }
    const names = [...apps].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      from,
      to,
      named_apps: names.length,
      named_app_names: names.slice(0, 20).map(([n]) => n),
      sessions_by_address: byAddress,
      check_price_guard_calls: sums.guard,
      basket_calls: sums.basket,
      compare_calls: sums.compare,
      question_calls: sums.question,
      proof_verifications: { api: sums.api, page: sums.page, total: sums.api + sums.page },
      top_referrers: [...refs].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([host, views]) => ({ host, views })),
    };
  };
  return { last_7_days: make(7), last_30_days: make(30), note: REAL_DEMAND_NOTE };
}

/** Totals over a set of usage files (pure). `sessions` holds each day's distinct-session counts, where known. */

/** Distinct named outside apps per 7-day block, newest block first. A block cut short by the period's start is still reported
 *  (its `from` is the first day inside the period), so the last block can be under 7 days. */
export function namedAppsByWeek(askedOnDay: Map<string, Set<string>>, to: string, days: number): { from: string; to: string; named_apps: number }[] {
  const end = new Date(`${to}T00:00:00Z`).getTime();
  const out: { from: string; to: string; named_apps: number }[] = [];
  for (let off = 0; off < days; off += 7) {
    const last = Math.min(days - 1, off + 6);
    const apps = new Set<string>();
    for (let i = off; i <= last; i++) for (const a of askedOnDay.get(dayOf(new Date(end - i * 86400000))) ?? []) apps.add(a);
    out.push({ from: dayOf(new Date(end - last * 86400000)), to: dayOf(new Date(end - off * 86400000)), named_apps: apps.size });
  }
  return out;
}

export function summariseUsage(
  files: { rows?: UsageRow[] }[],
  now: Date = new Date(),
  days = 30,
  topN = 20,
  extra: { sessions?: Record<string, DaySessions>; coverage?: UsageReport["coverage"] } = {},
): UsageReport {
  const to = dayOf(now);
  const from = dayOf(new Date(now.getTime() - (days - 1) * 86400000));
  const byDay = new Map<string, { questions: number; outside_questions: number; answered: number; real_questions: number; real_by_status: Record<string, number>; crawler_questions: number; handshakes: number }>();
  let ownTotal = 0;
  let real = 0;
  let crawlerQ = 0;
  let handshakes = 0;
  const ownClients = new Set<string>();
  const byTool = new Map<string, number>();
  const questionsByTool = new Map<string, number>();
  const byCountry = new Map<string, number>();
  const byStatus: Record<string, number> = {};
  const byClient = new Map<string, number>();
  const named = new Map<string, Named>();
  // for named_apps_by_week: which outside named apps asked a real question on which day (names stay in memory, only counts are reported)
  const askedOnDay = new Map<string, Set<string>>();
  const unanswered = new Map<string, { tool: string; country: string; key: string; status: string; questions: number }>();
  const errorRows = new Map<string, { tool: string; country: string; key: string; status: string; questions: number }>();
  const badRequests = new Map<string, { tool: string; country: string; key: string; status: string; questions: number }>();
  let total = 0;
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  for (const f of files) {
    for (const r of f.rows ?? []) {
      if (!r || r.day < from || r.day > to || !Number.isFinite(r.count) || r.count <= 0) continue;
      if (isDemandTool(r.tool)) continue; // real-demand tallies (real_demand below) are not questions and not in any other total
      total += r.count;
      const own = isOwnClient(r.client);
      const hs = isHandshake(r.tool);
      const crawl = !own && isCrawlerClient(r.client);
      if (own) {
        ownTotal += r.count;
        ownClients.add(r.client);
      }
      const d = byDay.get(r.day) ?? { questions: 0, outside_questions: 0, answered: 0, real_questions: 0, real_by_status: {}, crawler_questions: 0, handshakes: 0 };
      d.questions += r.count;
      if (!own) {
        d.outside_questions += r.count;
        if (crawl) {
          if (!hs) d.crawler_questions += r.count; // a crawler's connection handshake is neither a question nor a handshake
        } else if (hs) d.handshakes += r.count;
        else {
          d.real_questions += r.count;
          d.real_by_status[r.status] = (d.real_by_status[r.status] ?? 0) + r.count;
          if (r.status === "ok") d.answered += r.count;
        }
      }
      byDay.set(r.day, d);
      add(byTool, r.tool, r.count);
      if (!own) {
        if (crawl) {
          if (!hs) crawlerQ += r.count;
        } else if (hs) handshakes += r.count;
        else {
          real += r.count;
          add(questionsByTool, r.tool, r.count);
        }
      }
      if (r.country && !crawl) add(byCountry, r.country, r.count);
      byStatus[r.status] = (byStatus[r.status] ?? 0) + r.count;
      if (r.client && !own && !crawl) {
        add(byClient, r.client, r.count);
        const c = named.get(r.client) ?? { client: r.client, handshakes: 0, questions: 0 };
        if (hs) c.handshakes += r.count;
        else c.questions += r.count;
        named.set(r.client, c);
        if (!hs && !isDirectoryCheck(r.client) && !r.client.startsWith(OWN_APP_PREFIX)) {
          const set = askedOnDay.get(r.day) ?? new Set<string>();
          set.add(r.client);
          askedOnDay.set(r.day, set);
        }
      }
      if (r.status === "error" && !hs && !crawl && !own) {
        const id = JSON.stringify([r.tool, r.country, r.key]);
        const e = errorRows.get(id) ?? { tool: r.tool, country: r.country, key: r.key, status: r.status, questions: 0 };
        e.questions += r.count;
        errorRows.set(id, e);
      }
      if (r.status === "bad_request" && !hs && !crawl && !own) {
        const id = JSON.stringify([r.tool, r.country, r.key]);
        const b = badRequests.get(id) ?? { tool: r.tool, country: r.country, key: r.key, status: r.status, questions: 0 };
        b.questions += r.count;
        badRequests.set(id, b);
      }
      if (r.status !== "ok" && r.status !== "error" && r.status !== "bad_request" && !hs && !crawl) {
        const id = JSON.stringify([r.tool, r.country, r.key, r.status]);
        const u = unanswered.get(id) ?? { tool: r.tool, country: r.country, key: r.key, status: r.status, questions: 0 };
        u.questions += r.count;
        unanswered.set(id, u);
      }
    }
  }
  // sessions
  const sess = Object.entries(extra.sessions ?? {}).filter(([d]) => d >= from && d <= to);
  const all = reduceSessions([]); // an empty total to add days into
  for (const [, s] of sess) {
    all.total += s.total;
    for (const b of SESSION_BUCKETS) all.questions_per_session[b] += s.questions_per_session?.[b] ?? 0;
    for (const [t, n] of Object.entries(s.by_tool ?? {})) all.by_tool[t] = (all.by_tool[t] ?? 0) + n;
    for (const [a, n] of Object.entries(s.by_address ?? {})) all.by_address![a] = (all.by_address![a] ?? 0) + n;
    for (const g of CLIENT_GROUPS) {
      const src = s.by_group?.[g];
      if (!src) continue;
      const dst = all.by_group[g];
      dst.sessions += src.sessions;
      dst.questions += src.questions;
      dst.handshakes += src.handshakes;
      for (const [t, v] of Object.entries(src.tools ?? {})) {
        const dt = (dst.tools[t] ??= { sessions: 0, questions: 0 });
        dt.sessions += v.sessions;
        dt.questions += v.questions;
      }
    }
  }
  const sessionsByDay = new Map(sess);
  const dayList = [...new Set([...byDay.keys(), ...sessionsByDay.keys()])].sort();
  const emptyDay = { questions: 0, outside_questions: 0, answered: 0, real_questions: 0, real_by_status: {}, crawler_questions: 0, handshakes: 0 };
  const countries = top([...byCountry].map(([country, questions]) => ({ country, questions })), 50);
  const clientList = [...named.values()].sort((a, b) => b.questions + b.handshakes - (a.questions + a.handshakes));
  return {
    enabled: true,
    service: "ProofPrice usage",
    period: { from, to, days },
    real_questions: real,
    crawler_questions: crawlerQ,
    handshakes,
    total_questions: total,
    outside_questions: total - ownTotal,
    own_checks: { questions: ownTotal, clients: [...ownClients].sort(), note: OWN_CHECKS_NOTE },
    by_day: dayList.map((day) => {
      const s = sessionsByDay.get(day);
      return { day, ...(byDay.get(day) ?? emptyDay), sessions: s ? totalsOf(s) : null };
    }),
    by_tool: top([...byTool].map(([tool, questions]) => ({ tool, questions })), 50),
    questions_by_tool: top([...questionsByTool].map(([tool, questions]) => ({ tool, questions })), 50),
    by_country: countries,
    by_country_asked_about: countries.map((c) => ({ ...c })),
    by_status: byStatus,
    by_client: top([...byClient].map(([client, questions]) => ({ client, questions })), 20),
    named_apps_asking: clientList.filter((c) => c.questions > 0 && !isDirectoryCheck(c.client) && !c.client.startsWith(OWN_APP_PREFIX)).length,
    named_apps_by_week: namedAppsByWeek(askedOnDay, to, days),
    clients: {
      directory_checks: clientList.filter((c) => isDirectoryCheck(c.client)).slice(0, 30),
      other_apps: clientList.filter((c) => !isDirectoryCheck(c.client)).slice(0, 30),
      note: CLIENTS_NOTE,
    },
    sessions: {
      ...totalsOf(all),
      days_with_data: sess.length,
      questions_per_session: all.questions_per_session,
      by_tool: Object.entries(all.by_tool)
        .map(([tool, sessions]) => ({ tool, sessions }))
        .sort((a, b) => b.sessions - a.sessions)
        .slice(0, 50),
      top_tools_by_group: Object.fromEntries(
        CLIENT_GROUPS.map((g) => [
          g,
          Object.entries(all.by_group[g].tools)
            .map(([tool, v]) => ({ tool, ...v }))
            .sort((a, b) => b.sessions - a.sessions || b.questions - a.questions)
            .slice(0, 10),
        ]),
      ) as Record<ClientGroup, { tool: string; sessions: number; questions: number }[]>,
      by_group: Object.fromEntries(
        CLIENT_GROUPS.map((g) => [g, { sessions: all.by_group[g].sessions, questions: all.by_group[g].questions, handshakes: all.by_group[g].handshakes }]),
      ) as Record<ClientGroup, { sessions: number; questions: number; handshakes: number }>,
      note: SESSIONS_NOTE,
    },
    ...(extra.coverage ? { coverage: extra.coverage } : {}),
    real_demand: buildRealDemand(files, extra.sessions ?? {}, now),
    top_unanswered: top([...unanswered.values()], topN),
    top_bad_requests: top([...badRequests.values()], topN),
    top_errors: top([...errorRows.values()], topN),
    fields: FIELD_NOTES,
    note: USAGE_NOTE,
  };
}

/** The report for the last `days` days. Closes finished days first (within a time budget), then reads one summary per closed day
 *  and the small files of open days. When counting is off it says so and reads nothing. */
export async function usageReport(
  now: Date = new Date(),
  env: Env = process.env,
  s: UsageStore = store,
  opts: { days?: number; compactBudgetMs?: number } = {},
): Promise<UsageReport> {
  const days = opts.days ?? 30;
  if (!usageEnabled(env)) {
    return { enabled: false, service: "ProofPrice usage", message: "Usage counting is switched off, so there is nothing to report.", note: USAGE_NOTE };
  }
  try {
    await compactUsage(now, env, s, { budgetMs: opts.compactBudgetMs ?? 10_000 });
  } catch (e) {
    console.warn("[usage] compaction failed:", String((e as any)?.message ?? e).slice(0, 200));
  }
  const from = dayOf(new Date(now.getTime() - (days - 1) * 86400000));
  const to = dayOf(now);
  const inPeriod = (d: string) => d >= from && d <= to;

  const summaries = new Map<string, DailySummary>();
  const summaryNames = (await s.list(DAILY_PREFIX)).filter((p) => /^usage-daily\/\d{4}-\d{2}-\d{2}\.json$/.test(p) && inPeriod(p.slice(12, 22)));
  for (let i = 0; i < summaryNames.length; i += 10) {
    const got = await Promise.all(summaryNames.slice(i, i + 10).map((n) => s.read<DailySummary>(n).catch(() => null)));
    for (const f of got) if (f && Array.isArray(f.rows) && typeof f.day === "string") summaries.set(f.day, f);
  }
  const allSmall = (await s.list(BLOB_PREFIX)).filter((p) => {
    const m = SMALL_FILE.exec(p);
    return m && inPeriod(m[1]) && !summaries.get(m[1])?.merged?.includes(p);
  });
  const smallNames = allSmall.sort().reverse().slice(0, MAX_FILES_READ);
  const files: { rows?: UsageRow[] }[] = [...summaries.values()];
  const records = new Map<string, SessionRecord[]>();
  for (let i = 0; i < smallNames.length; i += 16) {
    const got = await Promise.all(smallNames.slice(i, i + 16).map((n) => s.read<UsageFile>(n).then((f) => [n, f] as const).catch(() => [n, null] as const)));
    for (const [n, f] of got) {
      if (!f || !Array.isArray(f.rows)) continue;
      files.push(f);
      const day = n.slice(6, 16);
      if (!summaries.has(day) && Array.isArray(f.sessions)) records.set(day, [...(records.get(day) ?? []), ...f.sessions]);
    }
  }
  const sessions: Record<string, DaySessions> = {};
  for (const [day, sum] of summaries) if (sum.sessions) sessions[day] = sum.sessions;
  for (const [day, recs] of records) sessions[day] = reduceSessions(recs);
  const smallDays = new Set(smallNames.map((n) => n.slice(6, 16)));
  const dataDays = new Set([...summaries.keys(), ...smallDays]);
  return summariseUsage(files, now, days, 20, {
    sessions,
    coverage: {
      days,
      days_with_data: dataDays.size,
      days_from_summaries: summaries.size,
      days_from_small_files: [...smallDays].filter((d) => !summaries.has(d)).length,
      small_files_read: smallNames.length,
      capped: allSmall.length > smallNames.length,
    },
  });
}
