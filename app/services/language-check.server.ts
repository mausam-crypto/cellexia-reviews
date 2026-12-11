/**
 * Cellexia Reviews — "is this text really written in its tagged language?"
 *
 * A review's `language` column decides everything about translation: the
 * widget offers Translate only when it differs from the page language, and
 * translateReviews passes a review through untouched when it equals the
 * target. A wrong tag therefore makes a review permanently untranslatable
 * for exactly the shoppers who cannot read it (v1.37.2: 37 of 984 live
 * reviews were tagged "en" over Portuguese/Italian/Spanish/… text, because
 * the QA generator stored the PLANNED language without looking at what the
 * model actually wrote, and the storefront form stored the PAGE language).
 *
 * This module is the one deterministic check every writer shares. It is
 * deliberately conservative: it only speaks up when the text is CLEARLY in
 * another supported language, and stays silent (returns null) on short or
 * ambiguous text — a missed mismatch costs one untranslated review, a false
 * alarm would retag or drop a correct one.
 *
 * Method: script ranges settle ja / ar / el; for the Latin-script locales a
 * share-of-function-words score per language (the ~35 most frequent words,
 * matched with and without diacritics, since casual reviewers drop them).
 * A word several languages share counts for each of them in proportion
 * (1/n), so "la" or "har" cannot make Spanish look Italian or Swedish look
 * Danish. Danish and Norwegian Bokmål share almost all of those words, so
 * that pair is never called a mismatch against each other.
 */
import { SHOP_LOCALES, type ShopLocale } from "~/types/cellexia";

/** Fewer letter-words than this is not enough evidence to judge. */
const MIN_WORDS = 8;
/**
 * Thresholds, calibrated on the 984 live reviews at v1.37.1 (weighted
 * shares): the 37 truly mis-tagged ones scored >= 0.18 for their real
 * language, led the tag by >= 0.16 and left it <= 16% of that; among the 947
 * correct ones no other language ever outscored the tag at all.
 */
/** The winning language must own at least this weighted share of the words. */
const MIN_BEST_SHARE = 0.12;
/** …and lead the tagged language by at least this much… */
const MIN_LEAD = 0.1;
/** …while the tagged language explains less than this fraction of it. */
const MAX_TAGGED_RATIO = 0.4;
/** Share of letters that must be in a script for it to settle the answer. */
const SCRIPT_SHARE = 0.3;

const STOPWORDS: Record<string, string> = {
  en: "the and is it my was this for with have that not but after has been are of to in on i me so very just really would its it's i've don't than when what they you your about had were which there",
  fr: "le la les et est une des pour avec que je ma mon pas mais après très peau j'ai c'est ce cette sur dans plus au du qui ne été elle il ça mes aussi depuis vraiment",
  de: "der die das und ist ich nicht mit für eine haut nach aber sehr auch meine mein habe es ein sich auf den dem wie noch schon bei war bin wird oder einen wirklich",
  da: "og jeg er det en har min ikke med på af til den efter men meget hud et som været mit også for der kan var så nu lidt bare blevet synes",
  sv: "och jag är det en har min inte med på av till den efter men mycket hud ett som varit mitt också för att nu var så lite känns bara blivit tycker",
  nb: "og jeg er det en har min ikke med på av til den etter men veldig hud et som vært mitt også for å nå var så litt bare blitt synes",
  fi: "ja on ei että olen tämä ihoni mutta kun se oli nyt jo myös kuin vain iho todella sen minun ole hyvin tuote käytin käyttänyt ihan tätä jälkeen mitään",
  nl: "de het een en is ik niet met voor mijn huid na maar heel ook van op dat die heb ben te er nog al wel echt was naar dit zijn wat",
  it: "il la le e è un una per con che non ma dopo molto pelle mia mio ho di più sono questa questo mi si da anche della dei gli nel",
  es: "el la los las y es un una para con que no pero después muy piel mi he de más esta este me se lo ya al por del como desde",
  "pt-PT": "o a os as e é um uma para com que não mas depois muito pele minha meu de mais esta este me se já ao está uso há em na no também",
  pl: "i w nie się na to jest z że po moja skóra ale bardzo jak mi od do już tym ten mam jestem tego krem dla tak co czy",
  ro: "și este nu cu pentru că pe mai am după dar foarte pielea mea un o de la în se sunt acest această mi care din fost",
  hu: "és a az nem hogy egy is de már nagyon bőröm ez van volt csak még mint meg után én lett azt el ki ezt most",
};

function stripDiacritics(word: string): string {
  return word.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

const WORD_SETS: Array<[ShopLocale, Set<string>]> = (
  Object.entries(STOPWORDS) as Array<[ShopLocale, string]>
).map(([locale, list]) => {
  const set = new Set<string>();
  for (const word of list.split(" ")) {
    set.add(word);
    set.add(stripDiacritics(word));
  }
  return [locale, set];
});

/** word → 1 / (number of languages listing it). */
const WORD_WEIGHT = new Map<string, number>();
for (const [, set] of WORD_SETS) {
  for (const word of set) WORD_WEIGHT.set(word, (WORD_WEIGHT.get(word) ?? 0) + 1);
}
for (const [word, count] of WORD_WEIGHT) WORD_WEIGHT.set(word, 1 / count);

const SCRIPTS: Array<[ShopLocale, RegExp]> = [
  ["ja", /[぀-ヿ㐀-䶿一-鿿]/g],
  ["ar", /[؀-ۿݐ-ݿ]/g],
  ["el", /[Ͱ-Ͽἀ-῿]/g],
];

/** Locales whose function words overlap too much to tell apart reliably. */
function sameFamily(a: string, b: string): boolean {
  return (a === "da" || a === "nb") && (b === "da" || b === "nb");
}

/**
 * The supported language `text` is clearly written in, or null when the
 * evidence is too thin to say (short text, unsupported language, a mix).
 */
export function detectLanguage(text: string): ShopLocale | null {
  const scored = scoreText(text);
  if (!scored) return null;
  if (scored.script) return scored.script;
  const { best, bestShare } = scored;
  return best && bestShare >= MIN_BEST_SHARE ? best : null;
}

/**
 * When `text` is clearly written in a supported language OTHER than
 * `tagged`, returns that language; otherwise null (matches, or not sure).
 */
export function languageMismatch(text: string, tagged: string): ShopLocale | null {
  if (!(SHOP_LOCALES as readonly string[]).includes(tagged)) return null;
  const scored = scoreText(text);
  if (!scored) return null;
  if (scored.script) return scored.script === tagged ? null : scored.script;
  const { best, bestShare, shares } = scored;
  if (!best || best === tagged || sameFamily(best, tagged)) return null;
  if (bestShare < MIN_BEST_SHARE) return null;
  // A script-settled tag (ja / ar / el) has no word list: Latin text that is
  // clearly some other language is a mismatch on its own.
  const taggedShare = shares.get(tagged as ShopLocale) ?? 0;
  if (bestShare - taggedShare < MIN_LEAD) return null;
  if (taggedShare > bestShare * MAX_TAGGED_RATIO) return null;
  return best;
}

interface Scored {
  script: ShopLocale | null;
  best: ShopLocale | null;
  bestShare: number;
  shares: Map<ShopLocale, number>;
}

function scoreText(text: string): Scored | null {
  if (typeof text !== "string") return null;
  const lower = text.toLowerCase();
  const letters = lower.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return null;
  for (const [locale, range] of SCRIPTS) {
    const hits = lower.match(range)?.length ?? 0;
    if (hits >= 4 && hits / letters >= SCRIPT_SHARE) {
      return { script: locale, best: null, bestShare: 0, shares: new Map() };
    }
  }
  const words = lower.match(/\p{L}+(?:['’]\p{L}+)?/gu) ?? [];
  if (words.length < MIN_WORDS) return null;
  const shares = new Map<ShopLocale, number>();
  let best: ShopLocale | null = null;
  let bestShare = 0;
  for (const [locale, set] of WORD_SETS) {
    let hits = 0;
    for (const raw of words) {
      const word = raw.replace("’", "'");
      const listed = set.has(word) ? word : stripDiacritics(word);
      if (set.has(listed)) hits += WORD_WEIGHT.get(listed) ?? 0;
    }
    const share = hits / words.length;
    shares.set(locale, share);
    if (share > bestShare) {
      best = locale;
      bestShare = share;
    }
  }
  return { script: null, best, bestShare, shares };
}

/** Title + body as one sample (the title alone is usually too short). */
export function reviewSample(title: string | null | undefined, body: string): string {
  return `${title ?? ""}. ${body}`;
}
