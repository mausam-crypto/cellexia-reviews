// Server tests for SPEC-1.31 §3/§4 — translated-handle badge resolution
// against the REAL badges.server.ts (db + fetch stubbed, dev-tests README
// conventions). Module-level caches persist across scenarios in this one
// process: every scenario runs under its OWN shop domain so nothing bleeds,
// and S3/S4/S5 exploit the persistence deliberately (cache scenarios).
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Forward slashes throughout: ROOT is embedded into generated entry
// files as a module specifier, where Windows backslashes would form
// invalid escapes. Node accepts forward slashes on every platform.
const ROOT = path.resolve(HERE, "..", "..").split(path.sep).join("/");
const require = createRequire(path.join(ROOT, "package.json"));
const esbuild = require("esbuild");
const fs = require("fs");

fs.writeFileSync(
  path.join(HERE, "bl-translate-stub.js"),
  `export async function translateReviews() { return {}; }`,
);
fs.writeFileSync(
  path.join(HERE, "bl-shopify-stub.js"),
  `export const unauthenticated = { admin: async () => ({ admin: null }) };`,
);
fs.writeFileSync(
  path.join(HERE, "bl-db-stub.js"),
  `const matches = (r, where) => {
    if (!where) return true;
    if (where.shop != null && r.shop !== where.shop) return false;
    if (where.status != null && r.status !== where.status) return false;
    if (where.productId != null && r.productId !== String(where.productId)) return false;
    if (where.productHandle?.in && !where.productHandle.in.includes(r.productHandle)) return false;
    return true;
  };
  const prisma = {
    review: {
      // Two groupBy shapes reach this stub: resolution step (a) groups by
      // [productHandle, productId]; computeProductStats groups by [rating].
      groupBy: async (q) => {
        const rows = globalThis.__fx.reviews.filter((r) => matches(r, q?.where));
        if (q.by.includes("productHandle")) {
          const map = new Map();
          for (const r of rows) {
            const k = r.productHandle + "::" + r.productId;
            map.set(k, (map.get(k) ?? 0) + 1);
          }
          return [...map.entries()].map(([k, n]) => {
            const [productHandle, productId] = k.split("::");
            return { productHandle, productId, _count: { _all: n } };
          });
        }
        const byRating = new Map();
        for (const r of rows) byRating.set(r.rating, (byRating.get(r.rating) ?? 0) + 1);
        return [...byRating.entries()].map(([rating, n]) => ({ rating, _count: { _all: n } }));
      },
      // The v1.8 backfill write — recorded so scenarios can assert step (c)
      // NEVER backfills Review.productHandle.
      updateMany: async (q) => { globalThis.__fx.updateManyCalls.push(q); return { count: 0 }; },
    },
    // upsert/update: getSettings + recordStorefrontHit, reached by the S21
    // route scenarios — every shop is live there.
    setting: {
      findUnique: async () => null, findMany: async () => [],
      upsert: async (q) => ({ shop: q.where.shop, isLive: true, previewToken: "tok" }),
      update: async (q) => ({ shop: q.where.shop, isLive: true, previewToken: "tok" }),
    },
  };
  export default prisma;`,
);
fs.writeFileSync(
  path.join(HERE, "bl-entry.js"),
  `export { badgeStatsByHandles, isBadgeHandle, normalizeBadgeRoot } from "${ROOT}/app/services/badges.server";
   export { RATE_LIMITS } from "${ROOT}/app/services/ratelimit.server";
   export { loader as badgesLoader } from "${ROOT}/app/routes/proxy.api.badges";`,
);
const stubPlugin = {
  name: "stubs",
  setup(build) {
    build.onResolve({ filter: /^~\/db\.server$/ }, () => ({ path: path.join(HERE, "bl-db-stub.js") }));
    build.onResolve({ filter: /^~\/shopify\.server$/ }, () => ({ path: path.join(HERE, "bl-shopify-stub.js") }));
    build.onResolve({ filter: /translate\.server$/ }, () => ({ path: path.join(HERE, "bl-translate-stub.js") }));
    // .ts with a .tsx fallback (moderation.server is a .tsx — reached since
    // v1.30 via reviews.server → publish-scheduler.server).
    build.onResolve({ filter: /^~\// }, (a) => {
      const base = path.join(ROOT, "app", a.path.slice(2));
      return { path: fs.existsSync(base + ".ts") ? base + ".ts" : base + ".tsx" };
    });
  },
};
await esbuild.build({
  entryPoints: [path.join(HERE, "bl-entry.js")],
  bundle: true, platform: "node", format: "cjs",
  outfile: path.join(HERE, "bl.bundle.cjs"), plugins: [stubPlugin],
});
const svc = require(path.join(HERE, "bl.bundle.cjs"));

let failures = 0;
let checks = 0;
const check = (label, ok, detail = "") => {
  checks += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failures += 1;
};

function fx(over = {}) {
  globalThis.__fx = { reviews: [], updateManyCalls: [], ...over };
}
const review = (shop, productHandle, productId, rating) => ({
  shop, productHandle, productId: String(productId), rating, status: "PUBLISHED",
});

// Global fetch stub: counts calls, tracks max in-flight (each call parks on
// a setImmediate so a whole chunk overlaps), and delegates to the scenario's
// impl. Anything the scenario did not expect throws → surfaces as a FAIL.
const net = { calls: [], inits: [], inFlight: 0, maxInFlight: 0, impl: null };
globalThis.fetch = async (url, init) => {
  net.calls.push(String(url));
  net.inits.push(init ?? {});
  net.inFlight += 1;
  net.maxInFlight = Math.max(net.maxInFlight, net.inFlight);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    if (!net.impl) throw new Error("unexpected fetch: " + url);
    return await net.impl(String(url), init ?? {});
  } finally {
    net.inFlight -= 1;
  }
};
const resetNet = (impl) => {
  net.calls = []; net.inits = []; net.inFlight = 0; net.maxInFlight = 0; net.impl = impl;
};
const jsonOk = (id) => ({ status: 200, json: async () => ({ id, title: "Stubbed product" }) });
const notFound = () => ({ status: 404, json: async () => { throw new Error("no body"); } });

// Admin stub whose handle search finds nothing (a translated handle never
// matches the Admin query — that is §0.1) but counts graphql calls, so
// scenarios can prove step (b) ran before / instead of step (c). `calls`
// holds the handle searches; `domainCalls` the v1.37.3 primary-domain reads,
// answered with `primary` (omitted → the answer carries no domain, which the
// service treats as "unknown" and falls back to the myshopify domain).
const mkAdmin = (primary) => {
  const calls = [];
  const domainCalls = [];
  return {
    calls,
    domainCalls,
    graphql: async (q) => {
      if (String(q).includes("CellexiaShopPrimaryDomain")) {
        domainCalls.push(q);
        return { json: async () => (primary ? { data: { shop: { primaryDomain: { host: primary } } } } : { data: {} }) };
      }
      calls.push(q);
      return { json: async () => ({ data: {} }) };
    },
  };
};

// S1 — translated handles + valid root resolve via the storefront; the badge
// is keyed by the REQUESTED handle and the canonical path is untouched.
// 8 handles also prove the ≤6-in-flight chunking (SPEC-1.31 §3).
{
  const shop = "s1.myshopify.com";
  fx({ reviews: Array.from({ length: 8 }, (_, i) => review(shop, `c${i + 1}`, 100 + i + 1, 5)) });
  resetNet((url) => {
    const m = url.match(/^https:\/\/s1\.myshopify\.com\/fr\/products\/t([1-8])\.js$/);
    if (!m) throw new Error("unexpected URL " + url);
    return jsonOk(100 + Number(m[1]));
  });
  const admin = mkAdmin();
  const handles = Array.from({ length: 8 }, (_, i) => `t${i + 1}`);
  const badges = await svc.badgeStatsByHandles(shop, admin, handles, "/fr/");
  check("S1a all 8 badges keyed by the requested translated handle",
    handles.every((h) => badges[h]?.average === 5 && badges[h]?.count === 1),
    JSON.stringify(badges));
  check("S1b one storefront fetch per unresolved handle", net.calls.length === 8, String(net.calls.length));
  check("S1c at most 6 fetches in flight (chunked)", net.maxInFlight === 6, String(net.maxInFlight));
  check("S1d admin handle lookup ran once first and found nothing", admin.calls.length === 1, String(admin.calls.length));
  check("S1e step (c) never backfills Review.productHandle",
    globalThis.__fx.updateManyCalls.length === 0, String(globalThis.__fx.updateManyCalls.length));
  check("S1f every fetch carries an abort signal and MANUAL redirect mode",
    net.inits.every((i) => i.signal instanceof AbortSignal && i.redirect === "manual"));
}

// S2 — mixed batch: canonical (DB row), translated (storefront), unknown
// (storefront 404) → exactly the first two answer; the canonical handle
// never hits the storefront.
{
  const shop = "s2.myshopify.com";
  fx({ reviews: [
    review(shop, "night-cream", 201, 5),
    review(shop, "night-cream", 201, 4),
    review(shop, "night-repair", 202, 5),
  ] });
  resetNet((url) => {
    if (url === "https://s2.myshopify.com/fr/products/creme-de-nuit.js") return jsonOk(202);
    if (url === "https://s2.myshopify.com/fr/products/creme-inconnue.js") return notFound();
    throw new Error("unexpected URL " + url);
  });
  const admin = mkAdmin();
  const badges = await svc.badgeStatsByHandles(
    shop, admin, ["night-cream", "creme-de-nuit", "creme-inconnue"], "/fr/");
  check("S2a exactly the resolvable two handles answer",
    Object.keys(badges).sort().join(",") === "creme-de-nuit,night-cream", JSON.stringify(badges));
  check("S2b canonical stats come from the DB row", badges["night-cream"]?.average === 4.5 && badges["night-cream"]?.count === 2,
    JSON.stringify(badges["night-cream"]));
  check("S2c translated handle resolves to the OTHER product's stats",
    badges["creme-de-nuit"]?.average === 5 && badges["creme-de-nuit"]?.count === 1,
    JSON.stringify(badges["creme-de-nuit"]));
  check("S2d only the two DB-unresolved handles hit the storefront", net.calls.length === 2, net.calls.join(" "));
}

// S3 — positive cache: the second identical call performs ZERO storefront
// fetches (root-scoped handleCache entry persists across calls by design).
{
  const shop = "s3.myshopify.com";
  fx({ reviews: [review(shop, "hidden-canonical", 301, 5)] });
  resetNet((url) => {
    if (url === "https://s3.myshopify.com/fr/products/creme-cachee.js") return jsonOk(301);
    throw new Error("unexpected URL " + url);
  });
  const first = await svc.badgeStatsByHandles(shop, null, ["creme-cachee"], "/fr/");
  const afterFirst = net.calls.length;
  const second = await svc.badgeStatsByHandles(shop, null, ["creme-cachee"], "/fr/");
  check("S3a first call fetches once and answers", afterFirst === 1 && first["creme-cachee"]?.count === 1,
    `${afterFirst} ${JSON.stringify(first)}`);
  check("S3b second identical call: zero storefront fetches, same badge",
    net.calls.length === 1 && second["creme-cachee"]?.average === 5, `${net.calls.length} ${JSON.stringify(second)}`);
}

// S4 — negative cache: a 404 handle re-requested within the 10 min TTL is
// still omitted, with zero new fetches.
{
  const shop = "s4.myshopify.com";
  fx();
  resetNet((url) => {
    if (url === "https://s4.myshopify.com/fr/products/fantome.js") return notFound();
    throw new Error("unexpected URL " + url);
  });
  const first = await svc.badgeStatsByHandles(shop, null, ["fantome"], "/fr/");
  const afterFirst = net.calls.length;
  const second = await svc.badgeStatsByHandles(shop, null, ["fantome"], "/fr/");
  check("S4a 404 → omitted after one fetch", afterFirst === 1 && Object.keys(first).length === 0,
    `${afterFirst} ${JSON.stringify(first)}`);
  check("S4b re-request within TTL: zero new fetches, still omitted",
    net.calls.length === 1 && Object.keys(second).length === 0, `${net.calls.length} ${JSON.stringify(second)}`);
}

// S5 — root-scope isolation: the SAME slug under /fr/ and /de/ maps to two
// different products; neither call may reuse the other's cache entry.
{
  const shop = "s5.myshopify.com";
  fx({ reviews: [
    review(shop, "fr-canonical", 501, 5),
    review(shop, "de-canonical", 502, 3),
    review(shop, "de-canonical", 502, 3),
  ] });
  resetNet((url) => {
    if (url === "https://s5.myshopify.com/fr/products/crema.js") return jsonOk(501);
    if (url === "https://s5.myshopify.com/de/products/crema.js") return jsonOk(502);
    throw new Error("unexpected URL " + url);
  });
  const fr = await svc.badgeStatsByHandles(shop, null, ["crema"], "/fr/");
  const afterFr = net.calls.length;
  const de = await svc.badgeStatsByHandles(shop, null, ["crema"], "/de/");
  const afterDe = net.calls.length;
  const frAgain = await svc.badgeStatsByHandles(shop, null, ["crema"], "/fr/");
  check("S5a /fr/ resolves its own product", fr["crema"]?.average === 5 && fr["crema"]?.count === 1 && afterFr === 1,
    `${afterFr} ${JSON.stringify(fr)}`);
  check("S5b /de/ fetches FRESH (no bleed from the /fr/ entry)",
    de["crema"]?.average === 3 && de["crema"]?.count === 2 && afterDe === 2, `${afterDe} ${JSON.stringify(de)}`);
  check("S5c repeat /fr/ call hits the root-scoped cache, zero fetches",
    frAgain["crema"]?.average === 5 && net.calls.length === 2, `${net.calls.length} ${JSON.stringify(frAgain)}`);
}

// S6 — Admin client null + translated handle: the storefront path still
// resolves (the offline admin client being unavailable must not kill badges
// on localized pages).
{
  const shop = "s6.myshopify.com";
  fx({ reviews: [review(shop, "hair-serum", 601, 4)] });
  resetNet((url) => {
    if (url === "https://s6.myshopify.com/pt-br/products/serum-capilar.js") return jsonOk(601);
    throw new Error("unexpected URL " + url);
  });
  const badges = await svc.badgeStatsByHandles(shop, null, ["serum-capilar"], "/pt-br/");
  check("S6a storefront path resolves without an admin client",
    badges["serum-capilar"]?.average === 4 && badges["serum-capilar"]?.count === 1, JSON.stringify(badges));
  check("S6b exactly one fetch, under the /pt-br/ root",
    net.calls.length === 1 && net.calls[0] === "https://s6.myshopify.com/pt-br/products/serum-capilar.js",
    net.calls.join(" "));
}

// S7 — abort/timeout and a non-JSON body both degrade to omission; the
// function must not throw (it only throws on DB errors).
{
  const shop = "s7.myshopify.com";
  fx();
  resetNet((url) => {
    if (url.endsWith("/abort-moi.js")) {
      throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    }
    if (url.endsWith("/pas-json.js")) {
      return { status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } };
    }
    throw new Error("unexpected URL " + url);
  });
  let badges = null;
  let threw = null;
  try {
    badges = await svc.badgeStatsByHandles(shop, null, ["abort-moi", "pas-json"], "/fr/");
  } catch (error) {
    threw = error;
  }
  check("S7a abort + non-JSON: no throw, both handles omitted",
    threw === null && badges !== null && Object.keys(badges).length === 0,
    threw ? String(threw) : JSON.stringify(badges));
  check("S7b both lookups were attempted once", net.calls.length === 2, net.calls.join(" "));
}

// S8 — the exported route normalizer (SPEC-1.31 §2): trim, strip slashes,
// lowercase; only a bare locale segment survives.
{
  const good = [
    ["fr", "/fr/"], ["/fr/", "/fr/"], ["pt-br", "/pt-br/"],
    [" de ", "/de/"], ["FR", "/fr/"], ["deu", "/deu/"],
  ];
  const bad = ["FR/..", "evil.com", "fr%2Fx", "french", "fr-toolong", "f", "", "  ", "/", null];
  check("S8a valid roots normalize to the /fr/ shape",
    good.every(([raw, want]) => svc.normalizeBadgeRoot(raw) === want),
    JSON.stringify(good.map(([raw]) => svc.normalizeBadgeRoot(raw))));
  check("S8b junk, traversal and encoded slashes all → null",
    bad.every((raw) => svc.normalizeBadgeRoot(raw) === null),
    JSON.stringify(bad.map((raw) => svc.normalizeBadgeRoot(raw))));
}

// S9 — manual redirect policy (review hardening): Shopify's myshopify→
// primary-domain hop (same https path) is followed; anything else — IP
// literal, changed path, http, or a hop chain past the cap — is rejected
// and the handle degrades to omission.
{
  const shop = "s9.myshopify.com";
  fx({ reviews: [review(shop, "s9-canonical", 901, 5)] });
  const redirect = (loc) => ({
    status: 301,
    headers: { get: (k) => (k.toLowerCase() === "location" ? loc : null) },
    json: async () => { throw new Error("redirect has no body"); },
  });
  resetNet((url) => {
    if (url === "https://s9.myshopify.com/fr/products/legit.js")
      return redirect("https://shop.example.com/fr/products/legit.js");
    if (url === "https://shop.example.com/fr/products/legit.js") return jsonOk(901);
    if (url === "https://s9.myshopify.com/fr/products/vers-ip.js")
      return redirect("https://169.254.169.254/fr/products/vers-ip.js");
    if (url === "https://s9.myshopify.com/fr/products/autre-chemin.js")
      return redirect("https://shop.example.com/latest/meta-data");
    if (url === "https://s9.myshopify.com/fr/products/vers-http.js")
      return redirect("http://shop.example.com/fr/products/vers-http.js");
    if (url.endsWith("/boucle.js")) return redirect(url); // self-loop, every hop
    throw new Error("unexpected URL " + url);
  });
  const badges = await svc.badgeStatsByHandles(
    shop, null, ["legit", "vers-ip", "autre-chemin", "vers-http", "boucle"], "/fr/");
  check("S9a same-path https primary-domain hop is followed and resolves",
    badges["legit"]?.average === 5 && badges["legit"]?.count === 1, JSON.stringify(badges));
  check("S9b IP-literal, changed-path and http redirects are all rejected",
    !("vers-ip" in badges) && !("autre-chemin" in badges) && !("vers-http" in badges),
    JSON.stringify(badges));
  check("S9c rejected redirects stop at the first hop (no fetch to the bad target)",
    !net.calls.some((u) => u.includes("169.254") || u.includes("meta-data") || u.startsWith("http://")),
    net.calls.join(" "));
  check("S9d a redirect loop gives up after the hop cap (1 + 2 follows)",
    net.calls.filter((u) => u.endsWith("/boucle.js")).length === 3, net.calls.join(" "));
}

// S10 — per-request FRESH-lookup cap (review hardening): 20 unknown handles
// → exactly 16 storefront fetches; the re-request fetches only the 4-handle
// tail (the 16 are negative-cached).
{
  const shop = "s10.myshopify.com";
  fx();
  resetNet((url) => {
    if (/^https:\/\/s10\.myshopify\.com\/fr\/products\/u([0-9]|1[0-9])\.js$/.test(url)) return notFound();
    throw new Error("unexpected URL " + url);
  });
  const handles = Array.from({ length: 20 }, (_, i) => `u${i}`);
  const first = await svc.badgeStatsByHandles(shop, null, handles, "/fr/");
  const afterFirst = net.calls.length;
  const second = await svc.badgeStatsByHandles(shop, null, handles, "/fr/");
  check("S10a first call caps fresh storefront lookups at 16",
    afterFirst === 16 && Object.keys(first).length === 0, String(afterFirst));
  check("S10b second call fetches ONLY the uncapped 4-handle tail",
    net.calls.length === 20 && Object.keys(second).length === 0, String(net.calls.length));
}

// S11 — process-wide in-flight ceiling (review hardening): three concurrent
// 6-handle requests against a parked storefront → at most 12 fetches in
// flight; the saturated request's handles are SKIPPED and NOT negative-
// cached (they fetch normally on a later call), while fetched misses ARE.
{
  const shop = "s11.myshopify.com";
  fx();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  resetNet(async () => { await gate; return notFound(); });
  const mk = (prefix) => Array.from({ length: 6 }, (_, i) => `${prefix}${i}`);
  const pAll = Promise.all([
    svc.badgeStatsByHandles(shop, null, mk("aa-"), "/fr/"),
    svc.badgeStatsByHandles(shop, null, mk("bb-"), "/fr/"),
    svc.badgeStatsByHandles(shop, null, mk("cc-"), "/fr/"),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 20)); // let all three reach step (c)
  const parked = net.calls.length;
  const parkedMax = net.maxInFlight;
  release();
  await pAll;
  check("S11a the global ceiling holds: exactly 12 fetches in flight, 6 skipped",
    parked === 12 && parkedMax === 12, `calls=${parked} max=${parkedMax}`);
  resetNet(() => notFound());
  await svc.badgeStatsByHandles(shop, null, mk("cc-"), "/fr/");
  const ccRefetch = net.calls.length;
  await svc.badgeStatsByHandles(shop, null, mk("aa-"), "/fr/");
  check("S11b skipped handles were NOT negative-cached (they fetch later) while fetched misses were",
    ccRefetch === 6 && net.calls.length === 6, `cc=${ccRefetch} total=${net.calls.length}`);
}

// S12 — the badges rate bucket must stay sized for its SHARED-key reality
// (SPEC-1.31 §5): getClientIp's last-hop value collapses to proxy-egress IPs
// behind CDN+Shopify+host, so a "per-visitor" sub-1200 cap silently starves
// real shoppers at peak. Pin the floor so a refactor cannot quietly regress.
{
  check("S12a badges rate bucket ≥ 2400/h (shared proxy-egress buckets)",
    svc.RATE_LIMITS.badges.max >= 2400 && svc.RATE_LIMITS.badges.windowMs === 3600000,
    JSON.stringify(svc.RATE_LIMITS.badges));
}

// ---------------------------------------------------------------------------
// v1.37.3 — the storefront lookup must ask the shop's PRIMARY domain.
// Measured on the live store: language folders exist only on the primary
// domain; the myshopify domain does not redirect there and answers 404 for
// every `/sv/products/….js`, so all translated handles went unresolved.
// ---------------------------------------------------------------------------

// S13 — the live store's shape: myshopify 404s the language folder, the
// primary domain serves it. Every lookup goes to the primary domain, the
// domain is read from the Admin API once and reused.
{
  const shop = "s13.myshopify.com";
  fx({ reviews: [review(shop, "eye-lifting-serum", 1301, 5), review(shop, "body-wrinkle-cream", 1302, 4)] });
  resetNet((url) => {
    if (url.startsWith("https://s13.myshopify.com/")) return notFound(); // no language folders here
    if (url === "https://shop13.example.com/sv/products/ogonlyftande-serum.js") return jsonOk(1301);
    if (url === "https://shop13.example.com/sv/products/kropp-rynk-kram.js") return jsonOk(1302);
    throw new Error("unexpected URL " + url);
  });
  const admin = mkAdmin("shop13.example.com");
  const badges = await svc.badgeStatsByHandles(shop, admin, ["ogonlyftande-serum", "kropp-rynk-kram"], "/sv/");
  check("S13a translated handles resolve through the primary domain",
    badges["ogonlyftande-serum"]?.average === 5 && badges["kropp-rynk-kram"]?.average === 4, JSON.stringify(badges));
  check("S13b no lookup is sent to the myshopify domain",
    net.calls.length === 2 && net.calls.every((u) => u.startsWith("https://shop13.example.com/sv/products/")),
    net.calls.join(" "));
  const de = await svc.badgeStatsByHandles(shop, admin, ["augenlifting-serum"], "/de/").catch((e) => String(e));
  check("S13c the primary domain is read from the Admin API once and reused",
    admin.domainCalls.length === 1, `${admin.domainCalls.length} ${JSON.stringify(de)}`);
}

// S14 — the primary domain answering 404 is final: no second lookup on the
// myshopify domain (it would double the cost of every unknown handle), and
// the miss is negative-cached.
{
  const shop = "s14.myshopify.com";
  fx();
  resetNet((url) => {
    if (url === "https://shop14.example.com/fr/products/inconnu.js") return notFound();
    throw new Error("unexpected URL " + url);
  });
  const admin = mkAdmin("shop14.example.com");
  const first = await svc.badgeStatsByHandles(shop, admin, ["inconnu"], "/fr/");
  const afterFirst = net.calls.length;
  await svc.badgeStatsByHandles(shop, admin, ["inconnu"], "/fr/");
  check("S14a primary 404 → omitted after exactly one fetch (no myshopify fallback)",
    afterFirst === 1 && Object.keys(first).length === 0, net.calls.join(" "));
  check("S14b the miss is negative-cached", net.calls.length === 1, String(net.calls.length));
}

// S15 — a primary domain that cannot ANSWER (403 challenge) hands over to
// the myshopify domain; when neither answers, the handle is retried after
// one minute, not after the ten-minute "no such product" window.
{
  const shop = "s15.myshopify.com";
  fx({ reviews: [review(shop, "canonique", 1501, 5)] });
  const challenge = () => ({ status: 403, json: async () => { throw new Error("html"); } });
  resetNet((url) => {
    if (url.startsWith("https://shop15.example.com/")) return challenge();
    if (url === "https://s15.myshopify.com/fr/products/traduit.js") return jsonOk(1501);
    if (url === "https://s15.myshopify.com/fr/products/bloque.js") return challenge();
    throw new Error("unexpected URL " + url);
  });
  const admin = mkAdmin("shop15.example.com");
  const badges = await svc.badgeStatsByHandles(shop, admin, ["traduit"], "/fr/");
  check("S15a primary unavailable → the myshopify domain is asked and resolves",
    badges["traduit"]?.count === 1 && net.calls.length === 2 &&
      net.calls[0] === "https://shop15.example.com/fr/products/traduit.js" &&
      net.calls[1] === "https://s15.myshopify.com/fr/products/traduit.js",
    net.calls.join(" "));

  resetNet((url) => challenge());
  await svc.badgeStatsByHandles(shop, admin, ["bloque"], "/fr/");
  const afterFirst = net.calls.length;
  await svc.badgeStatsByHandles(shop, admin, ["bloque"], "/fr/");
  const afterSecond = net.calls.length;
  const realNow = Date.now;
  Date.now = () => realNow() + 61 * 1000;
  try {
    await svc.badgeStatsByHandles(shop, admin, ["bloque"], "/fr/");
  } finally {
    Date.now = realNow;
  }
  check("S15b both hosts unavailable → both asked once, then quiet within the minute",
    afterFirst === 2 && afterSecond === 2, `${afterFirst} ${afterSecond}`);
  check("S15c an unavailable storefront is asked again after one minute",
    net.calls.length === 4, String(net.calls.length));
}

// S16 — handles in another script (Japanese, Arabic): accepted, looked up
// percent-encoded, answered under the handle exactly as requested, and never
// sent to the Admin handle search (it cannot express them).
{
  const shop = "s16.myshopify.com";
  const ja = "アイリフティングセラム";
  const ar = "كريم-تجديد-الخلايا";
  fx({ reviews: [review(shop, "eye-lifting-serum", 1601, 5), review(shop, "cellular-renewal-cream", 1602, 4)] });
  resetNet((url) => {
    if (url === `https://shop16.example.com/ja/products/${encodeURIComponent(ja)}.js`) return jsonOk(1601);
    if (url === `https://shop16.example.com/ar/products/${encodeURIComponent(ar)}.js`) return jsonOk(1602);
    throw new Error("unexpected URL " + url);
  });
  const admin = mkAdmin("shop16.example.com");
  const jaBadges = await svc.badgeStatsByHandles(shop, admin, [ja], "/ja/");
  const arBadges = await svc.badgeStatsByHandles(shop, admin, [ar], "/ar/");
  check("S16a a Japanese handle resolves, keyed as requested", jaBadges[ja]?.average === 5, JSON.stringify(jaBadges));
  check("S16b an Arabic handle resolves, keyed as requested", arBadges[ar]?.average === 4, JSON.stringify(arBadges));
  check("S16c lookups are percent-encoded ASCII URLs", net.calls.length === 2 && net.calls.every((u) => /^[\x21-\x7e]+$/.test(u)),
    net.calls.join(" "));
  check("S16d non-ASCII handles never reach the Admin handle search", admin.calls.length === 0, String(admin.calls.length));

  // A redirect that spells the same path with lowercase escapes is the same path.
  const shop2 = "s16b.myshopify.com";
  fx({ reviews: [review(shop2, "eye-lifting-serum", 1611, 3)] });
  const enc = encodeURIComponent(ja);
  resetNet((url) => {
    if (url === `https://s16b.myshopify.com/ja/products/${enc}.js`) {
      return {
        status: 301,
        headers: { get: (k) => (k.toLowerCase() === "location" ? `https://shop16b.example.com/ja/products/${enc.toLowerCase()}.js` : null) },
        json: async () => { throw new Error("redirect has no body"); },
      };
    }
    if (url === `https://shop16b.example.com/ja/products/${enc.toLowerCase()}.js`) return jsonOk(1611);
    throw new Error("unexpected URL " + url);
  });
  const hop = await svc.badgeStatsByHandles(shop2, null, [ja], "/ja/");
  check("S16e a same-path redirect with differently-cased escapes is followed", hop[ja]?.average === 3, JSON.stringify(hop));
}

// S17 — the handle shape: any script's letters/digits plus hyphens; nothing
// that could alter a URL path or a cache key.
{
  const good = ["eye-lifting-serum", "creme-raffermissante-1", "アイリフティングセラム", "كريم-تجديد-الخلايا", "κρέμα-ματιών", "a"];
  const bad = ["", "a/b", "a.b", "a%2fb", "a b", "a:b", "..", "a?b", "a#b", "a_b", "x".repeat(256), null, 7];
  check("S17a ASCII and non-Latin handles are accepted", good.every((h) => svc.isBadgeHandle(h)),
    JSON.stringify(good.map((h) => svc.isBadgeHandle(h))));
  check("S17b path, query and separator characters are rejected", bad.every((h) => !svc.isBadgeHandle(h)),
    JSON.stringify(bad.map((h) => svc.isBadgeHandle(h))));
}

// S18 — the primary-domain read can never break badges: a throwing Admin
// client or a non-public host both fall back to the myshopify domain.
{
  const shop = "s18.myshopify.com";
  fx({ reviews: [review(shop, "canonique", 1801, 5)] });
  resetNet((url) => {
    if (url === "https://s18.myshopify.com/fr/products/traduit.js") return jsonOk(1801);
    throw new Error("unexpected URL " + url);
  });
  const throwing = { graphql: () => { throw new Error("offline session gone"); } };
  let badges = null;
  let threw = null;
  try {
    badges = await svc.badgeStatsByHandles(shop, throwing, ["traduit"], "/fr/");
  } catch (error) {
    threw = error;
  }
  check("S18a a throwing Admin client → no throw, myshopify lookup answers",
    threw === null && badges?.["traduit"]?.count === 1, threw ? String(threw) : JSON.stringify(badges));

  for (const [label, host] of [["an IP literal", "169.254.169.254"], ["a single-label name", "localhost"], ["an internal name", "db.internal"]]) {
    const shopN = `s18-${label.replace(/[^a-z]/g, "")}.myshopify.com`;
    fx({ reviews: [review(shopN, "canonique", 1802, 5)] });
    resetNet((url) => {
      if (url === `https://${shopN}/fr/products/traduit.js`) return jsonOk(1802);
      throw new Error("unexpected URL " + url);
    });
    const out = await svc.badgeStatsByHandles(shopN, mkAdmin(host), ["traduit"], "/fr/");
    check(`S18b ${label} as primary domain is never fetched`,
      out["traduit"]?.count === 1 && net.calls.length === 1 && !net.calls.some((u) => u.includes(host)),
      net.calls.join(" "));
  }
}

// S19 — rate limiting (measured on the live store: a burst of product-JSON
// requests gets HTTP 429 on BOTH domains). A 429 must not be answered with
// more requests: no myshopify fallback, the rest of the request is skipped,
// nothing is sent during the pause, and the handles resolve right after it.
{
  const shop = "s19.myshopify.com";
  fx({ reviews: Array.from({ length: 8 }, (_, i) => review(shop, `c${i}`, 1900 + i, 5)) });
  const limited = () => ({ status: 429, headers: { get: () => null }, json: async () => { throw new Error("no body"); } });
  let limiting = true;
  resetNet((url) => {
    const m = url.match(/^https:\/\/shop19\.example\.com\/sv\/products\/t([0-7])\.js$/);
    if (!m) throw new Error("unexpected URL " + url);
    return limiting ? limited() : jsonOk(1900 + Number(m[1]));
  });
  const admin = mkAdmin("shop19.example.com");
  const handles = Array.from({ length: 8 }, (_, i) => `t${i}`);
  const steps = new Map();
  const trace = (h, step) => steps.set(h, [...(steps.get(h) ?? []), step]);

  const first = await svc.badgeStatsByHandles(shop, admin, handles, "/sv/", trace);
  const afterFirst = net.calls.length;
  check("S19a a 429 is never retried on the myshopify domain",
    !net.calls.some((u) => u.includes("myshopify.com")), net.calls.join(" "));
  check("S19b the first chunk's 429 stops the request: the second chunk is not sent",
    afterFirst === 6 && Object.keys(first).length === 0, String(afterFirst));
  check("S19c rate-limited and skipped handles are both traced as transient",
    handles.every((h) => ["storefront-unavailable", "storefront-skipped"].includes((steps.get(h) ?? [])[0])),
    JSON.stringify([...steps]));

  limiting = false;
  steps.clear();
  const during = await svc.badgeStatsByHandles(shop, admin, handles, "/sv/", trace);
  check("S19d during the pause nothing is sent and every handle is traced storefront-skipped",
    net.calls.length === afterFirst && Object.keys(during).length === 0 &&
      handles.every((h) => (steps.get(h) ?? [])[0] === "storefront-skipped"),
    `${net.calls.length} ${JSON.stringify([...steps])}`);

  const realNow = Date.now;
  Date.now = () => realNow() + 31 * 1000;
  let after;
  try {
    after = await svc.badgeStatsByHandles(shop, admin, handles, "/sv/");
  } finally {
    Date.now = realNow;
  }
  check("S19e after the pause every handle resolves (a 429 was not remembered as a miss)",
    handles.every((h) => after[h]?.count === 1) && net.calls.length === afterFirst + 8,
    `${net.calls.length} ${JSON.stringify(after)}`);
}

// S20 — the trace tells a transient miss from a real one, which is what the
// route keys the short cache lifetime on: a storefront that cannot answer is
// "storefront-unavailable" (also when remembered), a 404 is "negative-cache".
{
  const shop = "s20.myshopify.com";
  fx();
  resetNet((url) => {
    if (url.endsWith("/panne.js")) return { status: 503, json: async () => { throw new Error("html"); } };
    if (url.endsWith("/inconnu.js")) return notFound();
    throw new Error("unexpected URL " + url);
  });
  const run = async () => {
    const steps = new Map();
    await svc.badgeStatsByHandles(shop, null, ["panne", "inconnu"], "/fr/",
      (h, step) => steps.set(h, [...(steps.get(h) ?? []), step]));
    return (h) => (steps.get(h) ?? []).join(">");
  };
  const first = await run();
  const second = await run();
  check("S20a an unanswered lookup traces storefront-unavailable, now and when remembered",
    first("panne") === "storefront-unavailable>unresolved" && second("panne") === "storefront-unavailable>unresolved",
    `${first("panne")} | ${second("panne")}`);
  check("S20b a 404 traces no transient step, then negative-cache",
    first("inconnu") === "unresolved" && second("inconnu") === "negative-cache>unresolved",
    `${first("inconnu")} | ${second("inconnu")}`);
}

// S21 — the route itself (signature check off, as in local development):
// handles in any script are accepted, junk is dropped, and an answer that is
// incomplete only because the storefront could not be asked is cached for
// 30 seconds instead of 5 minutes.
{
  process.env.CELLEXIA_ALLOW_UNSIGNED = "1";
  const shop = "s21.myshopify.com";
  const ja = "アイリフティングセラム";
  fx({ reviews: [review(shop, "eye-lifting-serum", 2101, 5), review(shop, "body-wrinkle-cream", 2102, 4)] });
  let down = false;
  resetNet((url) => {
    if (down) return { status: 503, json: async () => { throw new Error("html"); } };
    if (url === `https://${shop}/ja/products/${encodeURIComponent(ja)}.js`) return jsonOk(2101);
    if (url === `https://${shop}/ja/products/inconnu.js`) return notFound();
    throw new Error("unexpected URL " + url);
  });
  const call = async (handles) => {
    const url = `https://app.example.com/proxy/api/badges?shop=${shop}&root=ja&handles=${encodeURIComponent(handles.join(","))}`;
    const response = await svc.badgesLoader({ request: new Request(url), params: {}, context: {} });
    return { status: response.status, cache: response.headers.get("Cache-Control"), body: await response.json() };
  };
  const full = await call([ja, "body-wrinkle-cream", "a/b", "inconnu"]);
  check("S21a a Japanese handle and a canonical one answer; junk and unknown handles are omitted",
    full.status === 200 && full.body.badges[ja]?.average === 5 && full.body.badges["body-wrinkle-cream"]?.average === 4 &&
      Object.keys(full.body.badges).length === 2,
    JSON.stringify(full));
  check("S21b a complete answer (unknown handle = real miss) keeps the 5-minute cache",
    full.cache === "public, max-age=300", String(full.cache));
  down = true;
  const partial = await call(["body-wrinkle-cream", "en-panne"]);
  check("S21c an answer cut short by an unavailable storefront is cached for 30 seconds only",
    partial.status === 200 && partial.body.badges["body-wrinkle-cream"]?.count === 1 &&
      partial.cache === "public, max-age=30",
    JSON.stringify(partial));
}

console.log(failures === 0 ? `\nALL ${checks} PASS` : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
