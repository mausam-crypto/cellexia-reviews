/**
 * Cellexia Reviews — sitewide star-badge stats (SPEC-1.5 §2, SPEC-1.31 §3).
 *
 * `badgeStatsByHandles` resolves product handles to numeric Shopify product
 * ids and returns `{ average, count }` per handle, computed over PUBLISHED
 * reviews only. Resolution chain:
 *
 *   (a) the `productHandle` column on Review rows (one groupBy — reviews
 *       created by the storefront widget, CSV import and Bulk add carry it;
 *       storefront submissions from localized PDPs store translated handles
 *       there, so those act as organic aliases and are left alone),
 *   (b) for handles with no Review rows, one batched Admin API lookup via
 *       `resolveProducts` (import.server) — and the proven handle↔productId
 *       mapping is persisted back onto Review rows whose productHandle is
 *       NULL/empty (v1.8, SPEC-1.8 §5 audit #3), so those products resolve
 *       from the DB alone on every later request,
 *   (c) for handles STILL unresolved when the request carries a locale root
 *       prefix (SPEC-1.31 §3), a storefront JSON lookup —
 *       `https://{storefront host}{rootPrefix}products/{handle}.js` — which
 *       returns the locale-invariant product id for TRANSLATED URL handles
 *       that neither the DB nor the Admin `handle:"…"` query can ever match.
 *       The host is the shop's PRIMARY domain (v1.37.3 — language folders
 *       exist only there; the myshopify domain answers 404 for them unless
 *       it redirects), with the myshopify domain as the fallback. Positive
 *       hits cache under a ROOT-SCOPED key (two locales may translate
 *       different products to the same slug); failures land in a short-TTL
 *       negative cache and degrade to omission. This step never backfills
 *       Review.productHandle — that column stays Admin-proven canonical
 *       (v1.8 §5 audit #3).
 *
 * All three steps are fronted by a module-level in-memory handle→productId
 * cache (TTL 6 h, capped at 2 000 entries) — steps (a)/(b) under canonical
 * `shop:handle` keys, step (c) under root-scoped keys, plus step (c)'s
 * short-TTL negative cache. Averages and counts reuse `computeProductStats`
 * per product id, so the one-decimal rounding is identical to every other
 * stats surface (SPEC-1.5 §2 — do not fork the rounding).
 *
 * Handles that resolve to nothing — unknown products, or products without a
 * single PUBLISHED review — are simply omitted from the result.
 *
 * Diagnostics (SPEC-1.32 §2 step 3): `badgeStatsByHandles` accepts an
 * OPTIONAL, append-only `trace` hook — `(handle, step) => void` — invoked at
 * each resolution decision ("cache", "review-rows", "admin-api",
 * "storefront-json", "negative-cache", "storefront-skipped",
 * "storefront-unavailable", "unresolved")
 * so the Badge doctor can render the exact path every handle took. Default
 * undefined; existing callers are byte-for-byte unaffected, and a throwing
 * hook is swallowed (the hook observes resolution, it never participates).
 */
import type { AdminApiContext as BaseAdminApiContext } from "@shopify/shopify-app-remix/server";
import prisma from "~/db.server";
import type { BadgeStatsDTO } from "~/types/cellexia";
import { resolveProducts } from "./import.server";
import { computeProductStats } from "./reviews.server";

/**
 * Admin client accepted by this module. The app enables `future.removeRest`
 * (app/shopify.server.ts), so admin contexts lack REST; this module only
 * needs `graphql`, so accept exactly that — contexts with and without REST
 * both satisfy it structurally. `null` skips the Admin API fallback (the
 * DB-backed resolution still answers).
 */
export type AdminClient = Pick<BaseAdminApiContext, "graphql">;

/**
 * Handle shape accepted for badge lookups, single-sourced here for the route
 * and the Badge doctor (v1.37.3). Canonical handles are ASCII, but a
 * TRANSLATED handle keeps the script of its language (Japanese, Arabic,
 * Greek…), and the old ASCII-only shape silently dropped every such card. So:
 * letters, digits and combining marks of any script, plus hyphens, 1–255
 * characters, already lowercased. Nothing that can change the meaning of a
 * URL path or a cache key passes (no slash, dot, percent, colon or space).
 */
const HANDLE_RE = /^[\p{L}\p{N}\p{M}-]{1,255}$/u;

/** Handles the Admin `handle:"…"` lookup of step (b) can express. */
const ASCII_HANDLE_RE = /^[a-z0-9-]{1,255}$/;

/** True for a lowercased string with the handle shape above. */
export function isBadgeHandle(value: unknown): value is string {
  return typeof value === "string" && HANDLE_RE.test(value);
}

/**
 * Resolution-decision labels the optional trace hook receives (SPEC-1.32 §2
 * step 3), in chain order:
 *
 *   - "cache"              canonical or root-scoped handle-cache hit
 *   - "review-rows"        resolved by step (a), Review.productHandle rows
 *   - "admin-api"          resolved by step (b), the batched Admin lookup
 *   - "storefront-json"    resolved by step (c), `{root}products/{handle}.js`
 *   - "negative-cache"     step (c) skipped — the storefront recently said
 *                          "no such product" for this handle
 *   - "storefront-skipped" step (c) skipped — per-request fresh cap, the
 *                          process-wide in-flight ceiling (SPEC-1.31 §3) or
 *                          the rate-limit pause (v1.37.3)
 *   - "storefront-unavailable" step (c) got no answer (timeout, 429, 403,
 *                          5xx…), now or within the last minute (v1.37.3)
 *   - "unresolved"         final: no product id found, handle omitted
 *
 * "storefront-skipped" and "storefront-unavailable" mean the omission is
 * TRANSIENT — the route uses them to keep such an answer out of long caches.
 *
 * A handle may receive several labels ("negative-cache" then "unresolved");
 * the last one is the outcome. Handles that resolve but have zero PUBLISHED
 * reviews keep their resolution label and are simply absent from the result.
 */
export type BadgeTraceStep =
  | "cache"
  | "review-rows"
  | "admin-api"
  | "storefront-json"
  | "negative-cache"
  | "storefront-skipped"
  | "storefront-unavailable"
  | "unresolved";

/** The optional trace hook (SPEC-1.32 §2 step 3). */
export type BadgeTrace = (handle: string, step: BadgeTraceStep) => void;

/** Hard cap on handles per request (SPEC-1.5 §2). */
export const MAX_BADGE_HANDLES = 48;

/** Locale segment shape accepted for the `root` param (SPEC-1.31 §2). */
const ROOT_SEGMENT_RE = /^[a-z]{2,3}(-[a-z]{2,4})?$/;

/**
 * Normalizes the widget's `root` query param into a locale root prefix
 * (SPEC-1.31 §2): trim, strip leading/trailing slashes, lowercase; valid
 * iff a bare locale segment (`fr`, `pt-br`) remains → `"/fr/"`. Anything
 * else → null, and the route IGNORES an invalid root (never an error) —
 * badges keep answering with canonical-only resolution.
 */
export function normalizeBadgeRoot(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const segment = raw.trim().replace(/^\/+/, "").replace(/\/+$/, "").toLowerCase();
  return ROOT_SEGMENT_RE.test(segment) ? `/${segment}/` : null;
}

/** handle→productId cache entries live for 6 hours (SPEC-1.5 §2). */
const HANDLE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** Cache size cap (SPEC-1.5 §2). */
const HANDLE_CACHE_MAX_ENTRIES = 2000;

/** Step (c) storefront lookup timeout (SPEC-1.31 §3). */
const STOREFRONT_TIMEOUT_MS = 5000;

/** Step (c) storefront fetches in flight at once PER REQUEST (SPEC-1.31 §3). */
const STOREFRONT_MAX_IN_FLIGHT = 6;

/** Step (c) "no such product" answers are remembered for 10 minutes (SPEC-1.31 §3). */
const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * A storefront that could not ANSWER (timeout, 403/429/5xx, unreadable body)
 * is retried much sooner than one that answered "no such product": the miss
 * says nothing about the handle, and remembering it for the full negative
 * TTL would hide a real product's stars for ten minutes after one hiccup.
 */
const UNAVAILABLE_CACHE_TTL_MS = 60 * 1000;

/**
 * After the storefront answers 429, no fresh lookup is sent for this shop
 * for this long (v1.37.3, measured: Shopify rate-limits a burst of product
 * JSON requests per IP, without a Retry-After). Asking on would only extend
 * the limit; the handles are skipped — not remembered as misses — and
 * resolve on the first request after the pause.
 */
const RATE_LIMIT_PAUSE_MS = 30 * 1000;

/** The shop's primary domain is re-read from the Admin API every 6 hours. */
const STOREFRONT_HOST_TTL_MS = 6 * 60 * 60 * 1000;

/** A failed primary-domain read is retried after 5 minutes. */
const STOREFRONT_HOST_RETRY_MS = 5 * 60 * 1000;

/**
 * v1.31 review hardening (SPEC-1.31 §3): one signed badges request must not
 * amplify into an unbounded outbound fan-out. Two independent ceilings:
 *
 * - PER REQUEST, at most this many FRESH (neither cached nor negative-
 *   cached) storefront lookups run; the rest are omitted this time and
 *   resolve on later requests as the caches warm. Sized above any real
 *   card grid's first cold view while capping an attacker who randomizes
 *   48 junk handles per request.
 * - PROCESS-WIDE, at most STOREFRONT_GLOBAL_MAX_IN_FLIGHT step (c) fetches
 *   run concurrently across ALL requests. Lookups that would exceed it are
 *   SKIPPED (omitted — deliberately NOT negative-cached: saturation is
 *   transient and must not hide badges for the 10-minute negative TTL).
 *
 * Worst case per request: ceil(16/6) = 3 chunks × 5 s ≈ 15 s (the 5 s budget
 * covers BOTH hosts a handle may be asked on — v1.37.3), ≤ 12 sockets
 * process-wide no matter how many requests are in flight.
 */
const STOREFRONT_MAX_FRESH_PER_REQUEST = 16;
const STOREFRONT_GLOBAL_MAX_IN_FLIGHT = 12;
let storefrontInFlight = 0;

/** Step (c) follows at most this many redirect hops (SPEC-1.31 §3). */
const STOREFRONT_MAX_REDIRECTS = 2;

interface HandleCacheEntry {
  productId: string;
  expiresAt: number;
}

/**
 * Module-level handle→productId cache keyed `shop:handle`. Insertion-ordered
 * Map with FIFO eviction at the cap; entries expire lazily after the TTL.
 * A handle keeps pointing at the same product for its lifetime, and a stale
 * mapping only ever yields count 0 (→ the handle is omitted), so the long
 * TTL is safe. Per Node.js process, like the rate limiter — the multi-
 * instance caveat in ratelimit.server.ts applies here too (each instance
 * warms its own cache; correctness is unaffected).
 */
const handleCache = new Map<string, HandleCacheEntry>();

function cacheKey(shop: string, handle: string): string {
  return `${shop}:${handle}`;
}

/**
 * Root-scoped key for storefront-resolved entries (step (c), SPEC-1.31 §3).
 * Scoping is collision safety: two locales may translate DIFFERENT products
 * to the same slug. `rootPrefix` contains slashes, which the shop-domain and
 * handle charsets both exclude, so the two key spaces cannot collide.
 */
function rootCacheKey(shop: string, rootPrefix: string, handle: string): string {
  return `${shop}:${rootPrefix}:${handle}`;
}

function cacheGet(key: string): string | null {
  const entry = handleCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    handleCache.delete(key);
    return null;
  }
  return entry.productId;
}

function cacheSet(key: string, productId: string): void {
  if (!handleCache.has(key) && handleCache.size >= HANDLE_CACHE_MAX_ENTRIES) {
    // FIFO eviction: drop the oldest inserted entry to stay under the cap.
    const oldest = handleCache.keys().next();
    if (!oldest.done) handleCache.delete(oldest.value);
  }
  handleCache.set(key, { productId, expiresAt: Date.now() + HANDLE_CACHE_TTL_MS });
}

/**
 * Negative cache for step (c): root-scoped keys whose storefront lookup
 * found no product — re-requested handles skip the storefront fetch until
 * the entry expires (SPEC-1.31 §3). Short TTL: a product published (or a
 * locale added) mid-window shows badges within 10 minutes; a storefront that
 * could not answer at all is retried after UNAVAILABLE_CACHE_TTL_MS. Same
 * FIFO-cap pattern and multi-instance caveat as handleCache above.
 */
type NegativeKind = "not-found" | "unavailable";

const negativeCache = new Map<string, { kind: NegativeKind; expiresAt: number }>();

/** The remembered miss for a key, or null when there is none (or it expired). */
function negativeCacheGet(key: string): NegativeKind | null {
  const entry = negativeCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    negativeCache.delete(key);
    return null;
  }
  return entry.kind;
}

function negativeCacheSet(key: string, kind: NegativeKind): void {
  if (!negativeCache.has(key) && negativeCache.size >= HANDLE_CACHE_MAX_ENTRIES) {
    const oldest = negativeCache.keys().next();
    if (!oldest.done) negativeCache.delete(oldest.value);
  }
  const ttlMs = kind === "not-found" ? NEGATIVE_CACHE_TTL_MS : UNAVAILABLE_CACHE_TTL_MS;
  negativeCache.set(key, { kind, expiresAt: Date.now() + ttlMs });
}

/** shop → end of its rate-limit pause (see RATE_LIMIT_PAUSE_MS). */
const rateLimitedUntil = new Map<string, number>();

function rateLimitPaused(shop: string): boolean {
  const until = rateLimitedUntil.get(shop);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    rateLimitedUntil.delete(shop);
    return false;
  }
  return true;
}

function pauseForRateLimit(shop: string): void {
  if (rateLimitedUntil.size >= HANDLE_CACHE_MAX_ENTRIES) rateLimitedUntil.clear();
  rateLimitedUntil.set(shop, Date.now() + RATE_LIMIT_PAUSE_MS);
}

/**
 * True for a host name the app may fetch: a public DNS name, never an IP
 * literal (any notation), a single-label name or an internal suffix. The
 * hosts checked here come from Shopify (the HMAC-proven shop domain, the
 * Admin API's primary domain, a storefront redirect), so this is the second
 * line of defense, not the first.
 */
function isPublicHost(host: string): boolean {
  if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return false;
  if (host.startsWith(".") || host.includes("..")) return false;
  // The last label must be alphabetic: rules out dotted, decimal and hex IPv4.
  if (!/\.[a-z][a-z0-9-]*$/.test(host)) return false;
  return !/(^|\.)(localhost|local|internal|home\.arpa)$/.test(host);
}

const SHOP_PRIMARY_DOMAIN_QUERY = `#graphql
  query CellexiaShopPrimaryDomain {
    shop {
      primaryDomain {
        host
      }
    }
  }`;

interface StorefrontHostEntry {
  host: Promise<string | null>;
  expiresAt: number;
}

/**
 * shop → primary-domain host, read once per TTL per process. The PROMISE is
 * cached, so concurrent cold requests share one Admin query. Same FIFO cap
 * as the handle caches.
 */
const storefrontHostCache = new Map<string, StorefrontHostEntry>();

/**
 * The shop's primary domain (`cellexialabs.com`) from the Admin API, or null
 * when it cannot be read — no Admin client, a failed query, or a host that
 * is not a public name. A failure is retried after STOREFRONT_HOST_RETRY_MS.
 *
 * Why step (c) needs it (v1.37.3, measured on the live store): language
 * folders (`/sv/`, `/fr/`…) belong to the storefront's primary domain. A
 * myshopify domain that does not redirect there serves the store in its
 * default language only and answers 404 for every `/sv/products/….js` — so
 * looking translated handles up on `https://{shop}` resolved none of them.
 */
function primaryStorefrontHost(shop: string, admin: AdminClient | null): Promise<string | null> {
  const cached = storefrontHostCache.get(shop);
  if (cached && cached.expiresAt > Date.now()) return cached.host;
  if (!admin) return Promise.resolve(null);

  // The entry exists before the read starts, so a failed read can shorten
  // its own lifetime. The promise never rejects.
  const entry: StorefrontHostEntry = {
    expiresAt: Date.now() + STOREFRONT_HOST_TTL_MS,
    host: Promise.resolve(null),
  };
  entry.host = (async () => {
    try {
      const response = await admin.graphql(SHOP_PRIMARY_DOMAIN_QUERY);
      const body = (await response.json()) as {
        data?: { shop?: { primaryDomain?: { host?: unknown } | null } | null };
      };
      const raw = body?.data?.shop?.primaryDomain?.host;
      const host = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (host && isPublicHost(host)) return host;
      console.error("[cellexia] shop primary domain missing from the Admin API answer");
    } catch (error) {
      console.error("[cellexia] shop primary domain lookup failed", error);
    }
    entry.expiresAt = Date.now() + STOREFRONT_HOST_RETRY_MS;
    return null;
  })();
  if (!storefrontHostCache.has(shop) && storefrontHostCache.size >= HANDLE_CACHE_MAX_ENTRIES) {
    const oldest = storefrontHostCache.keys().next();
    if (!oldest.done) storefrontHostCache.delete(oldest.value);
  }
  storefrontHostCache.set(shop, entry);
  return entry.host;
}

/**
 * Hosts step (c) asks, in order: the primary domain, then the myshopify
 * domain (the only one known without the Admin API; it also covers a primary
 * domain the app server cannot reach).
 */
async function storefrontHosts(shop: string, admin: AdminClient | null): Promise<string[]> {
  const primary = await primaryStorefrontHost(shop, admin);
  return primary && primary !== shop ? [primary, shop] : [shop];
}

/** At most one "storefront did not answer" log line per shop per 10 minutes. */
const UNAVAILABLE_LOG_INTERVAL_MS = 10 * 60 * 1000;
const unavailableLoggedAt = new Map<string, number>();

function logStorefrontUnavailable(shop: string, host: string, reason: string): void {
  const now = Date.now();
  const last = unavailableLoggedAt.get(shop);
  if (last !== undefined && now - last < UNAVAILABLE_LOG_INTERVAL_MS) return;
  if (unavailableLoggedAt.size >= HANDLE_CACHE_MAX_ENTRIES) unavailableLoggedAt.clear();
  unavailableLoggedAt.set(shop, now);
  console.error(
    `[cellexia] storefront product lookup got no usable answer from ${host} (${reason}) — ` +
      "card stars on translated pages are missing until it answers",
  );
}

/**
 * A storefront answer: the product id, "no such product", "slow down" (429)
 * or no usable answer.
 */
type StorefrontAnswer = { productId: string } | "not-found" | "rate-limited" | "unavailable";

/**
 * Step (c) single lookup on one host: `GET https://{host}{rootPrefix}products/
 * {handle}.js` (SPEC-1.31 §3). SSRF boundary: every URL token is verified —
 * `host` is the HMAC-proven shop domain or the Admin API's primary domain
 * (and passed isPublicHost), `rootPrefix` matched ROOT_SEGMENT_RE
 * (normalizeBadgeRoot), `handle` matched HANDLE_RE and is percent-encoded — so
 * the INITIAL target is provably this shop's own storefront. Redirects are
 * followed MANUALLY (review hardening): Shopify's myshopify→primary-domain
 * hop keeps the path, so each hop must stay https on the default port, land
 * on a public host name and keep the EXACT original path — a merchant-crafted
 * URL redirect (e.g. to a metadata IP) fails those checks. ≤
 * STOREFRONT_MAX_REDIRECTS hops.
 *
 * Returns the id for a 200 whose JSON body carries a positive integer `id`;
 * "not-found" for a 404 (the ordinary unknown-handle outcome);
 * "rate-limited" for a 429; "unavailable" for everything else (other
 * statuses, a refused redirect, bad body, timeout, network error). `fail`
 * receives the reason for the last two. Non-200 bodies are
 * cancelled so undici releases the socket immediately instead of holding it
 * until GC (review hardening).
 */
async function fetchStorefrontProductId(
  host: string,
  rootPrefix: string,
  handle: string,
  signal: AbortSignal,
  fail: (reason: string) => void,
): Promise<StorefrontAnswer> {
  const path = `${rootPrefix}products/${encodeURIComponent(handle)}.js`;
  const samePath = (pathname: string): boolean => {
    // Compared decoded: a hop may spell the same escapes in another case.
    try {
      return decodeURIComponent(pathname) === decodeURIComponent(path);
    } catch {
      return false;
    }
  };
  const drain = (response: Response) => {
    response.body?.cancel().catch(() => {});
  };
  try {
    let url = `https://${host}${path}`;
    for (let hop = 0; hop <= STOREFRONT_MAX_REDIRECTS; hop += 1) {
      const response = await fetch(url, { signal, redirect: "manual" });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        drain(response);
        let next: URL | null = null;
        try {
          next = location && hop < STOREFRONT_MAX_REDIRECTS ? new URL(location, url) : null;
        } catch {
          next = null;
        }
        if (
          !next ||
          next.protocol !== "https:" ||
          next.port !== "" ||
          !isPublicHost(next.hostname.toLowerCase()) ||
          !samePath(next.pathname)
        ) {
          fail(`HTTP ${response.status} redirect not followed`);
          return "unavailable";
        }
        url = next.href;
        continue;
      }
      if (response.status === 404) {
        drain(response);
        return "not-found";
      }
      if (response.status === 429) {
        drain(response);
        fail("HTTP 429, rate limited");
        return "rate-limited";
      }
      if (response.status !== 200) {
        drain(response);
        fail(`HTTP ${response.status}`);
        return "unavailable";
      }
      const body = (await response.json()) as { id?: unknown };
      const id = body?.id;
      if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
        fail("HTTP 200 without a product id");
        return "unavailable";
      }
      return { productId: String(id) };
    }
    return "unavailable";
  } catch {
    fail(signal.aborted ? `no answer within ${STOREFRONT_TIMEOUT_MS / 1000} s` : "network error or unreadable body");
    return "unavailable";
  }
}

/**
 * Step (c) for one handle: ask each storefront host in turn, inside ONE
 * STOREFRONT_TIMEOUT_MS budget. A host that ANSWERS settles it — a product
 * id, "not-found" (the primary domain saying 404 is the truth shoppers see;
 * asking the myshopify domain too would only double the cost of every
 * unknown handle) or "rate-limited" (both domains share Shopify's limiter,
 * so asking the other one only prolongs it). Only a host that could not
 * answer hands over to the next.
 */
async function lookupStorefrontProductId(
  shop: string,
  hosts: string[],
  rootPrefix: string,
  handle: string,
): Promise<StorefrontAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STOREFRONT_TIMEOUT_MS);
  try {
    for (const host of hosts) {
      if (controller.signal.aborted) break;
      const answer = await fetchStorefrontProductId(host, rootPrefix, handle, controller.signal, (reason) =>
        logStorefrontUnavailable(shop, host, reason),
      );
      if (answer !== "unavailable") return answer;
    }
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Star-badge stats for up to MAX_BADGE_HANDLES product handles (SPEC-1.5 §2).
 *
 * Returns a record keyed by the requested (lowercased) handle; only handles
 * with at least one PUBLISHED review appear. Admin API failures degrade to
 * "those handles are omitted" — DB-resolved handles still answer, and the
 * function only throws on database errors (the route maps those to a 500).
 *
 * `trace` (SPEC-1.32 §2 step 3) is append-only and OPTIONAL — see BadgeTrace.
 * Undefined (every pre-1.32 caller) means zero behavior change; defined, it
 * is called with (handle, step) at each resolution decision and its errors
 * are swallowed so a diagnostic hook can never alter resolution.
 */
export async function badgeStatsByHandles(
  shop: string,
  admin: AdminClient | null,
  handles: string[],
  rootPrefix: string | null = null,
  trace?: BadgeTrace,
): Promise<Record<string, BadgeStatsDTO>> {
  const note = (handle: string, step: BadgeTraceStep): void => {
    if (!trace) return;
    try {
      trace(handle, step);
    } catch {
      // Observability only — a throwing hook must not break badge answers.
    }
  };
  // Defensive re-validation — the route already enforces this contract.
  const wanted: string[] = [];
  for (const raw of Array.isArray(handles) ? handles : []) {
    if (typeof raw !== "string") continue;
    const handle = raw.trim().toLowerCase();
    if (!isBadgeHandle(handle) || wanted.includes(handle)) continue;
    wanted.push(handle);
    if (wanted.length >= MAX_BADGE_HANDLES) break;
  }
  if (wanted.length === 0) return {};

  // Defensive re-normalization of the locale root too (SPEC-1.31 §2/§3) —
  // step (c) interpolates it into a URL, so only the normalizer's exact
  // `/fr/` shape may pass; anything else falls back to canonical-only.
  const root = rootPrefix === null ? null : normalizeBadgeRoot(rootPrefix);

  const productIdByHandle = new Map<string, string>();

  // Cache pass — the canonical key first, then the root-scoped key on
  // localized requests (SPEC-1.31 §3).
  const uncached: string[] = [];
  for (const handle of wanted) {
    const cached =
      cacheGet(cacheKey(shop, handle)) ??
      (root ? cacheGet(rootCacheKey(shop, root, handle)) : null);
    if (cached) {
      productIdByHandle.set(handle, cached);
      note(handle, "cache");
    } else uncached.push(handle);
  }

  // (a) Review.productHandle rows. Any status is fine for RESOLUTION — a
  // handle recorded on any review row identifies the product; the stats
  // below then count PUBLISHED reviews only.
  if (uncached.length > 0) {
    const rows = await prisma.review.groupBy({
      by: ["productHandle", "productId"],
      where: { shop, productHandle: { in: uncached } },
      _count: { _all: true },
    });
    // A handle normally maps to exactly one product; on dirty data (e.g. a
    // re-used handle in old imports) the productId with the most rows wins,
    // with a deterministic tie-break.
    const best = new Map<string, { productId: string; rows: number }>();
    for (const row of rows) {
      const handle = row.productHandle;
      if (!handle) continue;
      const count = row._count._all;
      const current = best.get(handle);
      if (
        !current ||
        count > current.rows ||
        (count === current.rows && row.productId < current.productId)
      ) {
        best.set(handle, { productId: row.productId, rows: count });
      }
    }
    for (const [handle, hit] of best) {
      productIdByHandle.set(handle, hit.productId);
      cacheSet(cacheKey(shop, handle), hit.productId);
      note(handle, "review-rows");
    }
  }

  // (b) Batched Admin API fallback for handles with no Review rows (products
  // whose reviews predate the productHandle column, or have none yet).
  // Only ASCII handles: resolveProducts strips every other character, so a
  // translated handle in another script could never match there.
  const unresolved = wanted.filter(
    (handle) => !productIdByHandle.has(handle) && ASCII_HANDLE_RE.test(handle),
  );
  if (unresolved.length > 0 && admin) {
    try {
      const resolved = await resolveProducts(
        admin,
        unresolved.map((handle) => ({ handle })),
      );
      for (const handle of unresolved) {
        const product = resolved.get(handle);
        if (product) {
          productIdByHandle.set(handle, product.id);
          cacheSet(cacheKey(shop, handle), product.id);
          note(handle, "admin-api");
        }
      }
      // SPEC-1.8 §5 audit #3: a product whose Review rows ALL have a NULL
      // productHandle (pre-1.5 data, or imports that only carried product
      // ids) lands here on every badge request. The Admin API just proved
      // the mapping in both directions (handle ↔ productId), so persist the
      // handle back onto those rows: the next request resolves from the DB
      // alone — no Admin API dependency, and badges keep working even when
      // the offline admin client is unavailable later. Failures are
      // non-fatal (this request already has its mapping in memory).
      for (const handle of unresolved) {
        const product = resolved.get(handle);
        if (!product) continue;
        try {
          await prisma.review.updateMany({
            where: {
              shop,
              productId: product.id,
              OR: [{ productHandle: null }, { productHandle: "" }],
            },
            data: { productHandle: product.handle || handle },
          });
        } catch (error) {
          console.error("[cellexia] badge productHandle backfill failed", error);
        }
      }
    } catch (error) {
      // Unknown handles are omitted by contract — a failed Shopify lookup
      // degrades to exactly that instead of failing the whole response.
      console.error("[cellexia] badge handle lookup failed", error);
    }
  }

  // (c) Storefront JSON lookup for handles STILL unresolved on localized
  // requests (SPEC-1.31 §3): `{root}products/{translated-handle}.js` on the
  // shop's primary domain serves the locale-invariant product id for
  // translated URL handles, which neither the DB (canonical/organic handles)
  // nor the Admin `handle:"…"` query can match. Positive hits cache
  // root-scoped; failures go to the negative cache and the handle is
  // omitted. No Review.productHandle backfill from this step — that column
  // stays Admin-proven canonical (v1.8 §5 audit #3).
  if (root) {
    // Review hardening: cap FRESH lookups per request — the tail is omitted
    // this time and resolves on later requests as the caches warm. (v1.32:
    // split from one filter().slice() chain only so the trace hook can label
    // negative-cache and fresh-cap skips — same predicates, same order.)
    const eligible: string[] = [];
    for (const handle of wanted) {
      if (productIdByHandle.has(handle)) continue;
      const miss = negativeCacheGet(rootCacheKey(shop, root, handle));
      if (miss === "not-found") note(handle, "negative-cache");
      else if (miss === "unavailable") note(handle, "storefront-unavailable");
      else eligible.push(handle);
    }
    // v1.37.3: while the storefront is rate-limiting this shop, send nothing.
    const fresh = rateLimitPaused(shop) ? 0 : STOREFRONT_MAX_FRESH_PER_REQUEST;
    const pending = eligible.slice(0, fresh);
    for (const handle of eligible.slice(fresh)) {
      note(handle, "storefront-skipped");
    }
    // Read (or reuse) the primary domain only when something needs it.
    const hosts = pending.length > 0 ? await storefrontHosts(shop, admin) : [];
    // Chunked so at most STOREFRONT_MAX_IN_FLIGHT fetches run at once for
    // THIS request; storefrontInFlight caps the whole process — a lookup
    // that would exceed it is skipped WITHOUT a negative-cache entry
    // (saturation is transient; a miss recorded here would hide a real
    // product's badges for the whole negative TTL).
    for (let i = 0; i < pending.length; i += STOREFRONT_MAX_IN_FLIGHT) {
      await Promise.all(
        pending.slice(i, i + STOREFRONT_MAX_IN_FLIGHT).map(async (handle) => {
          // A 429 on an earlier lookup of this very request stops the rest.
          if (storefrontInFlight >= STOREFRONT_GLOBAL_MAX_IN_FLIGHT || rateLimitPaused(shop)) {
            note(handle, "storefront-skipped");
            return;
          }
          storefrontInFlight += 1;
          try {
            const answer = await lookupStorefrontProductId(shop, hosts, root, handle);
            if (typeof answer === "object") {
              productIdByHandle.set(handle, answer.productId);
              cacheSet(rootCacheKey(shop, root, handle), answer.productId);
              note(handle, "storefront-json");
            } else if (answer === "rate-limited") {
              // Not remembered per handle: the pause covers the whole shop.
              pauseForRateLimit(shop);
              note(handle, "storefront-unavailable");
            } else {
              negativeCacheSet(rootCacheKey(shop, root, handle), answer);
              if (answer === "unavailable") note(handle, "storefront-unavailable");
            }
          } finally {
            storefrontInFlight -= 1;
          }
        }),
      );
    }
  }

  // Trace epilogue (SPEC-1.32 §2 step 3): every requested handle that ends
  // the chain without a product id is omitted — that is its final decision.
  if (trace) {
    for (const handle of wanted) {
      if (!productIdByHandle.has(handle)) note(handle, "unresolved");
    }
  }

  if (productIdByHandle.size === 0) return {};

  // Stats per unique product id, with the exact computeProductStats rounding.
  const uniqueIds = [...new Set(productIdByHandle.values())];
  const statsList = await Promise.all(
    uniqueIds.map((productId) => computeProductStats(shop, productId)),
  );
  const statsById = new Map(statsList.map((stats) => [stats.id, stats]));

  const badges: Record<string, BadgeStatsDTO> = {};
  for (const [handle, productId] of productIdByHandle) {
    const stats = statsById.get(productId);
    if (stats && stats.count > 0) {
      badges[handle] = { average: stats.average, count: stats.count };
    }
  }
  return badges;
}
