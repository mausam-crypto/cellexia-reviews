/**
 * v1.35 — golden fingerprints of the FROZEN v1 generator.
 *
 * Old jobs (configs without planVersion: 2) must rebuild byte-identical plans
 * and prompts forever: "Retry remaining", stale-job recovery and jobs queued
 * across an upgrade all re-run buildBatchPlan on the stored config, and the
 * resume-by-exclusion planner matches stored reviewer names against it. These
 * hashes were captured from the v1.34 code before the v2 planner landed.
 *
 *  G1  parseSyntheticConfig output (key set and values) for legacy input
 *  G2  buildBatchPlan output
 *  G3  buildUserContent for every chunk of the plan
 *  G4  buildSystemPrompt (skincare + hair) and buildSkepticSystemPrompt
 *
 * Run with GOLDEN_PRINT=1 to print fresh hashes (only when deliberately
 * re-baselining — a v1 hash change is a resume-breaking regression).
 */
import { createRequire } from "module";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..").split(path.sep).join("/");
const require = createRequire(path.join(ROOT, "package.json"));
const esbuild = require("esbuild");
const fs = require("fs");
fs.writeFileSync(path.join(HERE, "gv-entry.js"),
  `export { parseSyntheticConfig, buildBatchPlan, buildSystemPrompt, buildUserContent, buildSkepticSystemPrompt, SYNTHETIC_CHUNK_SIZE } from "${ROOT}/app/services/synthetic.server";`);
fs.writeFileSync(path.join(HERE, "gv-db-stub.js"),
  "const prisma = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => ({}) }) });\nexport default prisma;");
fs.writeFileSync(path.join(HERE, "gv-shopify-stub.js"), "export const unauthenticated = { admin: async () => ({ admin: null }) };");
await esbuild.build({
  entryPoints: [path.join(HERE, "gv-entry.js")], bundle: true, platform: "node", format: "cjs",
  outfile: path.join(HERE, "gv.bundle.cjs"),
  plugins: [{ name: "stubs", setup(b) {
    b.onResolve({ filter: /^~\/db\.server$/ }, () => ({ path: path.join(HERE, "gv-db-stub.js") }));
    b.onResolve({ filter: /^~\/shopify\.server$/ }, () => ({ path: path.join(HERE, "gv-shopify-stub.js") }));
    b.onResolve({ filter: /^~\// }, (a) => {
      const base = path.join(ROOT, "app", a.path.slice(2));
      return { path: fs.existsSync(base + ".ts") ? base + ".ts" : base + ".tsx" };
    });
  }}],
});
const svc = require(path.join(HERE, "gv.bundle.cjs"));
let fail = 0;
const t = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) { fail++; if (detail !== undefined) console.log("   ", detail); } };
const sha = (value) => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex").slice(0, 16);

const PRODUCT = {
  productId: "8654321098765",
  productTitle: "Night Renewal Cream",
  productHandle: "night-renewal-cream",
  productDescription: "A rich night cream with encapsulated retinol and ceramides.\nSoftens the look of fine lines and wrinkles over 8 to 12 weeks.",
  productType: "Moisturizer",
  productTags: ["night", "retinol", "mature skin"],
  productVariants: ["30 ml", "50 ml"],
  dateStart: "2025-04-01",
  dateEnd: "2025-10-31",
};

// Dates end in the past on purpose: plan timestamps clamp to Date.now().
const CASES = [
  { id: "default-en", batchId: "11111111-1111-4111-8111-111111111111",
    raw: { ...PRODUCT, count: 37, targetAverage: 4.6, languages: ["en"] } },
  { id: "weighted-multi", batchId: "22222222-2222-4222-8222-222222222222",
    raw: { ...PRODUCT, count: 50, targetAverage: 4.3, languages: ["en", "fr", "de"],
      languageWeights: { en: 50, fr: 30, de: 20 }, assignVariants: true,
      variantWeights: { __none__: 20, "30 ml": 40, "50 ml": 40 }, repliesPercent: 30 } },
  { id: "hair-sloppy", batchId: "33333333-3333-4333-8333-333333333333",
    raw: { ...PRODUCT, productTitle: "Deep Repair Hair Serum", count: 24, targetAverage: 4.8,
      languages: ["en", "es"], hairProduct: true, humanTouch: 100,
      extraProductInfo: "Leave-in serum for dry lengths. Light herbal scent." } },
  { id: "no-attrs-low", batchId: "44444444-4444-4444-8444-444444444444",
    raw: { ...PRODUCT, count: 9, targetAverage: 2.3, languages: ["en"], structuredAttrs: false,
      humanTouch: 0, repliesPercent: 50, status: "PENDING" } },
  { id: "legacy-jitter", batchId: "55555555-5555-4555-8555-555555555555",
    raw: { ...PRODUCT, count: 61, targetAverage: 3.4, languages: ["en", "ja", "ar"],
      assignVariants: true, verifiedPercent: 65, maxHelpfulVotes: 40 } },
];

const EXPECTED = {
  "default-en": { config: "aba04ab9cdff8f12", plan: "9ea08ff0c719d8ff", content: "c27e3d087bccbb29" },
  "weighted-multi": { config: "1df6713437a3a565", plan: "2d6b9d042552a77a", content: "b39369d907e46dd3" },
  "hair-sloppy": { config: "529874778b2a862f", plan: "f04684bd1bbb9a7a", content: "0ab631c3a494adda" },
  "no-attrs-low": { config: "7af8eaa0ba1ff384", plan: "42332cabac6c286e", content: "deeb4295d12997db" },
  "legacy-jitter": { config: "17c38d59c9a60105", plan: "91eeb6509614fa29", content: "3786bd5ac25a2216" },
  prompts: { system: "143106a6ae54437e", systemHair: "a5e30c6826bbe5ef", skeptic: "53fd5eeb7b594340" },
};

const actual = {};
for (const c of CASES) {
  const parsed = svc.parseSyntheticConfig(c.raw);
  if (!parsed.config) { t(`${c.id} parses`, false, parsed.error); continue; }
  const plan = svc.buildBatchPlan(parsed.config, c.batchId);
  const contents = [];
  for (let i = 0; i < plan.length; i += svc.SYNTHETIC_CHUNK_SIZE) {
    contents.push(svc.buildUserContent(parsed.config, plan.slice(i, i + svc.SYNTHETIC_CHUNK_SIZE)));
  }
  actual[c.id] = { config: sha(parsed.config), plan: sha(plan), content: sha(contents.join("\n<chunk>\n")) };
}
actual.prompts = {
  system: sha(svc.buildSystemPrompt("Cellexia")),
  systemHair: sha(svc.buildSystemPrompt("Cellexia", true)),
  skeptic: sha(svc.buildSkepticSystemPrompt()),
};

if (process.env.GOLDEN_PRINT) {
  console.log(JSON.stringify(actual, null, 2));
  process.exit(0);
}

for (const c of CASES) {
  const a = actual[c.id];
  const e = EXPECTED[c.id];
  if (!a) continue;
  t(`G1 ${c.id}: parsed config unchanged`, a.config === e.config, `${a.config} != ${e.config}`);
  t(`G2 ${c.id}: batch plan unchanged`, a.plan === e.plan, `${a.plan} != ${e.plan}`);
  t(`G3 ${c.id}: chunk prompts unchanged`, a.content === e.content, `${a.content} != ${e.content}`);
}
t("G4a system prompt unchanged", actual.prompts.system === EXPECTED.prompts.system, actual.prompts.system);
t("G4b hair system prompt unchanged", actual.prompts.systemHair === EXPECTED.prompts.systemHair, actual.prompts.systemHair);
t("G4c skeptic prompt unchanged", actual.prompts.skeptic === EXPECTED.prompts.skeptic, actual.prompts.skeptic);

for (const f of ["gv-entry.js", "gv-db-stub.js", "gv-shopify-stub.js", "gv.bundle.cjs"]) {
  try { fs.unlinkSync(path.join(HERE, f)); } catch { /* already gone */ }
}
console.log(fail === 0 ? "\nALL GOLDEN-V1 CASES PASS" : `\n${fail} GOLDEN-V1 CASE(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
