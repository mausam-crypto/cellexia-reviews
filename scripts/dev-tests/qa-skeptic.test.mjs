// SPEC-1.24 — skeptic pass against the REAL synthetic.server code.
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

fs.writeFileSync(path.join(HERE, "sk-db-stub.js"), `
const prisma = {
  review: {
    findMany: async (q) => {
      const w = q?.where ?? {};
      let rows = globalThis.__fx.rows.filter((r) =>
        r.shop === w.shop && r.isSynthetic === true &&
        r.syntheticBatchId === w.syntheticBatchId &&
        (w.qaChecked === undefined || r.qaChecked === w.qaChecked));
      rows = [...rows].sort((a, b) => a.createdAt - b.createdAt);
      return (q?.take ? rows.slice(0, q.take) : rows).map((r) => ({ ...r }));
    },
    deleteMany: async (q) => {
      const w = q?.where ?? {};
      const victims = globalThis.__fx.rows.filter((r) =>
        w.id.in.includes(r.id) && r.shop === w.shop &&
        r.isSynthetic === true && r.syntheticBatchId === w.syntheticBatchId);
      globalThis.__fx.deleted.push(...victims.map((r) => r.id));
      globalThis.__fx.rows = globalThis.__fx.rows.filter((r) => !victims.includes(r));
      return { count: victims.length };
    },
    updateMany: async (q) => {
      const w = q?.where ?? {};
      const idOk = (r) => (typeof w.id === "string" ? r.id === w.id : w.id.in.includes(r.id));
      let n = 0;
      for (const r of globalThis.__fx.rows) {
        if (idOk(r) && r.shop === w.shop && r.isSynthetic === true &&
            (w.qaChecked === undefined || r.qaChecked === w.qaChecked) &&
            (w.syntheticBatchId === undefined || r.syntheticBatchId === w.syntheticBatchId)) {
          Object.assign(r, q.data); n++;
          (globalThis.__fx.updates ??= []).push({ id: r.id, data: q.data });
        }
      }
      return { count: n };
    },
  },
  setting: { findUnique: async () => ({}), upsert: async () => ({}) },
  translationCache: { deleteMany: async (q) => {
    globalThis.__fx.trDeleted = (globalThis.__fx.trDeleted ?? []).concat(q?.where?.reviewId?.in ?? []);
    return { count: (q?.where?.reviewId?.in ?? []).length };
  } },
};
export default prisma;`);
fs.writeFileSync(path.join(HERE, "sk-entry.js"),
  `export { runSkepticPass, buildSkepticSystemPrompt, buildSkepticSystemPromptV2, parseSyntheticConfig, buildSystemPrompt, writingStyleFor, buildBatchPlan } from "${ROOT}/app/services/synthetic.server";`);
fs.writeFileSync(path.join(HERE, "shopify-stub.js"), "export const unauthenticated = { admin: async () => ({ admin: null }) };");
await esbuild.build({
  entryPoints: [path.join(HERE, "sk-entry.js")], bundle: true, platform: "node", format: "cjs",
  outfile: path.join(HERE, "sk.bundle.cjs"),
  plugins: [{ name: "stubs", setup(b) {
    b.onResolve({ filter: /^~\/db\.server$/ }, () => ({ path: path.join(HERE, "sk-db-stub.js") }));
    b.onResolve({ filter: /^~\/shopify\.server$/ }, () => ({ path: path.join(HERE, "shopify-stub.js") }));
    b.onResolve({ filter: /^~\// }, (a) => {
      const base = path.join(ROOT, "app", a.path.slice(2));
      return { path: fs.existsSync(base + ".ts") ? base + ".ts" : base + ".tsx" };
    });
  }}],
});
const svc = require(path.join(HERE, "sk.bundle.cjs"));

let fail = 0;
const t = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) { fail++; console.log("   ", detail); } };
const mkRows = (n) => Array.from({ length: n }, (_, i) => ({
  id: `r${i}`, shop: "s", isSynthetic: true, syntheticBatchId: "b1", qaChecked: false,
  language: "en", rating: 5, title: `T${i}`, body: `Body ${i}`, createdAt: new Date(2026, 0, 1 + i),
}));
function fx(rows) { globalThis.__fx = { rows, deleted: [] }; }
const answer = (obj) => ({ ok: true, status: 200,
  json: async () => ({ content: [{ type: "text", text: JSON.stringify(obj) }], stop_reason: "end_turn", usage: { input_tokens: 500, output_tokens: 60 } }),
  text: async () => "" });

// T1: two convicted of eight
fx(mkRows(8));
globalThis.fetch = async () => answer({ remove: [2, 5], reason: "uniform rhythm" });
let r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 20);
t("T1a two removed", r.removed === 2 && globalThis.__fx.deleted.sort().join() === "r1,r4", JSON.stringify({ r, deleted: globalThis.__fx.deleted }));
t("T1b survivors marked checked", globalThis.__fx.rows.every((x) => x.qaChecked), JSON.stringify(globalThis.__fx.rows.map((x) => x.qaChecked)));
t("T1c counts + tokens", r.checked === 8 && r.inputTokens === 500 && r.outputTokens === 60 && r.unchecked === 0, JSON.stringify(r));

// T2: paranoid answer capped at 40%
fx(mkRows(10));
globalThis.fetch = async () => answer({ remove: [1,2,3,4,5,6,7,8,9,10], reason: "all AI" });
r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 20);
t("T2 cap holds: 4 of 10 max, worst-first", r.removed === 4 && globalThis.__fx.deleted.join() === "r0,r1,r2,r3", JSON.stringify({ removed: r.removed, deleted: globalThis.__fx.deleted }));

// T3: unparseable answer keeps everything
fx(mkRows(6));
globalThis.fetch = async () => answer(null) && null; // force garbage below
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "I think they all look fine to me!" }], stop_reason: "end_turn", usage: { input_tokens: 300, output_tokens: 20 } }), text: async () => "" });
r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 20);
t("T3 unusable answer: nothing deleted, all kept + unchecked", r.removed === 0 && r.unchecked === 6 && globalThis.__fx.rows.length === 6 && globalThis.__fx.rows.every((x) => x.qaChecked), JSON.stringify(r));

// T4: batching honors X across groups
fx(mkRows(12));
let calls = 0;
globalThis.fetch = async () => { calls += 1; return answer({ remove: [1], reason: "tell" }); };
r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 5);
t("T4 groups of 5 → 3 calls, one removal each", calls === 3 && r.removed === 3 && r.checked === 12, JSON.stringify({ calls, r }));

// T5: auth failure bails with pass-through
fx(mkRows(7));
globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "auth" });
r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 20);
t("T5 auth failure: authFailed, all kept", r.authFailed === true && r.removed === 0 && globalThis.__fx.rows.length === 7, JSON.stringify(r));

// T6: cooperative stop
fx(mkRows(15));
let stops = 0;
globalThis.fetch = async () => answer({ remove: [], reason: "clean" });
r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 5, () => { stops += 1; return stops > 1; });
t("T6 stop after the first group", r.checked === 5 && globalThis.__fx.rows.filter((x) => x.qaChecked).length === 5, JSON.stringify(r));

// T7: config defaults + clamps
const parsed = svc.parseSyntheticConfig({ productId: "123", productTitle: "X", count: 10, languages: ["en"], skepticBatchSize: 500 });
t("T7a skeptic on by default, size clamped to 60", parsed.config.skepticCheck === true && parsed.config.skepticBatchSize === 60, JSON.stringify({ c: parsed.config?.skepticCheck, s: parsed.config?.skepticBatchSize }));
const parsed2 = svc.parseSyntheticConfig({ productId: "123", productTitle: "X", count: 10, languages: ["en"], skepticCheck: false, skepticBatchSize: 2 });
t("T7b off honored, size floored to 5", parsed2.config.skepticCheck === false && parsed2.config.skepticBatchSize === 5, JSON.stringify({ c: parsed2.config?.skepticCheck, s: parsed2.config?.skepticBatchSize }));

// T8: prompts carry the new dial + skeptic contract
const gen = svc.buildSystemPrompt("Cellexia");
t("T8a titles join the dial, without verbatim example bait", /applies to the TITLE/.test(gen) && /never reuse an example verbatim/.test(gen) && !/"works great"/.test(gen));
const sk = svc.buildSkepticSystemPrompt();
t("T8b skeptic protects human mess", /signs of a REAL shopper/.test(sk) && /never grounds for removal/.test(sk));
t("T8c skeptic JSON contract", /"remove"/.test(sk) && /empty "remove" array is a perfectly good answer/.test(sk));

// T9 — the human-touch slider maps the mix as documented
{
  const dist = (level) => {
    const c = { clean: 0, minor_slips: 0, casual_sloppy: 0 };
    for (let i = 0; i < 10000; i++) c[svc.writingStyleFor((i + 0.5) / 10000, level)]++;
    return { clean: c.clean / 100, minor: c.minor_slips / 100, sloppy: c.casual_sloppy / 100 };
  };
  const d0 = dist(0), d50 = dist(50), d100 = dist(100);
  t("T9a level 0 is fully polished", d0.clean === 100 && d0.sloppy === 0, JSON.stringify(d0));
  t("T9b level 50 ≈ 50/30/20 (the v1.23 feel)",
    Math.abs(d50.clean - 50) < 1 && Math.abs(d50.minor - 30) < 1 && Math.abs(d50.sloppy - 20) < 1, JSON.stringify(d50));
  t("T9c level 100 is 0/60/40 — never all sloppy", d100.clean === 0 && Math.abs(d100.minor - 60) < 1, JSON.stringify(d100));
  const p = svc.parseSyntheticConfig({ productId: "1", productTitle: "X", count: 5, languages: ["en"], humanTouch: 250 });
  const p2 = svc.parseSyntheticConfig({ productId: "1", productTitle: "X", count: 5, languages: ["en"] });
  t("T9d clamped to 100, defaults to 50", p.config.humanTouch === 100 && p2.config.humanTouch === 50,
    JSON.stringify({ a: p.config?.humanTouch, b: p2.config?.humanTouch }));
}

// ---------------------------------------------------------------- v1.35: v2 rewrites
{
  const PROFILE = {
    category: "face", area: "skin", productNoun: "night cream",
    primaryPurpose: "Softens the look of fine lines and wrinkles while you sleep.",
    secondaryBenefits: ["Firmer-feeling skin"], targetConcerns: ["fine_lines"],
    expectedResults: [{ key: "fewer_lines", phrase: "softer-looking crow's feet", earliest: "m1_3" }],
    texture: "rich cream", drawbacks: ["the price"],
  };
  const cfg = svc.parseSyntheticConfig({ productId: "123", productTitle: "Night Renewal Cream", count: 8,
    languages: ["en"], dateStart: "2025-04-01", dateEnd: "2025-10-31", planVersion: 2, productProfile: PROFILE }).config;
  const BATCH = "88888888-8888-4888-8888-888888888888";
  const plan = svc.buildBatchPlan(cfg, BATCH);
  const mkV2Rows = () => plan.map((spec, i) => ({
    id: `r${i}`, shop: "s", isSynthetic: true, syntheticBatchId: BATCH, qaChecked: false,
    language: spec.language, rating: spec.rating, title: `T${i}`, body: `Original body ${i}`,
    authorName: spec.displayName, createdAt: new Date(2026, 0, 1 + i),
  }));
  const isSkeptic = (body) => JSON.parse(body).system.startsWith("You are a skeptical review auditor");
  const genAnswer = (n) => ({ ok: true, status: 200, json: async () => ({ content: [{ type: "text",
    text: JSON.stringify(Array.from({ length: n }, (_, k) => ({ i: k + 1, title: `New title ${k + 1}`, body: `Rewritten body ${k + 1}`, reply: null }))) }],
    stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 400 } }), text: async () => "" });

  // T10: remove + rewrite in place
  fx(mkV2Rows());
  const deltas = [];
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(init.body);
    if (isSkeptic(init.body)) {
      return answer({ remove: [2], rewrite: [{ n: 4, why: "rating_mismatch", note: "sounds lukewarm" }, { n: 2, why: "off_product" }, { n: 6, why: "off_product", note: "talks about a pump" }], reason: "x" });
    }
    return genAnswer(2);
  };
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, async (d) => { deltas.push(d); },
    { config: cfg, brandDisplayName: "Cellexia" });
  const rows = globalThis.__fx.rows;
  // v1.36.2: rewrites are capped at 20% of a group (1 of 8 here), worst first.
  t("T10a one removed (in both lists → removed), only the worst flag rewritten (cap 20%)", r.removed === 1 && r.rewritten === 1 && r.rewriteFailed === 0, JSON.stringify(r));
  t("T10b rewritten in place: same id + reviewer name, new text; the capped-out flag keeps its text", rows.length === 7 &&
    rows.find((x) => x.id === "r3").body === "Rewritten body 1" && rows.find((x) => x.id === "r5").body === "Original body 5" &&
    rows.find((x) => x.id === "r3").authorName === plan[3].displayName, JSON.stringify(rows.map((x) => [x.id, x.body])));
  t("T10c every row checked; untouched rows keep their text", rows.every((x) => x.qaChecked) && rows.find((x) => x.id === "r0").body === "Original body 0");
  t("T10d counters sum to the group", deltas.reduce((a, d) => a + d.checked, 0) === 8 && deltas.reduce((a, d) => a + (d.rewritten ?? 0), 0) === 1 && r.checked === 8, JSON.stringify(deltas));
  t("T10e rewrite tokens counted", r.inputTokens === 500 + 900 && r.outputTokens === 60 + 400, JSON.stringify(r));
  t("T10f stale translations of the rewritten row cleared", (globalThis.__fx.trDeleted ?? []).includes("r3") && !(globalThis.__fx.trDeleted ?? []).includes("r5"), JSON.stringify(globalThis.__fx.trDeleted));
  const genBody = JSON.parse(bodies.find((b) => !isSkeptic(b)));
  const genUser = genBody.messages[0].content;
  t("T10g rewrite prompt is the v2 prompt with the fix hint", /PRODUCT PROFILE/.test(genUser) && /"fix":"An earlier version did not match its \d star rating \(sounds lukewarm\)/.test(genUser) && !/talks about a pump/.test(genUser), genUser.slice(-600));
  const skUser = JSON.parse(bodies.find(isSkeptic)).messages[0].content;
  t("T10h v2 skeptic sees the product", skUser.startsWith("PRODUCT\nProduct: Night Renewal Cream") && /What it is for: Softens/.test(skUser), skUser.slice(0, 300));

  // T11: rewrite generation fails → originals kept, all checked
  fx(mkV2Rows());
  globalThis.fetch = async (_url, init) => isSkeptic(init.body)
    ? answer({ remove: [], rewrite: [{ n: 1, why: "off_product" }, { n: 3, why: "rating_mismatch" }], reason: "x" })
    : { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "sorry, no" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }), text: async () => "" };
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, undefined, { config: cfg, brandDisplayName: "Cellexia" });
  t("T11 a failed rewrite keeps the original and is marked checked", r.rewritten === 0 && r.rewriteFailed === 1 &&
    globalThis.__fx.rows.every((x) => x.qaChecked && x.body.startsWith("Original")), JSON.stringify(r));

  // T12: a row checked meanwhile is never rewritten (at most once)
  fx(mkV2Rows());
  globalThis.fetch = async (_url, init) => {
    if (isSkeptic(init.body)) return answer({ remove: [], rewrite: [{ n: 2, why: "off_product" }], reason: "x" });
    globalThis.__fx.rows.find((x) => x.id === "r1").qaChecked = true; // a concurrent resume got there first
    return genAnswer(1);
  };
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, undefined, { config: cfg, brandDisplayName: "Cellexia" });
  t("T12 the qaChecked guard blocks a second rewrite", r.rewritten === 0 && globalThis.__fx.rows.find((x) => x.id === "r1").body === "Original body 1", JSON.stringify(r));

  // T13: a v1 config ignores the rewrite list entirely
  fx(mkRows(6));
  globalThis.fetch = async () => answer({ remove: [1], rewrite: [{ n: 2, why: "off_product" }], reason: "x" });
  const v1cfg = svc.parseSyntheticConfig({ productId: "123", productTitle: "X", count: 6, languages: ["en"] }).config;
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", "b1", 20, undefined, undefined, { config: v1cfg });
  t("T13 v1 jobs: no rewrites, v1 behavior", r.removed === 1 && r.rewritten === 0 && globalThis.__fx.rows.every((x) => x.qaChecked), JSON.stringify(r));

  // T14: v2 skeptic prompt contract
  const skv2 = svc.buildSkepticSystemPromptV2();
  t("T14a v2 skeptic: remove + rewrite contract", /"rewrite": \[\{ "n"/.test(skv2) && /off_product/.test(skv2) && /rating_mismatch/.test(skv2) && /signs of a REAL shopper/.test(skv2));
  t("T14b v2 skeptic prompt has no em/en dashes", !/[\u2013\u2014]/.test(skv2));

  // T15 (v1.36): a story that does not add up is rewritten with its own hint
  t("T15a v2 skeptic checks the story against the review's own plan", /"story_mismatch": the review states a usage time that contradicts its "time_using"/.test(skv2));
  const cfg36 = svc.parseSyntheticConfig({ productId: "123", productTitle: "Night Renewal Cream", count: 8,
    languages: ["en"], dateStart: "2025-04-01", dateEnd: "2025-10-31", planVersion: 2,
    productProfile: { ...PROFILE, unitNoun: "jar", supplyWeeks: 6 } }).config;
  const plan36 = svc.buildBatchPlan(cfg36, BATCH);
  fx(plan36.map((spec, i) => ({ id: `r${i}`, shop: "s", isSynthetic: true, syntheticBatchId: BATCH, qaChecked: false,
    language: spec.language, rating: spec.rating, title: `T${i}`, body: `Original body ${i}`, authorName: spec.displayName, createdAt: new Date(2026, 0, 1 + i) })));
  const bodies36 = [];
  globalThis.fetch = async (_url, init) => {
    bodies36.push(init.body);
    if (isSkeptic(init.body)) return answer({ remove: [], rewrite: [{ n: 3, why: "story_mismatch", note: "3 jars over 7 months" }], reason: "x" });
    return genAnswer(1);
  };
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, undefined, { config: cfg36, brandDisplayName: "Cellexia" });
  const gen36 = JSON.parse(bodies36.find((b) => !isSkeptic(b))).messages[0].content;
  const sk36 = JSON.parse(bodies36.find(isSkeptic)).messages[0].content;
  t("T15b rewritten with the story hint, purchases only if the plan tells them", r.rewritten === 1 &&
    /told a purchase or usage story that does not add up \(3 jars over 7 months\)/.test(gen36) &&
    /mention purchases or units only if purchase_history is given/.test(gen36) && !/lasts about \d+ weeks/.test(gen36), gen36.slice(-500));
  t("T15c the skeptic knows how long a jar lasts", /one jar lasts about 6 weeks with the directed use/.test(sk36), sk36.slice(0, 400));

  // T16 (v1.36.2): every review is judged against its own plan
  fx(mkV2Rows());
  const bodies16 = [];
  globalThis.fetch = async (_url, init) => { bodies16.push(init.body); return answer({ remove: [], rewrite: [], reason: "clean" }); };
  await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, undefined, { config: cfg, brandDisplayName: "Cellexia" });
  const sk16 = JSON.parse(bodies16[0]).messages[0].content;
  const lines16 = sk16.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  t("T16a each review carries its plan: focus + usage time", lines16.length === 8 && lines16.every((l) => l.plan && l.plan.focus && l.plan.time_using), sk16.slice(0, 600));
  t("T16b purchase story in the plan only when the review tells one", lines16.every((l) => {
    const spec = plan.find((s) => s.displayName === mkV2Rows().find((r) => r.id === `r${l.n - 1}`).authorName);
    return ("purchase_history" in l.plan) === Boolean(spec.v2.mentionHistory);
  }));
  t("T16c unknown facts are named for the checker", /Unknown, so reviews must not describe them: scent, packaging/.test(sk16), sk16.slice(0, 500));
  const skv2b = svc.buildSkepticSystemPromptV2();
  t("T16d calibrated: rewrites are rare, contradictions only, impressions fine",
    /well under one in ten/.test(skv2b) && /CONTRADICTS the PRODUCT facts/.test(skv2b) && /Personal impressions/.test(skv2b) && !/does not support/.test(skv2b));

  // T17 (v1.36.2): "Rewrite reviews that miss their plan" off → the classic check
  const cfgOff = svc.parseSyntheticConfig({ productId: "123", productTitle: "Night Renewal Cream", count: 8,
    languages: ["en"], dateStart: "2025-04-01", dateEnd: "2025-10-31", planVersion: 2, productProfile: PROFILE, skepticRewrite: false }).config;
  t("T17a the switch is stored only when off", cfgOff.skepticRewrite === false && !("skepticRewrite" in cfg));
  fx(mkV2Rows());
  const bodies17 = [];
  globalThis.fetch = async (_url, init) => { bodies17.push(init.body); return answer({ remove: [1], rewrite: [{ n: 2, why: "off_product" }], reason: "x" }); };
  r = await svc.runSkepticPass("s", "sk", "claude-sonnet-5", BATCH, 20, undefined, undefined, { config: cfgOff, brandDisplayName: "Cellexia" });
  t("T17b off: classic prompt, no product block, nothing rewritten, removals still work",
    r.removed === 1 && r.rewritten === 0 && bodies17.length === 1 && JSON.parse(bodies17[0]).system === svc.buildSkepticSystemPrompt() &&
    JSON.parse(bodies17[0]).messages[0].content.startsWith("REVIEWS ("), JSON.stringify(r));

}

console.log(fail === 0 ? "\nALL SKEPTIC CASES PASS" : `\n${fail} FAILURE(S)`);
process.exit(fail ? 1 : 0);
