/**
 * v1.35 — the background job runner driving the product-grounded (v2)
 * generator end to end, against the REAL jobs/synthetic/skeptic/profile code
 * with an in-memory database and a scripted Claude (fetch is stubbed).
 *
 *  R1  v2 job with a profile: v2 prompts, every review created, the skeptic
 *      rewrites a mismatched review in place, counters + cost persisted
 *  R2  v2 job without a profile: the runner drafts one BEFORE generating,
 *      stores it in the job config and in ProductProfile, plans from it
 *  R3  the draft fails: the job still completes from the fallback profile
 *      and says so
 *  R4  resume guard: once the check phase began (a qaChecked row exists),
 *      a re-run never regenerates specs the skeptic deleted
 *  R5  a v1 config (no planVersion) still runs the frozen v1 generator
 */
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..").split(path.sep).join("/");
const require = createRequire(path.join(ROOT, "package.json"));
const esbuild = require("esbuild");
const fs = require("fs");

fs.writeFileSync(path.join(HERE, "jr-entry.js"),
  `export { enqueueGeneration, kickRunner } from "${ROOT}/app/services/jobs.server";
   export { parseSyntheticConfig, buildBatchPlan } from "${ROOT}/app/services/synthetic.server";`);
fs.writeFileSync(path.join(HERE, "jr-db-stub.js"), `
let seq = 0;
const db = () => globalThis.__db;
const isOp = (c) => c && typeof c === "object" && !(c instanceof Date) && !Array.isArray(c);
function matchVal(v, c) {
  if (isOp(c)) {
    if ("in" in c) return c.in.includes(v);
    if ("lt" in c) return v != null && v < c.lt;
    if ("not" in c) return v !== c.not;
    return true;
  }
  return v === c;
}
function matches(row, where = {}) {
  return Object.entries(where).every(([k, c]) => {
    if (c === undefined) return true;
    if (k === "OR") return c.some((w) => matches(row, w));
    if (k === "AND") return c.every((w) => matches(row, w));
    if (k === "shop_productId") return row.shop === c.shop && row.productId === c.productId;
    if (k === "shop_model") return row.shop === c.shop && row.model === c.model;
    return matchVal(row[k], c);
  });
}
function apply(row, data) {
  for (const [k, v] of Object.entries(data)) {
    if (isOp(v) && "increment" in v) row[k] = (row[k] ?? 0) + v.increment;
    else if (isOp(v) && "decrement" in v) row[k] = (row[k] ?? 0) - v.decrement;
    else if (k === "media") continue;
    else row[k] = v;
  }
  row.updatedAt = new Date();
  return row;
}
function sortRows(rows, orderBy) {
  const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  return [...rows].sort((a, b) => {
    for (const o of orders) {
      const [k, dir] = Object.entries(o)[0];
      if (a[k] < b[k]) return dir === "asc" ? -1 : 1;
      if (a[k] > b[k]) return dir === "asc" ? 1 : -1;
    }
    return 0;
  });
}
const DEFAULTS = {
  generationJob: () => ({ status: "QUEUED", created: 0, failed: 0, chunksTotal: 0, chunksDone: 0, inputTokens: 0, outputTokens: 0, costUsd: 0,
    checkedCount: 0, removedByCheck: 0, rewrittenByCheck: 0, rewriteFailedByCheck: 0, errors: "[]", cancelRequested: false,
    publishAt: null, publishedAt: null, startedAt: null, finishedAt: null, heartbeatAt: null, estimate: null, error: null }),
  review: () => ({ qaChecked: false, helpfulCount: 0, reply: null, replyAt: null }),
  productProfile: () => ({ edited: false, merchantNotes: "" }),
};
function table(name) {
  const rows = () => (db()[name] ??= []);
  const make = (data) => apply({ id: name + "_" + (++seq), createdAt: new Date(), ...(DEFAULTS[name]?.() ?? {}) }, data);
  return {
    create: async ({ data }) => { const r = make(data); rows().push(r); return { ...r }; },
    findUnique: async ({ where }) => { const r = rows().find((x) => matches(x, where)); return r ? { ...r } : null; },
    findFirst: async ({ where } = {}) => { const r = rows().find((x) => matches(x, where)); return r ? { ...r } : null; },
    findMany: async ({ where, orderBy, take } = {}) => {
      let out = sortRows(rows().filter((x) => matches(x, where)), orderBy);
      if (take) out = out.slice(0, take);
      return out.map((r) => ({ ...r }));
    },
    count: async ({ where } = {}) => rows().filter((x) => matches(x, where)).length,
    update: async ({ where, data }) => {
      const r = rows().find((x) => matches(x, where));
      if (!r) { const e = new Error("not found"); e.code = "P2025"; throw e; }
      return { ...apply(r, data) };
    },
    updateMany: async ({ where, data }) => { let n = 0; for (const r of rows()) if (matches(r, where)) { apply(r, data); n++; } return { count: n }; },
    deleteMany: async ({ where } = {}) => { const before = rows().length; db()[name] = rows().filter((x) => !matches(x, where)); return { count: before - db()[name].length }; },
    upsert: async ({ where, update, create }) => {
      const r = rows().find((x) => matches(x, where));
      if (r) return { ...apply(r, update) };
      const n = make(create); rows().push(n); return { ...n };
    },
    groupBy: async ({ by, where, _min }) => {
      const groups = new Map();
      for (const r of rows().filter((x) => matches(x, where))) {
        const key = by.map((k) => r[k]).join("|");
        const g = groups.get(key) ?? { ...Object.fromEntries(by.map((k) => [k, r[k]])), _min: { createdAt: r.createdAt } };
        if (_min?.createdAt && r.createdAt < g._min.createdAt) g._min.createdAt = r.createdAt;
        groups.set(key, g);
      }
      return [...groups.values()];
    },
    aggregate: async () => ({ _sum: {}, _count: 0, _avg: {} }),
  };
}
const prisma = new Proxy({}, { get: (_, name) => {
  if (name === "$transaction") return async (arg) => (typeof arg === "function" ? arg(prisma) : Promise.all(arg));
  return table(String(name));
} });
export default prisma;`);
fs.writeFileSync(path.join(HERE, "jr-shopify-stub.js"), "export const unauthenticated = { admin: async () => ({ admin: { graphql: async () => ({ json: async () => ({}) }) } }) };");
fs.writeFileSync(path.join(HERE, "jr-moderation-stub.js"), "export async function syncProductData(shop, productId) { (globalThis.__syncs ??= []).push(productId); }");
fs.writeFileSync(path.join(HERE, "jr-qna-stub.js"), "export async function invalidateAskAnswers() { globalThis.__invalidations = (globalThis.__invalidations ?? 0) + 1; }");
await esbuild.build({
  entryPoints: [path.join(HERE, "jr-entry.js")], bundle: true, platform: "node", format: "cjs",
  outfile: path.join(HERE, "jr.bundle.cjs"), logLevel: "error",
  plugins: [{ name: "stubs", setup(b) {
    b.onResolve({ filter: /^~\/db\.server$/ }, () => ({ path: path.join(HERE, "jr-db-stub.js") }));
    b.onResolve({ filter: /^~\/shopify\.server$/ }, () => ({ path: path.join(HERE, "jr-shopify-stub.js") }));
    b.onResolve({ filter: /moderation\.server$/ }, () => ({ path: path.join(HERE, "jr-moderation-stub.js") }));
    b.onResolve({ filter: /qna\.server$/ }, () => ({ path: path.join(HERE, "jr-qna-stub.js") }));
    b.onResolve({ filter: /^~\// }, (a) => {
      const base = path.join(ROOT, "app", a.path.slice(2));
      return { path: fs.existsSync(base + ".ts") ? base + ".ts" : base + ".tsx" };
    });
  }}],
});
const svc = require(path.join(HERE, "jr.bundle.cjs"));
let fail = 0;
const t = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) { fail++; if (detail !== undefined) console.log("   ", typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 700)); } };

const SHOP = "test.myshopify.com";
const PROFILE = {
  category: "face", area: "skin", productNoun: "night cream",
  primaryPurpose: "Softens the look of fine lines and wrinkles while you sleep.",
  secondaryBenefits: ["Firmer-feeling skin"], targetConcerns: ["fine_lines", "firmness"],
  expectedResults: [{ key: "fewer_lines", phrase: "softer-looking crow's feet", earliest: "m1_3" }],
  howItWorks: "Encapsulated retinol.", application: "A pea-sized amount at night.",
  timeline: { early: "", oneMonth: "", threeMonths: "" }, texture: "rich cream", scent: "", packaging: "",
  drawbacks: ["the price"],
};
const DRAFTED = { ...PROFILE, primaryPurpose: "Drafted: lifts and firms the jawline.", secondaryBenefits: [] };

function resetDb() {
  globalThis.__db = {
    setting: [{ shop: SHOP, aiProvider: "anthropic", anthropicApiKey: "sk-test", aiModel: "claude-sonnet-5",
      brandDisplayName: "Cellexia", previewToken: "tok", autoPublish: true }],
  };
  globalThis.__syncs = [];
  globalThis.__invalidations = 0;
}
const calls = [];
let analysisMode = "ok";
let skepticAnswer = () => ({ remove: [], rewrite: [], reason: "clean" });
const reply = (text, usage = { input_tokens: 1000, output_tokens: 500 }) => ({ ok: true, status: 200,
  headers: { get: () => null },
  json: async () => ({ content: [{ type: "text", text }], stop_reason: "end_turn", usage }), text: async () => "" });
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  const kind = body.system.startsWith("You read a product's own description") ? "analysis"
    : body.system.startsWith("You are a skeptical review auditor") ? "skeptic" : "generate";
  calls.push({ kind, system: body.system, user: body.messages[0].content });
  if (kind === "analysis") return analysisMode === "ok" ? reply(JSON.stringify(DRAFTED)) : reply("I cannot help with that.");
  if (kind === "skeptic") return reply(JSON.stringify(skepticAnswer(body.messages[0].content)), { input_tokens: 400, output_tokens: 60 });
  const specs = body.messages[0].content.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  return reply(JSON.stringify(specs.map((s) => ({ i: s.i, title: `Title ${s.i}`,
    body: `${s.fix ? "REWRITTEN " : ""}About: ${s.focus ?? "v1"} (${s.rating} stars)`, reply: s.reply_needed ? "Thank you!" : null }))));
};

async function runToEnd(jobId, timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    const job = globalThis.__db.generationJob.find((j) => j.id === jobId);
    if (job && ["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) return job;
    if (Date.now() - started > timeoutMs) return job;
    await new Promise((r) => setTimeout(r, 25));
  }
}
const config = (over = {}) => {
  const r = svc.parseSyntheticConfig({ productId: "777", productTitle: "Night Renewal Cream", productType: "Moisturizer",
    productDescription: "A rich night cream.", count: 16, targetAverage: 4.6, languages: ["en"],
    dateStart: "2025-04-01", dateEnd: "2025-10-31", repliesPercent: 25, skepticBatchSize: 8, ...over });
  if (!r.config) throw new Error(r.error);
  return r.config;
};
const reviewsOf = (job) => globalThis.__db.review.filter((r) => r.syntheticBatchId === job.batchId);

// ---------------------------------------------------------------- R1
{
  resetDb(); calls.length = 0;
  skepticAnswer = () => ({ remove: [], rewrite: [{ n: 1, why: "rating_mismatch", note: "lukewarm for 5 stars" }], reason: "x" });
  const queued = await svc.enqueueGeneration(SHOP, config({ planVersion: 2, productProfile: PROFILE, minTimeUsing: "w4" }), null);
  const job = await runToEnd(queued.id);
  const rows = reviewsOf(job);
  const gen = calls.filter((c) => c.kind === "generate");
  t("R1a job completes with every review", job.status === "COMPLETED" && rows.length === 16 && job.created === 16, JSON.stringify({ status: job.status, created: job.created, rows: rows.length, error: job.error }));
  t("R1b generation used the v2 prompts", gen.length >= 2 && gen.every((c) => c.user.startsWith("PRODUCT PROFILE") && /"focus" is the subject/.test(c.system)));
  t("R1c no profile analysis when the config carries one", !calls.some((c) => c.kind === "analysis"));
  t("R1d usage minimum honored in the stored attributes", rows.every((r) => ["m1_3", "m3_6", "gt_6m"].includes(r.timeUsing)), [...new Set(rows.map((r) => r.timeUsing))]);
  t("R1e skeptic v2 saw the product and rewrote one review per group in place", calls.some((c) => c.kind === "skeptic" && c.user.startsWith("PRODUCT\n")) &&
    job.rewrittenByCheck === 2 && rows.filter((r) => r.body.startsWith("REWRITTEN")).length === 2 && rows.length === 16, JSON.stringify({ rw: job.rewrittenByCheck, n: rows.filter((r) => r.body.startsWith("REWRITTEN")).length }));
  t("R1f all rows checked, counters add up", rows.every((r) => r.qaChecked) && job.checkedCount === 16 && job.removedByCheck === 0, JSON.stringify({ checked: job.checkedCount }));
  t("R1g tokens + cost persisted (generation + skeptic + rewrites)", job.inputTokens > 0 && job.costUsd > 0 && job.inputTokens === calls.length * 1000 - calls.filter((c) => c.kind === "skeptic").length * 600, JSON.stringify({ in: job.inputTokens, calls: calls.length }));
  t("R1h product synced, Q&A cache invalidated after rewrites", globalThis.__syncs.includes("777") && globalThis.__invalidations === 1);
}

// ---------------------------------------------------------------- R2
{
  resetDb(); calls.length = 0; analysisMode = "ok";
  skepticAnswer = () => ({ remove: [], rewrite: [], reason: "clean" });
  const queued = await svc.enqueueGeneration(SHOP, config({ planVersion: 2 }), null);
  const job = await runToEnd(queued.id);
  const firstGen = calls.findIndex((c) => c.kind === "generate");
  const analysisAt = calls.findIndex((c) => c.kind === "analysis");
  const stored = JSON.parse(job.config);
  t("R2a profile drafted BEFORE any generation", analysisAt === 0 && firstGen > analysisAt, calls.map((c) => c.kind).join(","));
  t("R2b drafted profile persisted into the job config (resume-stable)", stored.productProfile?.primaryPurpose === DRAFTED.primaryPurpose);
  t("R2c and stored for later launches", (globalThis.__db.productProfile ?? []).some((p) => p.productId === "777" && JSON.parse(p.profile).primaryPurpose === DRAFTED.primaryPurpose && p.edited === false));
  t("R2d reviews planned from the drafted profile", calls.filter((c) => c.kind === "generate").every((c) => c.user.includes(DRAFTED.primaryPurpose)) && job.status === "COMPLETED");
  t("R2e analysis tokens billed to the job", job.inputTokens >= 1000 * calls.filter((c) => c.kind !== "skeptic").length);
}

// ---------------------------------------------------------------- R3
{
  resetDb(); calls.length = 0; analysisMode = "fail";
  const queued = await svc.enqueueGeneration(SHOP, config({ planVersion: 2, extraProductInfo: "Visibly lifts the jawline in eight weeks. Apply nightly." }), null);
  const job = await runToEnd(queued.id);
  t("R3a a failed draft never fails the job", job.status === "COMPLETED" && reviewsOf(job).length === 16, JSON.stringify({ status: job.status, error: job.error }));
  t("R3b planned from the description-only fallback", calls.filter((c) => c.kind === "generate").every((c) => c.user.includes("What it is for: Visibly lifts the jawline in eight weeks.")));
  t("R3c the job says so", JSON.parse(job.errors).some((e) => /could not be drafted/.test(e)));
  t("R3d nothing stored as a profile", (globalThis.__db.productProfile ?? []).length === 0);
  analysisMode = "ok";
}

// ---------------------------------------------------------------- R4
{
  resetDb(); calls.length = 0;
  const cfg = config({ planVersion: 2, productProfile: PROFILE, count: 8 });
  const queued = await svc.enqueueGeneration(SHOP, cfg, null);
  // Simulate a crash mid-skeptic: wait for nothing — rewrite the job row
  // into "re-queued after a crash" with 7 of 8 rows left (one convicted and
  // deleted) and one row already qaChecked, checkedCount still 0.
  await runToEnd(queued.id);
  const job0 = globalThis.__db.generationJob.find((j) => j.id === queued.id);
  const rows = reviewsOf(job0);
  globalThis.__db.review = globalThis.__db.review.filter((r) => r.id !== rows[0].id);
  rows.slice(1).forEach((r, i) => { r.qaChecked = i === 0; });
  Object.assign(job0, { status: "QUEUED", checkedCount: 0, created: 7, finishedAt: null });
  calls.length = 0;
  svc.kickRunner();
  const job = await runToEnd(queued.id);
  t("R4a no spec regenerated once the check phase began", !calls.some((c) => c.kind === "generate") && reviewsOf(job).length === 7, calls.map((c) => c.kind).join(","));
  t("R4b the unchecked remainder is judged", calls.some((c) => c.kind === "skeptic") && reviewsOf(job).every((r) => r.qaChecked));
}

// ---------------------------------------------------------------- R5
{
  resetDb(); calls.length = 0;
  const queued = await svc.enqueueGeneration(SHOP, config({ hairProduct: false }), null);
  const job = await runToEnd(queued.id);
  const gen = calls.filter((c) => c.kind === "generate");
  t("R5a v1 config runs the frozen v1 generator", job.status === "COMPLETED" && gen.length > 0 && gen.every((c) => c.user.startsWith("PRODUCT CONTEXT") && /anti-aging skincare/.test(c.system)));
  t("R5b v1 skeptic: the v1 prompt, no product block", calls.filter((c) => c.kind === "skeptic").every((c) => c.user.startsWith("REVIEWS (")));
  t("R5c no profile analysis for v1", !calls.some((c) => c.kind === "analysis"));
}

for (const f of ["jr-entry.js", "jr-db-stub.js", "jr-shopify-stub.js", "jr-moderation-stub.js", "jr-qna-stub.js", "jr.bundle.cjs"]) {
  try { fs.unlinkSync(path.join(HERE, f)); } catch { /* already gone */ }
}
console.log(fail === 0 ? "\nALL JOB-RUNNER-V2 CASES PASS" : `\n${fail} JOB-RUNNER-V2 CASE(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
