// v1.37.2 — language tags must match the text. Runs the REAL
// language-check / language-repair / synthetic / translate services with the
// database and the network stubbed (dev-tests README conventions).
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

fs.writeFileSync(path.join(HERE, "lc-db-stub.js"), `
const fx = () => globalThis.__lc;
const prisma = {
  review: {
    findMany: async (q) => {
      const w = q?.where ?? {};
      let rows = [...fx().rows].sort((a, b) => (a.id < b.id ? -1 : 1));
      if (w.id?.in) rows = rows.filter((r) => w.id.in.includes(r.id));
      if (w.shop) rows = rows.filter((r) => r.shop === w.shop);
      if (w.status) rows = rows.filter((r) => r.status === w.status);
      if (q?.cursor) rows = rows.filter((r) => r.id > q.cursor.id);
      return (q?.take ? rows.slice(0, q.take) : rows).map((r) => ({ ...r }));
    },
    updateMany: async (q) => {
      let n = 0;
      for (const r of fx().rows) {
        if (r.id === q.where.id && r.language === q.where.language) { Object.assign(r, q.data); n++; }
      }
      return { count: n };
    },
  },
  translationCache: { findMany: async () => [], upsert: async () => ({}) },
  setting: {
    upsert: async () => ({ previewToken: "t", translationProvider: "deepl", deeplApiKey: "key:fx", aiModel: "claude-sonnet-5" }),
  },
  spendLedger: new Proxy({}, { get: () => async () => ({}) }),
};
export default prisma;`);
fs.writeFileSync(path.join(HERE, "lc-entry.js"),
  `export { detectLanguage, languageMismatch, reviewSample } from "${ROOT}/app/services/language-check.server";
   export { repairLanguageTags } from "${ROOT}/app/services/language-repair.server";
   export { generateChunkTexts, parseSyntheticConfig, buildBatchPlan } from "${ROOT}/app/services/synthetic.server";
   export { translateReviews } from "${ROOT}/app/services/translate.server";`);
fs.writeFileSync(path.join(HERE, "shopify-stub.js"), "export const unauthenticated = { admin: async () => ({ admin: null }) };");
await esbuild.build({
  entryPoints: [path.join(HERE, "lc-entry.js")], bundle: true, platform: "node", format: "cjs",
  outfile: path.join(HERE, "lc.bundle.cjs"), logLevel: "error",
  plugins: [{ name: "stubs", setup(b) {
    b.onResolve({ filter: /^~\/db\.server$/ }, () => ({ path: path.join(HERE, "lc-db-stub.js") }));
    b.onResolve({ filter: /^~\/shopify\.server$/ }, () => ({ path: path.join(HERE, "shopify-stub.js") }));
    b.onResolve({ filter: /^~\// }, (a) => {
      const base = path.join(ROOT, "app", a.path.slice(2));
      return { path: fs.existsSync(base + ".ts") ? base + ".ts" : base + ".tsx" };
    });
  }}],
});
const svc = require(path.join(HERE, "lc.bundle.cjs"));

let fail = 0;
const t = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) { fail++; console.log("   ", detail); } };
const errors = [];
const realError = console.error;
console.error = (...args) => { errors.push(args.map(String).join(" ")); };

// One everyday review sentence per storefront language.
const SAMPLES = {
  en: "I have been using this cream for two months and my skin is so much smoother, would buy it again",
  fr: "J'utilise cette crème depuis deux mois et ma peau est vraiment plus ferme, je ne regrette pas mon achat",
  de: "Ich benutze die Creme seit zwei Monaten und meine Haut ist wirklich glatter, ich bin sehr zufrieden damit",
  da: "Jeg har brugt cremen i to måneder og min hud er blevet meget blødere, jeg er rigtig glad for den",
  sv: "Jag har använt krämen i två månader och min hud är mycket mjukare, jag är väldigt nöjd med den",
  fi: "Olen käyttänyt tätä voidetta kaksi kuukautta ja ihoni on nyt paljon pehmeämpi, olen todella tyytyväinen",
  nl: "Ik gebruik deze crème nu twee maanden en mijn huid is echt veel zachter, ik ben er heel blij mee",
  it: "Uso questa crema da due mesi e la mia pelle è molto più liscia, sono davvero contenta di averla comprata",
  es: "Llevo dos meses con esta crema y mi piel está mucho más suave, la verdad es que estoy muy contenta",
  ar: "أستخدم هذا الكريم منذ شهرين وبشرتي أصبحت أنعم بكثير وأنا سعيدة جدا به",
  pl: "Używam tego kremu od dwóch miesięcy i moja skóra jest o wiele gładsza, jestem bardzo zadowolona z zakupu",
  "pt-PT": "Uso este creme há dois meses e a minha pele está muito mais lisa, não me arrependo nada da compra",
  ja: "このクリームを二ヶ月使っていますが、肌がとてもなめらかになりました。また買います。",
  nb: "Jeg har brukt kremen i to måneder og huden min er blitt veldig mye mykere, jeg er veldig fornøyd nå",
  ro: "Folosesc această cremă de două luni și pielea mea este mult mai fină, sunt foarte mulțumită de ea",
  hu: "Két hónapja használom ezt a krémet és a bőröm már nagyon sokkal simább lett, nagyon elégedett vagyok",
  el: "Χρησιμοποιώ αυτή την κρέμα εδώ και δύο μήνες και το δέρμα μου είναι πολύ πιο απαλό",
};

// L1 — every language is recognised, and never contradicts its own tag
for (const [locale, text] of Object.entries(SAMPLES)) {
  const got = svc.detectLanguage(text);
  const family = (x) => (x === "nb" ? "da" : x);
  t(`L1 ${locale} recognised`, family(got) === family(locale), `got ${got}`);
  t(`L1 ${locale} matches its own tag`, svc.languageMismatch(text, locale) === null, svc.languageMismatch(text, locale));
}

// L2 — every wrong tag is called out with the language actually written
{
  let wrong = [];
  for (const [tag] of Object.entries(SAMPLES)) {
    for (const [actual, text] of Object.entries(SAMPLES)) {
      if (tag === actual) continue;
      const danishNorwegian = ["da", "nb"].includes(tag) && ["da", "nb"].includes(actual);
      const got = svc.languageMismatch(text, tag);
      const want = danishNorwegian ? null : actual;
      const same = got === want || (got && want && ["da", "nb"].includes(got) && ["da", "nb"].includes(want));
      if (!same) wrong.push(`${tag}⇐${actual}: ${got}`);
    }
  }
  t("L2 all 17×16 wrong tags detected (da/nb never told apart)", wrong.length === 0, wrong.join(" | "));
}

// L3 — the cases the check must stay silent on
t("L3 short text is never judged", svc.languageMismatch("molto bene!!", "en") === null);
t("L3 casual text without diacritics still recognised",
  svc.languageMismatch("kupilam zestaw 3 sloikow z 20% znizka myslac ze to dobra oferta ale pot jest niepraktyczny i nie ekonomiczny", "en") === "pl",
  svc.languageMismatch("kupilam zestaw 3 sloikow z 20% znizka myslac ze to dobra oferta ale pot jest niepraktyczny i nie ekonomiczny", "en"));
t("L3 English brand words inside a German review are fine",
  svc.languageMismatch("Die Cellular Renewal Cream ist wirklich gut und meine Haut ist nach zwei Wochen schon viel glatter", "de") === null);
t("L3 an unsupported language is never retagged",
  svc.languageMismatch("Bu kremi iki aydır kullanıyorum ve cildim çok daha pürüzsüz oldu, gerçekten çok memnunum", "en") === null,
  svc.languageMismatch("Bu kremi iki aydır kullanıyorum ve cildim çok daha pürüzsüz oldu, gerçekten çok memnunum", "en"));
t("L3 unknown tag is left alone", svc.languageMismatch(SAMPLES.fr, "xx") === null);
t("L3 the live case: Portuguese text under an English tag",
  svc.languageMismatch(svc.reviewSample("Simplificou toda a minha rotina",
    "Antes usava três produtos diferentes para hidratação, firmeza e cuidado geral, e agora só uso este creme."), "en") === "pt-PT");

// R — repair sweep: retags only what is clearly wrong, never the text
{
  const row = (id, language, body, extra = {}) => ({ id, shop: "s.myshopify.com", language, title: null, body, ...extra });
  globalThis.__lc = { rows: [
    row("a1", "en", SAMPLES["pt-PT"]),          // wrong → pt-PT
    row("a2", "en", SAMPLES.en),                // right
    row("a3", "pl", SAMPLES.en),                // wrong → en
    row("a4", "en", "top!!"),                   // too short to judge
    row("a5", "da", SAMPLES.nb),                // same family, untouched
    row("a6", "fr", SAMPLES.fr),                // right
    row("a7", "en", SAMPLES.ja),                // wrong → ja
  ] };
  const before = JSON.stringify(globalThis.__lc.rows.map((r) => r.body));
  const r1 = await svc.repairLanguageTags();
  const tags = Object.fromEntries(globalThis.__lc.rows.map((r) => [r.id, r.language]));
  t("R1 wrong tags corrected", tags.a1 === "pt-PT" && tags.a3 === "en" && tags.a7 === "ja", JSON.stringify(tags));
  t("R2 right, short and da/nb rows untouched", tags.a2 === "en" && tags.a4 === "en" && tags.a5 === "da" && tags.a6 === "fr", JSON.stringify(tags));
  t("R3 counts", r1.scanned === 7 && r1.retagged === 3, JSON.stringify(r1));
  t("R4 text never modified", JSON.stringify(globalThis.__lc.rows.map((r) => r.body)) === before);
  const r2 = await svc.repairLanguageTags();
  t("R5 idempotent: second sweep changes nothing", r2.retagged === 0, JSON.stringify(r2));
}

// G — generator: a text in the wrong language is never stored under the plan's tag
{
  const parsed = svc.parseSyntheticConfig({ productId: "123", productTitle: "Cellular Renewal Cream", count: 8, languages: ["en"] });
  const specs = svc.buildBatchPlan(parsed.config, "11111111-2222-3333-4444-555555555555").slice(0, 2);
  const reply = (items) => ({ ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ content: [{ type: "text", text: JSON.stringify(items) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 50 } }),
    text: async () => "" });
  const EN1 = { title: "Good cream", body: SAMPLES.en };
  const PT = { title: "Simplificou toda a minha rotina", body: SAMPLES["pt-PT"] };
  const EN2 = { title: "Routine got simpler", body: "This is the only cream I use now and it has made my whole routine so much simpler than before" };

  let bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body).messages[0].content);
    return bodies.length === 1 ? reply([{ i: 1, ...EN1 }, { i: 2, ...PT }]) : reply([{ i: 1, ...EN2 }]);
  };
  let out = await svc.generateChunkTexts("k", "claude-sonnet-5", "Cellexia", parsed.config, specs);
  t("G1 wrong-language text asked for again, once, on its own", bodies.length === 2 && bodies[1].length < bodies[0].length, `calls ${bodies.length}`);
  t("G2 the redo replaces it; the good one is kept", out.texts?.get(0)?.body === SAMPLES.en && out.texts?.get(1)?.body === EN2.body, JSON.stringify([...(out.texts ?? [])]));
  t("G3 both calls are billed", out.inputTokens === 200 && out.outputTokens === 100, JSON.stringify(out));

  bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(init.body);
    return bodies.length === 1 ? reply([{ i: 1, ...EN1 }, { i: 2, ...PT }]) : reply([{ i: 1, ...PT }]);
  };
  out = await svc.generateChunkTexts("k", "claude-sonnet-5", "Cellexia", parsed.config, specs);
  t("G4 still wrong after the redo → dropped, never saved, no further calls",
    bodies.length === 2 && out.texts?.size === 1 && out.texts.has(0) && !out.texts.has(1), `calls ${bodies.length} size ${out.texts?.size}`);

  bodies = [];
  globalThis.fetch = async (_url, init) => { bodies.push(init.body); return reply([{ i: 1, ...EN1 }, { i: 2, ...EN2 }]); };
  out = await svc.generateChunkTexts("k", "claude-sonnet-5", "Cellexia", parsed.config, specs);
  t("G5 correct languages cost exactly one call", bodies.length === 1 && out.texts?.size === 2, `calls ${bodies.length}`);
}

// D — DeepL refusing the key is no longer silent
{
  globalThis.__lc = { rows: [{ id: "d1", shop: "s", status: "PUBLISHED", language: "pt-PT", title: null, body: SAMPLES["pt-PT"], reply: null }] };
  let hosts = [];
  globalThis.fetch = async (url) => { hosts.push(String(url)); return { ok: false, status: 403, json: async () => ({}), text: async () => "" }; };
  errors.length = 0;
  const first = await svc.translateReviews("s", ["d1"], "en");
  const second = await svc.translateReviews("s", ["d1"], "en");
  const logged = errors.filter((e) => /DeepL rejected the API key \(HTTP 403\)/.test(e));
  t("D1 both hosts tried, nothing served", hosts.length === 4 && Object.keys(first).length === 0 && Object.keys(second).length === 0, JSON.stringify({ hosts, first }));
  t("D2 the rejection is logged, once (not per page view)", logged.length === 1, JSON.stringify(errors));
}

console.error = realError;
console.log(fail === 0 ? "\nALL LANGUAGE-CHECK CASES PASS" : `\n${fail} FAILURE(S)`);
process.exit(fail ? 1 : 0);
