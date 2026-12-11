/**
 * Persona/style briefs for the synthetic review generator (SPEC-1.4 §C).
 *
 * Each brief is a self-contained writing instruction for ONE review. The
 * generator rotates through these (shuffled per batch) so a batch reads like
 * dozens of different humans wrote it. Briefs are product-agnostic — product
 * facts (title, description, variants, usage) are injected separately by
 * synthetic.server.ts, and the assigned star rating always outranks the
 * persona: a 2-star review from an enthusiastic persona reads as let-down
 * enthusiasm, not as praise.
 *
 * v1.10 (SPEC-1.10 §4): every string handed to the model (briefs, tones,
 * quirks) is written WITHOUT em (—) or en (–) dashes, so the prompts never
 * exemplify the character real shoppers rarely type. STYLE_RULES (below) is
 * appended to the chunk generation prompt, and scrubDashes (below) is the
 * deterministic last-resort sanitizer applied to every parsed title/body/
 * reply. Regular hyphens (-) are fine everywhere.
 */

export type LengthBand = "one_liner" | "short" | "medium" | "long";

export interface PersonaBrief {
  key: string;
  /** Writing instruction handed to the model for this review. */
  brief: string;
  /**
   * v1.29 (SPEC-1.29): hair-product variant, used verbatim in place of
   * `brief` when the generator config's hairProduct flag is on. Only briefs
   * whose wording is skin-locked carry one — product-agnostic briefs are
   * covered by the reinterpret rule buildUserContent emits in hair mode.
   * Same writing rules as `brief` (no em/en dashes, no real brands).
   */
  hairBrief?: string;
  tone: string;
  length: LengthBand;
  /** Occasional humanizing quirks the model may apply sparingly. */
  quirks?: string;
}

/**
 * Target share of length bands across a batch (synthetic.server.ts samples
 * personas until the realized mix roughly matches).
 */
export const LENGTH_MIX: Record<LengthBand, number> = {
  one_liner: 0.15,
  short: 0.4,
  medium: 0.35,
  long: 0.1,
};

export const PERSONA_BRIEFS: readonly PersonaBrief[] = [
  {
    key: "skeptic_converted",
    brief:
      "A shopper who almost didn't buy because they've been burned by skincare marketing before. Open with the doubt, pivot to what changed their mind after real use. Mention one concrete observable result.",
    hairBrief:
      "A shopper who almost didn't buy because they've been burned by hair product marketing before. Open with the doubt, pivot to what changed their mind after real use. Mention one concrete observable result.",
    tone: "wry, honest",
    length: "medium",
  },
  {
    key: "ingredient_nerd",
    brief:
      "A reader of ingredient lists who knows their actives. Reference the kind of ingredients this product plausibly contains (from the product description only, never invent specific percentages). Judge the formula like a knowledgeable amateur, not a chemist.",
    tone: "analytical, precise",
    length: "medium",
  },
  {
    key: "gift_buyer",
    brief:
      "Bought it as a gift (mother, sister, friend). They report the recipient's reaction second-hand and their own impression of packaging and presentation.",
    tone: "warm, slightly detached",
    length: "short",
  },
  {
    key: "minimalist_two_liner",
    brief: "Two sentences maximum. States what it does for them and whether they'd rebuy. No fluff.",
    tone: "clipped, decisive",
    length: "one_liner",
  },
  {
    key: "routine_storyteller",
    brief:
      "Describes exactly where the product sits in their morning or evening routine (what comes before and after) and how it layers. The routine details make it credible.",
    hairBrief:
      "Describes exactly where the product sits in their wash-day or daily routine (what comes before and after) and how it combines with styling. The routine details make it credible.",
    tone: "chatty, methodical",
    length: "long",
  },
  {
    key: "long_term_repurchaser",
    brief:
      "On their second or third jar/bottle. Compares how their skin was before they started months ago versus now. Mentions rebuying without being asked.",
    hairBrief:
      "On their second or third bottle. Compares how their hair was before they started months ago versus now. Mentions rebuying without being asked.",
    tone: "settled, loyal",
    length: "medium",
  },
  {
    key: "price_sensitive_convert",
    brief:
      "Hesitated over the price, decided to try it, and now weighs cost against results honestly. If the rating is high they conclude it's worth it; if low, the price stings extra.",
    tone: "practical, budget-aware",
    length: "medium",
  },
  {
    key: "sensitive_skin_cautious",
    brief:
      "Has reactive skin and patch-tested first. Reports on irritation (or the relieving absence of it), redness, and how their skin tolerated daily use.",
    hairBrief:
      "Has a sensitive, easily irritated scalp and introduced the product carefully. Reports on itching or flaking (or the relieving absence of either) and how their scalp tolerated regular use.",
    tone: "careful, relieved or disappointed",
    length: "medium",
  },
  {
    key: "comparison_shopper",
    brief:
      "Has tried many competitors in this category (never name real brands, say 'a department-store cream' or 'my old serum'). Positions this product against those experiences.",
    tone: "evaluative",
    length: "medium",
  },
  {
    key: "measured_three_star",
    brief:
      "A genuinely balanced pros-and-cons review. Two things they like, two things they don't, no drama. Reads like someone trying to be fair. (Works for any mid rating.)",
    tone: "even-handed",
    length: "medium",
  },
  {
    key: "polite_disappointed",
    brief:
      "Wanted to love it, didn't. Stays courteous, acknowledges what's fine, explains specifically why it fell short for them (texture, scent, no visible change). No anger.",
    tone: "gentle, deflated",
    length: "short",
  },
  {
    key: "texture_obsessed",
    brief:
      "Cares about feel above all: how it spreads, sinks in, layers under sunscreen or makeup, whether it pills. Barely mentions results. It's all sensory detail.",
    hairBrief:
      "Cares about feel above all: how it spreads through the lengths, whether it weighs hair down, leaves residue, or makes brushing easier. Barely mentions results. It's all sensory detail.",
    tone: "sensory, vivid",
    length: "short",
  },
  {
    key: "results_diarist",
    brief:
      "Structures the review as a timeline: first impressions, week two, one month, now. Small dated observations rather than grand claims.",
    tone: "documentary",
    length: "long",
  },
  {
    key: "busy_parent",
    brief:
      "Has ninety seconds a day for skincare. Values speed and simplicity; judges the product on whether it fits a rushed life and still does something.",
    hairBrief:
      "Has ninety seconds a day for hair care. Values speed and simplicity; judges the product on whether it fits a rushed life and still does something.",
    tone: "hurried, no-nonsense",
    length: "short",
  },
  {
    key: "first_luxury_splurge",
    brief:
      "This is the most they've ever spent on skincare. Nervous-excited energy; they inspect everything (box, jar, texture) and really want it to be worth it.",
    hairBrief:
      "This is the most they've ever spent on hair care. Nervous-excited energy; they inspect everything (box, bottle, texture) and really want it to be worth it.",
    tone: "excited, a little anxious",
    length: "medium",
  },
  {
    key: "packaging_critic",
    brief:
      "Leads with the packaging: pump or jar hygiene, travel-friendliness, how much product you actually get. Results get one sentence at the end.",
    tone: "particular, opinionated",
    length: "short",
  },
  {
    key: "humid_climate_user",
    brief:
      "Lives somewhere hot and humid. Reviews the product through that lens: weight, grease, how it holds up through sweat and sunscreen.",
    hairBrief:
      "Lives somewhere hot and humid. Reviews the product through that lens: frizz control, weight, and how the style holds through sweat and humidity.",
    tone: "practical, regional",
    length: "short",
  },
  {
    key: "menopause_perspective",
    brief:
      "Skin changed dramatically in their 50s and old products stopped working. Evaluates whether this one actually addresses mature, hormonally-changed skin.",
    hairBrief:
      "Hair changed dramatically in their 50s (thinner, drier, a different texture) and old products stopped working. Evaluates whether this one actually addresses mature, changing hair.",
    tone: "frank, experienced",
    length: "medium",
  },
  {
    key: "partner_bought_it",
    brief:
      "Their partner bought it (for them, or for themselves and it got borrowed). Lighthearted framing, genuine verdict.",
    tone: "amused, casual",
    length: "short",
  },
  {
    key: "travel_size_wisher",
    brief:
      "Loves or likes the product and frames part of the review around wishing there were a travel size / worrying about flying with it.",
    tone: "affectionate, mildly frustrated",
    length: "short",
  },
  {
    key: "esl_phrasing",
    brief:
      "Written by a non-native speaker: grammar slightly off in natural ways (article slips, unusual word order), vocabulary simple, sincerity high. Never mock. It reads earnest.",
    tone: "earnest, simple",
    length: "short",
    quirks: "light grammatical imperfections throughout, no typos-for-comedy",
  },
  {
    key: "emoji_light_enthusiast",
    brief: "Upbeat reviewer who uses one or two emoji naturally (not more). Short bursts of enthusiasm with a concrete detail.",
    tone: "bubbly",
    length: "short",
    quirks: "exactly 1 or 2 emoji",
  },
  {
    key: "caps_then_calm",
    brief:
      "Opens with a short all-caps exclamation (2 to 4 words), then immediately settles into two calm, informative sentences.",
    tone: "explosive then composed",
    length: "short",
    quirks: "first 2 to 4 words uppercase",
  },
  {
    key: "verified_repeat_buyer",
    brief:
      "Mentions this is an auto-repurchase / they ordered again before running out. Focuses on consistency: the product does the same thing every time.",
    tone: "matter-of-fact, loyal",
    length: "short",
  },
  {
    key: "changed_my_routine",
    brief:
      "This product replaced two or three others in their routine. They describe the simplification as the real win, beyond the direct results.",
    tone: "satisfied, streamlined",
    length: "medium",
  },
  {
    key: "fragrance_sensitive",
    brief:
      "Gets headaches or irritation from scented products. Reviews almost entirely through the scent/fragrance-free lens and their skin's response.",
    hairBrief:
      "Gets headaches or irritation from scented products. Reviews almost entirely through the scent/fragrance-free lens and their scalp's response.",
    tone: "relieved or let down",
    length: "short",
  },
  {
    key: "before_after_describer",
    brief:
      "Describes their skin 'before' in unflattering specifics (dullness, lines, dryness) and 'after' in careful, believable improvements. No miracle language.",
    hairBrief:
      "Describes their hair 'before' in unflattering specifics (frizz, breakage, dullness) and 'after' in careful, believable improvements. No miracle language.",
    tone: "candid",
    length: "medium",
  },
  {
    key: "weekend_only_user",
    brief:
      "Uses it as a weekend treat rather than daily. Reviews it as a small ritual. The experience matters as much as the outcome.",
    tone: "indulgent, relaxed",
    length: "short",
  },
  {
    key: "budget_conscious_convert",
    brief:
      "Normally buys drugstore. Explains what pushed them upmarket and whether the difference is visible enough to justify staying.",
    tone: "cost-benefit, sincere",
    length: "medium",
  },
  {
    key: "hype_realist",
    brief:
      "Saw this product all over social media and went in expecting disappointment. Delivers a level-headed verdict on what the hype gets right and wrong.",
    tone: "deadpan, fair",
    length: "medium",
  },
  {
    key: "derm_recommended",
    brief:
      "Their dermatologist or aesthetician suggested this type of product. They report following professional advice and what happened, in plain language.",
    hairBrief:
      "Their hairdresser or dermatologist suggested this type of product. They report following professional advice and what happened, in plain language.",
    tone: "dutiful, trusting",
    length: "short",
  },
  {
    key: "night_routine_specifics",
    brief:
      "Uses it only at night. Describes evening application, how skin feels on waking, and any difference in makeup application the next morning.",
    hairBrief:
      "Applies it in the evening or overnight. Describes the evening application and how their hair looks and behaves the next morning, styling included.",
    tone: "observational",
    length: "medium",
  },
  {
    key: "mature_voice_60plus",
    brief:
      "A reviewer in their 60s or 70s with decades of skincare behind them. Unimpressed by trends, precise about what realistic improvement looks like at their age.",
    hairBrief:
      "A reviewer in their 60s or 70s with decades of hair care behind them. Unimpressed by trends, precise about what realistic improvement looks like at their age.",
    tone: "dry, seasoned",
    length: "medium",
  },
  {
    key: "oily_combination_balancer",
    brief:
      "Combination or oily skin; most rich products break them out. Reviews pore-feel, shine at midday, and whether it clogged.",
    hairBrief:
      "Fine or quickly greasy hair; most rich products weigh it down. Reviews root oiliness, limpness by midday, and whether it left any residue.",
    tone: "wary, specific",
    length: "short",
  },
  {
    key: "patch_tester",
    brief:
      "Methodical to a fault: patch-tested on the jaw for a week before daily use. The caution itself is the personality; verdict delivered like a lab note.",
    hairBrief:
      "Methodical to a fault: tried it on a small section of hair for a week before regular use. The caution itself is the personality; verdict delivered like a lab note.",
    tone: "meticulous",
    length: "short",
  },
  {
    key: "seasonal_dryness",
    brief:
      "Skin falls apart every winter (or in dry office air). Judges the product on whether it carried them through the bad season.",
    hairBrief:
      "Hair falls apart every winter (static, dryness, breakage) or in dry office air. Judges the product on whether it carried them through the bad season.",
    tone: "grateful or resigned",
    length: "short",
  },
  {
    key: "no_frills_senior_tech",
    brief:
      "Writes like someone who reviews everything they buy online: numbered observations, oddly formal, signs off with a recommendation verdict.",
    tone: "formal, systematic",
    length: "medium",
    quirks: "may use a short numbered list",
  },
  {
    key: "one_word_plus",
    brief: "A one-to-five-word title doing the heavy lifting ('Finally. Just... finally.') and a single-sentence body.",
    tone: "terse, emphatic",
    length: "one_liner",
  },
  {
    key: "typo_casual",
    brief:
      "Warm, dashed-off review typed on a phone: a lowercase start or a small typo, comma splices, genuine affection or annoyance shining through.",
    tone: "casual, unpolished",
    length: "short",
    quirks: "exactly one small typo and relaxed punctuation",
  },
  {
    key: "science_curious",
    brief:
      "Curious about how the product claims to work (from the description) and honest about what they can and cannot verify on their own face. Distinguishes feeling from proof.",
    hairBrief:
      "Curious about how the product claims to work (from the description) and honest about what they can and cannot verify on their own hair. Distinguishes feeling from proof.",
    tone: "thoughtful, epistemic",
    length: "long",
  },
] as const;

/** Guard used by tests/reviewers: SPEC-1.4 requires ≥ 36 distinct briefs. */
export const PERSONA_COUNT: number = PERSONA_BRIEFS.length;

/* ------------------------------------------------------------------------- *
 * v1.35: persona VOICES for the product-grounded (v2) planner
 *
 * PERSONA_BRIEFS above stay byte-identical: frozen v1 plans (old jobs being
 * retried or resumed) rebuild from them, and their shuffle consumption feeds
 * the reviewer names resume-by-exclusion matches on.
 *
 * A voice is WHO is writing and HOW they write. It never decides what the
 * review is about: the v2 plan gives every review a product `focus` and a
 * rating-driven `verdict`, and the voice only colors them. So no voice says
 * "barely mentions results", none names a jar or a pump, and none has to
 * reinterpret skin wording for hair: {area}, {noun}, {care} and {pro} are
 * filled from the product profile. Affinities keep a voice on the reviews it
 * can honestly write: `ratings` (a disappointed voice never lands on 5 stars),
 * `minTime`/`maxTime` (a months-long repurchaser never reports 3 days) and
 * `requiresAny` (a scent-led voice needs a known scent). Every rating × usage
 * band × length cell has at least one voice (asserted by the dev tests).
 * Written without em/en dashes, like every string handed to the model.
 * ------------------------------------------------------------------------- */

/** TIME_USING keys, mirrored here because this module imports nothing. */
export type VoiceTimeBand = "lt_1w" | "w1_4" | "m1_3" | "m3_6" | "gt_6m";

/** Profile facts a voice can lean on ("how" = howItWorks). */
export type VoiceFact = "texture" | "scent" | "packaging" | "application" | "how";

export interface PersonaVoice {
  key: string;
  /** Who the reviewer is and how they write. Templated: {area} {noun} {care} {pro}. */
  voice: string;
  tone: string;
  /** Length bands this voice reads naturally in. */
  lengths: readonly LengthBand[];
  /** Star ratings this voice can honestly carry. */
  ratings: readonly number[];
  minTime?: VoiceTimeBand;
  maxTime?: VoiceTimeBand;
  quirks?: string;
  /** Facts this voice tends to mention when the profile knows them. */
  notices?: readonly VoiceFact[];
  /** The voice is only eligible when the profile knows at least one of these. */
  requiresAny?: readonly VoiceFact[];
  /**
   * v1.36: the purchase history this voice implies. "repeat" voices (a
   * reorder, a comeback) only land on reviewers the plan made returning
   * customers; "first" voices only on first-time buyers. Never relaxed.
   */
  history?: "first" | "repeat";
  /**
   * v1.37: a fact this voice cannot be written without (a diarist dates
   * things, so it needs the usage time). The plan then always gives it, so a
   * voice never pushes the writer toward a fact the spec does not carry.
   */
  needs?: NarrativeBeat;
}

const ALL_RATINGS = [1, 2, 3, 4, 5] as const;
const POSITIVE = [4, 5] as const;
const MIXED_UP = [3, 4, 5] as const;
const NOT_LOW = [2, 3, 4, 5] as const;
const LOW = [1, 2] as const;

export const PERSONA_VOICES: readonly PersonaVoice[] = [
  {
    key: "skeptic_converted",
    voice: "Almost did not buy it, because {care} marketing has let them down before. They open with that doubt and let their own experience settle it.",
    tone: "wry, honest",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
    minTime: "w1_4",
  },
  {
    key: "skeptic_unconvinced",
    voice: "Expected to be let down by {care} promises again, gave it an honest try anyway, and writes plainly about how that went.",
    tone: "dry, unsurprised",
    lengths: ["short", "medium"],
    ratings: LOW,
  },
  {
    key: "ingredient_reader",
    voice: "Reads ingredient lists and likes to understand why a {noun} should work. Mentions how the product says it works only as the profile states it, judging like a knowledgeable amateur, never a chemist.",
    tone: "analytical, precise",
    lengths: ["short", "medium", "long"],
    ratings: ALL_RATINGS,
    requiresAny: ["how"],
  },
  {
    key: "gift_giver",
    voice: "Bought it as a gift for someone close (a mother, a sister, a friend) and reports how it went for them second-hand, plus their own first impression.",
    tone: "warm, slightly detached",
    lengths: ["short", "medium"],
    ratings: NOT_LOW,
    history: "first",
  },
  {
    key: "minimalist",
    voice: "Says only what matters in as few words as possible, then whether they would buy it again. No fluff.",
    tone: "clipped, decisive",
    lengths: ["one_liner", "short"],
    ratings: ALL_RATINGS,
  },
  {
    key: "routine_storyteller",
    voice: "Explains where the {noun} sits in their routine, what comes before and after it, and how it fits in. The routine details make them credible.",
    tone: "chatty, methodical",
    lengths: ["medium", "long"],
    ratings: NOT_LOW,
    minTime: "w1_4",
  },
  {
    key: "loyal_repurchaser",
    voice: "A returning customer who keeps reordering it. Compares their {area} now with how it was before they started.",
    tone: "settled, loyal",
    lengths: ["short", "medium"],
    ratings: POSITIVE,
    history: "repeat",
  },
  {
    key: "price_weigher",
    voice: "Hesitated over the price and weighs what they paid against what they got. Honest about whether it was worth it.",
    tone: "practical, budget-aware",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "cautious_sensitive",
    voice: "Has a sensitive, easily irritated {area} and introduces anything new carefully, so they mention along the way how their {area} tolerated it.",
    tone: "careful",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "comparison_shopper",
    voice: "Has tried many {care} products for the same goal and measures this one against them, never naming real brands (they say things like 'my old one' or 'a department-store version').",
    tone: "evaluative",
    lengths: ["medium", "long"],
    ratings: ALL_RATINGS,
  },
  {
    key: "even_handed",
    voice: "Tries hard to be fair: weighs what worked against what did not and lands on a genuinely in-between verdict.",
    tone: "even-handed",
    lengths: ["short", "medium", "long"],
    ratings: [3],
  },
  {
    key: "polite_disappointed",
    voice: "Wanted to love it and stays courteous about not doing so: acknowledges what was fine and explains specifically why it fell short for them. No anger.",
    tone: "gentle, deflated",
    lengths: ["short", "medium"],
    ratings: LOW,
  },
  {
    key: "sensory_noticer",
    voice: "Notices how a product feels and smells while using it and describes that vividly, right next to what it did for them.",
    tone: "sensory, vivid",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    notices: ["texture", "scent"],
    requiresAny: ["texture", "scent"],
  },
  {
    key: "results_diarist",
    voice: "Writes like a diary: first impressions, then small dated observations over the weeks rather than grand claims.",
    tone: "documentary",
    lengths: ["medium", "long"],
    ratings: NOT_LOW,
    minTime: "m1_3",
    needs: "duration",
  },
  {
    key: "busy_parent",
    voice: "Has about ninety seconds a day for {care} and judges everything on whether it fits a rushed life and still works.",
    tone: "hurried, no-nonsense",
    lengths: ["one_liner", "short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "first_splurge",
    voice: "This is the most they have ever spent on {care}. Nervous and excited, they really wanted it to be worth it.",
    tone: "excited, a little anxious",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    history: "first",
  },
  {
    key: "practical_detail",
    voice: "Notices practical things such as how the {noun} is packaged and how easy it is to use, and mentions them briefly next to the results.",
    tone: "particular, opinionated",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    notices: ["packaging", "application"],
    requiresAny: ["packaging", "application"],
  },
  {
    key: "humid_climate",
    voice: "Lives somewhere hot and humid and judges every {care} product through that lens.",
    tone: "practical, regional",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "midlife_changes",
    voice: "Their {area} changed a lot in their 50s and their old products stopped working, so they are frank about whether this one keeps up.",
    tone: "frank, experienced",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "partner_bought_it",
    voice: "Their partner bought it, or bought it for themselves and it got borrowed. Lighthearted framing, genuine verdict.",
    tone: "amused, casual",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
  },
  {
    key: "frequent_traveler",
    voice: "Travels a lot for work and keeps the {noun} with them, so they judge how it fits life on the go.",
    tone: "affectionate, practical",
    lengths: ["short", "medium"],
    ratings: POSITIVE,
  },
  {
    key: "esl_writer",
    // v1.37.2: "writes in a language that is not their first" read as an
    // invitation to pick ANOTHER language (Polish specs came back in English).
    voice: "Not a native speaker of the language this review is written in, and it shows: grammar slightly off in natural ways (article slips, unusual word order), simple vocabulary, high sincerity. The review is still written entirely in the spec's language. Never mocking; it reads earnest.",
    tone: "earnest, simple",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    quirks: "light grammatical imperfections throughout, no typos-for-comedy",
  },
  {
    key: "exclaimer",
    voice: "Upbeat and enthusiastic, writes in short bursts with one concrete detail.",
    tone: "bubbly",
    lengths: ["one_liner", "short"],
    ratings: POSITIVE,
    quirks: "one or two exclamation marks, never emoji",
  },
  {
    key: "caps_then_calm",
    voice: "Opens with a short all-caps exclamation of two to four words, then settles into calm, informative sentences.",
    tone: "explosive then composed",
    lengths: ["short"],
    ratings: [1, 4, 5],
    quirks: "first 2 to 4 words uppercase",
  },
  {
    key: "repeat_buyer",
    voice: "Reorders it before running out and values that it does the same thing every time.",
    tone: "matter-of-fact, loyal",
    lengths: ["one_liner", "short"],
    ratings: POSITIVE,
    history: "repeat",
  },
  {
    key: "came_back",
    voice: "Tried other products in between and came back to this one, so they compare it with what they used meanwhile (never naming real brands).",
    tone: "reflective, decided",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
    history: "repeat",
  },
  {
    key: "routine_simplifier",
    voice: "Replaced a couple of other products with this one and appreciates the simpler routine as much as the result.",
    tone: "satisfied, streamlined",
    lengths: ["short", "medium"],
    ratings: POSITIVE,
    minTime: "w1_4",
  },
  {
    key: "scent_sensitive",
    voice: "Gets headaches from strong smells, so they always say how a product smells to them before getting to what it did.",
    tone: "particular",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    notices: ["scent"],
    requiresAny: ["scent"],
  },
  {
    key: "before_after",
    voice: "Describes their {area} before in unflattering specifics and after in careful, believable terms. No miracle language.",
    tone: "candid",
    lengths: ["medium", "long"],
    ratings: MIXED_UP,
    minTime: "w1_4",
  },
  {
    key: "ritual_enjoyer",
    voice: "Treats using it as a small ritual they look forward to; the experience matters to them as much as the outcome.",
    tone: "indulgent, relaxed",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
  },
  {
    key: "drugstore_upgrader",
    voice: "Normally buys drugstore products and says whether the difference here is big enough to justify staying.",
    tone: "cost-benefit, sincere",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "hype_realist",
    voice: "Saw it all over social media and went in expecting to be unimpressed. Level-headed about what the hype gets right.",
    tone: "deadpan, fair",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
  },
  {
    key: "professional_advice",
    voice: "Their {pro} suggested this kind of product, and they report following that advice in plain language.",
    tone: "dutiful, trusting",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "application_precise",
    voice: "Describes exactly how and when they use it, following the directions, and what they notice afterwards.",
    tone: "observational",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    notices: ["application"],
    requiresAny: ["application"],
  },
  {
    key: "seasoned_60plus",
    voice: "In their 60s or 70s with decades of {care} behind them. Unimpressed by trends, precise about what realistic improvement looks like at their age.",
    tone: "dry, seasoned",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "heavy_product_wary",
    voice: "Most rich products do not suit their {area}, so they are wary of anything heavy and say whether this one was.",
    tone: "wary, specific",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "methodical_tester",
    voice: "Methodical to a fault: tried it on a small area first before using it properly, and writes the verdict like a lab note.",
    tone: "meticulous",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
    minTime: "w1_4",
  },
  {
    key: "seasonal_struggler",
    voice: "Their {area} struggles every winter or in dry office air, and they judge products on whether they carry them through the bad season.",
    tone: "grateful or resigned",
    lengths: ["short", "medium"],
    ratings: ALL_RATINGS,
  },
  {
    key: "formal_reviewer",
    voice: "Reviews everything they buy online: oddly formal, numbered observations, signs off with a clear recommendation verdict.",
    tone: "formal, systematic",
    lengths: ["medium", "long"],
    ratings: ALL_RATINGS,
    quirks: "may use a short numbered list",
  },
  {
    key: "terse_emphatic",
    voice: "Lets a one-to-five-word title do the heavy lifting, then a single plain sentence.",
    tone: "terse, emphatic",
    lengths: ["one_liner"],
    ratings: [1, 2, 4, 5],
  },
  {
    key: "phone_typer",
    voice: "Types quickly on a phone: a lowercase start or a small typo, comma splices, genuine feeling shining through.",
    tone: "casual, unpolished",
    lengths: ["one_liner", "short"],
    ratings: ALL_RATINGS,
    quirks: "exactly one small typo and relaxed punctuation",
  },
  {
    key: "science_curious",
    voice: "Curious about how the product claims to work and honest about what they can and cannot verify on their own {area}. Distinguishes feeling from proof.",
    tone: "thoughtful, epistemic",
    lengths: ["medium", "long"],
    ratings: NOT_LOW,
  },
  {
    key: "fair_chance",
    voice: "Gave it a fair chance and used it as directed before judging, so their verdict comes with how long and how often they used it.",
    tone: "measured, factual",
    lengths: ["short", "medium", "long"],
    ratings: [1, 2, 3],
    minTime: "w1_4",
    needs: "duration",
  },
  {
    key: "first_impressions",
    voice: "Writing after the first stretch of use and upfront that it is still early, describing what they have noticed so far.",
    tone: "fresh, candid",
    lengths: ["short", "medium"],
    ratings: MIXED_UP,
    maxTime: "w1_4",
    history: "first",
    needs: "duration",
  },
] as const;

/* ------------------------------------------------------------------------- *
 * v1.37: NARRATIVES — how each review is built
 *
 * Voices decide who writes. Until 1.37 nothing decided HOW a review is
 * built, and every spec handed the writer every fact (usage time, results,
 * concerns, age, variant), so every review covered the same ground in the
 * same order: "X months in, my fine lines…, would buy again". The planner
 * now gives each review an opening move, a body shape (medium/long) and a
 * closing move, rotated across the batch (never the same opening twice in
 * one chunk), and a small set of BEATS: the only facts that review talks
 * about. A move that needs a beat (an "over time" shape needs the usage
 * time) gets it planned. Instructions are abstract on purpose: a quotable
 * example phrase in a prompt turns into the phrase every review uses.
 * Written without em/en dashes, like every string handed to the model.
 * ------------------------------------------------------------------------- */

/** What a review may talk about besides its focus and verdict. */
export type NarrativeBeat =
  | "result"
  | "duration"
  | "purchase"
  | "backstory"
  | "sensory"
  | "age"
  | "variant";

export interface NarrativeMove {
  key: string;
  /** Instruction to the writer. Templated: {area} {noun} {care}. */
  text: string;
  ratings: readonly number[];
  lengths: readonly LengthBand[];
  /** A beat this move cannot work without (it is then planned). */
  needs?: NarrativeBeat;
}

const ANY_LENGTH: readonly LengthBand[] = ["one_liner", "short", "medium", "long"];
const NOT_ONE_LINER: readonly LengthBand[] = ["short", "medium", "long"];
const BODY_LENGTHS: readonly LengthBand[] = ["medium", "long"];

/** How the first sentence starts. */
export const OPENINGS: readonly NarrativeMove[] = [
  { key: "result_first", text: "Start with the change they noticed, in their own words.", ratings: [3, 4, 5], lengths: ANY_LENGTH, needs: "result" },
  { key: "problem_first", text: "Start with the problem that sent them looking for something like this.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "moment_noticed", text: "Start with one specific moment they noticed a difference.", ratings: [4, 5], lengths: NOT_ONE_LINER, needs: "result" },
  { key: "verdict_first", text: "Start with their overall verdict in a few words, then back it up.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "shopper_question", text: "Start with a question another shopper might have, then answer it from experience.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
  { key: "expectations", text: "Start with what they expected before trying it.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "who_they_are", text: "Start with who they are and what their {area} is like.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "previous_product", text: "Start with what they used before and why they changed.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "how_found", text: "Start with how they came across it.", ratings: [2, 3, 4, 5], lengths: NOT_ONE_LINER },
  { key: "using_it", text: "Start with what using it is actually like.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER, needs: "sensory" },
  { key: "recommend_to", text: "Start by naming the kind of person who should get it.", ratings: [4, 5], lengths: ANY_LENGTH },
  { key: "worry", text: "Start with something they were worried about before buying.", ratings: [3, 4, 5], lengths: ANY_LENGTH },
  { key: "exclamation", text: "Start with a short, genuine exclamation in their own style.", ratings: [1, 2, 4, 5], lengths: ANY_LENGTH },
  { key: "value", text: "Start with the price and whether it felt justified.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "admission", text: "Start with a small admission about themselves.", ratings: ALL_RATINGS, lengths: ANY_LENGTH },
  { key: "duration_first", text: "Start with how long they have been using it.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER, needs: "duration" },
  { key: "letdown_first", text: "Start with what let them down.", ratings: [1, 2, 3], lengths: ANY_LENGTH },
  { key: "mid_thought", text: "Start mid-thought, as if continuing a conversation.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
];

/** How the body unfolds (medium and long reviews only). */
export const SHAPES: readonly NarrativeMove[] = [
  { key: "one_point", text: "Build it around one main point, made concrete with a lived example.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "small_story", text: "Tell it as a small story: how things were, what changed, where they are now.", ratings: [3, 4, 5], lengths: BODY_LENGTHS },
  { key: "loose_notes", text: "A few loosely connected observations, the way people actually type.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "pros_then_con", text: "What works for them first, then the one thing that does not.", ratings: [3, 4], lengths: BODY_LENGTHS },
  { key: "shopper_answers", text: "Answer, in passing, the questions a shopper would have before buying.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "one_moment", text: "Build it around one specific day or moment.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "running_comparison", text: "Keep measuring it against what they used before.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "daily_life", text: "Show where it fits in their day and what that is like.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
  { key: "over_time", text: "Follow the change from their first impression to now.", ratings: [2, 3, 4, 5], lengths: BODY_LENGTHS, needs: "duration" },
  { key: "what_went_wrong", text: "Explain calmly and specifically what went wrong for them.", ratings: [1, 2], lengths: BODY_LENGTHS },
  { key: "mixed_feelings", text: "Go back and forth honestly between what they like and what bugs them.", ratings: [3], lengths: BODY_LENGTHS },
  { key: "telling_a_friend", text: "Write it the way they would tell a friend about it.", ratings: ALL_RATINGS, lengths: BODY_LENGTHS },
];

/** How it ends (medium and long reviews, and some short ones). */
export const CLOSINGS: readonly NarrativeMove[] = [
  { key: "recommend", text: "End by saying who they would recommend it to.", ratings: [4, 5], lengths: NOT_ONE_LINER },
  { key: "keep_using", text: "End with whether it stays in their routine.", ratings: [3, 4, 5], lengths: NOT_ONE_LINER },
  { key: "tip", text: "End with one practical tip for other buyers.", ratings: [3, 4, 5], lengths: NOT_ONE_LINER },
  { key: "no_wrap", text: "No wrap-up line: end on their last observation.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
  { key: "no_wrap_2", text: "No conclusion at all: simply stop when they have said their piece.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
  { key: "verdict_line", text: "End with a short one-line verdict.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
  { key: "hope", text: "End with what they hope to see next.", ratings: [3, 4], lengths: NOT_ONE_LINER },
  { key: "value_close", text: "End with whether it is worth the money to them.", ratings: ALL_RATINGS, lengths: NOT_ONE_LINER },
  { key: "instead", text: "End with what they will try instead.", ratings: [1, 2], lengths: NOT_ONE_LINER },
  { key: "might_suit", text: "End by saying who it might still suit.", ratings: [1, 2, 3], lengths: NOT_ONE_LINER },
  { key: "question_back", text: "End by asking other users about their experience.", ratings: [2, 3, 4], lengths: NOT_ONE_LINER },
];

export function renderMove(move: NarrativeMove, ctx: VoiceContext): string {
  return move.text
    .replace(/\{area\}/g, ctx.area)
    .replace(/\{noun\}/g, ctx.noun)
    .replace(/\{care\}/g, ctx.care);
}

/** Values substituted into a voice's {area} {noun} {care} {pro} placeholders. */
export interface VoiceContext {
  area: string;
  noun: string;
  care: string;
  pro: string;
}

export function renderVoice(voice: PersonaVoice, ctx: VoiceContext): string {
  return voice.voice
    .replace(/\{area\}/g, ctx.area)
    .replace(/\{noun\}/g, ctx.noun)
    .replace(/\{care\}/g, ctx.care)
    .replace(/\{pro\}/g, ctx.pro);
}

/* ------------------------------------------------------------------------- *
 * Em/en-dash hygiene (SPEC-1.10 §4)
 * ------------------------------------------------------------------------- */

/**
 * Style rule appended to every chunk generation prompt (SPEC-1.10 §4).
 * Deliberately written WITHOUT em/en dashes: the rule must not itself
 * exemplify the character it bans. scrubDashes below is the deterministic
 * backstop for model output that disobeys anyway.
 */
export const STYLE_RULES =
  "Never use em dashes or en dashes anywhere in titles, bodies, or replies. Use commas, periods, or parentheses instead. Real shoppers rarely type dashes. " +
  "Never use emojis, emoticons, kaomoji or other pictographs anywhere. " +
  "Never claim the product is perfume-free, fragrance-free, unscented or scent-free, in any language. Scent may be mentioned only as an experience (how it smells), never as an absence claim.";

const EM_EN_DASH = /[–—]/;

/**
 * v1.23: emoji scrub, the dash scrub's sibling — a disobedient model output
 * still ships clean. Covers pictographs, transport/symbols, dingbats, flags,
 * skin-tone modifiers, ZWJ sequences and the variation selector.
 */
const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{FE0F}\u{200D}\u{20E3}\u{203C}\u{2049}\u{2934}\u{2935}\u{3030}\u{3297}\u{3299}\u{24C2}]/gu;

export function scrubEmojis(text: string): string {
  if (!text) return text;
  return text.replace(EMOJI_RE, "").replace(/[ \t]{2,}/g, " ").replace(/ +([.,!?;:])/g, "$1").trim();
}

/**
 * v1.23: absence-of-scent claims are factual statements about the product the
 * merchant never made — a generated review must not invent them. Multi-locale
 * detection; the caller DROPS the review (a semantic claim cannot be safely
 * text-edited out).
 */
/**
 * Substring match, deliberately no word boundaries: inflections extend to the
 * RIGHT in most of these languages, and a Polish/Greek stem catches every
 * gender/case. Verified per-language by a native-quality sweep; the cost of a
 * false positive is one dropped GENERATED review, never merchant data.
 */
const FRAGRANCE_CLAIM_RE = new RegExp(
  [
    // en
    "fragrance[ -]?free", "perfume[ -]?free", "unscented", "scent[ -]?free",
    "non[ -]?scented", "scentless", "no fragrance", "no scent", "odorless", "odourless",
    // fr
    "sans parfum", "non parfum\u00e9", "pas de parfum", "aucun parfum",
    // de
    "parf\u00fcmfrei", "parfumfrei", "ohne parfum", "ohne parf\u00fcm",
    "ohne duftstoffe", "duftfrei", "unparf\u00fcmiert", "ohne duft",
    // es
    "sin perfume", "sin fragancia", "sin olor", "sin aroma", "no tiene perfume",
    // it
    "senza profumo", "senza fragranza", "non profumat", "inodore", "privo di profumo",
    // pt-PT
    "sem perfume", "sem fragr\u00e2ncia", "sem cheiro", "n\u00e3o tem cheiro", "inodoro",
    // nl
    "zonder parfum", "parfumvrij", "geurvrij", "ongeparfumeerd", "geurloos", "zonder geur",
    // da
    "uden parfume", "parfumefri", "uparfumeret", "duftfri", "uden duft",
    // sv
    "utan parfym", "parfymfri", "oparfymerad", "oparfymerat", "doftfri",
    // nb
    "parfymefri", "uten parfyme", "uparfymert",
    // fi
    "hajusteeton", "tuoksuton", "hajuton", "ilman hajusteita",
    // pl (stems: cover every gender/case)
    "bez zapachu", "bezzapachow", "bezwonn", "nie ma zapachu",
    // ro (with and without diacritics)
    "f\u0103r\u0103 parfum", "fara parfum", "neparfumat", "f\u0103r\u0103 miros",
    // hu
    "illatmentes", "parf\u00fcmmentes", "illatanyagmentes", "illatanyag-mentes", "szagtalan",
    // el (lowercase, plural-accent shift, and tonos-less uppercase)
    "\u03c7\u03c9\u03c1\u03af\u03c2 \u03ac\u03c1\u03c9\u03bc\u03b1",
    "\u03c7\u03c9\u03c1\u03af\u03c2 \u03b1\u03c1\u03ce\u03bc\u03b1\u03c4\u03b1",
    "\u03ac\u03bf\u03c3\u03bc", "\u03a7\u03a9\u03a1\u0399\u03a3 \u0391\u03a1\u03a9\u039c\u0391",
    // ar (diacritized and plain, plus "does not contain perfume")
    "\u0628\u062f\u0648\u0646 \u0639\u0637\u0631",
    "\u062e\u0627\u0644\u064d \u0645\u0646 \u0627\u0644\u0639\u0637\u0631",
    "\u062e\u0627\u0644\u064a \u0645\u0646 \u0627\u0644\u0639\u0637\u0631",
    "\u062e\u0627\u0644 \u0645\u0646 \u0627\u0644\u0639\u0637\u0631",
    "\u0644\u0627 \u064a\u062d\u062a\u0648\u064a \u0639\u0644\u0649 \u0639\u0637\u0631",
    // ja
    "\u7121\u9999\u6599", "\u9999\u6599\u4e0d\u4f7f\u7528", "\u7121\u9999\u6027",
    "\u7121\u81ed", "\u30ce\u30f3\u30d5\u30ec\u30b0\u30e9\u30f3\u30b9",
  ].join("|"),
  "iu",
);

export function hasFragranceFreeClaim(text: string): boolean {
  return !!text && FRAGRANCE_CLAIM_RE.test(text);
}

/**
 * Locale-appropriate pause mark the dash is replaced with. Japanese uses the
 * ideographic comma with no following space; Arabic uses the Arabic comma.
 * Every other SHOP_LOCALES language pauses with the ASCII comma.
 */
const DASH_REPLACEMENTS: Record<string, string> = {
  ja: "、",
  ar: "، ",
};

/**
 * Deterministic em/en-dash sanitizer (SPEC-1.10 §4), applied to every parsed
 * title/body/reply in the chunk parsing path (synthetic.server.ts) and to
 * every served review translation (translate.server.ts):
 *   - a dash run BETWEEN DIGITS is a range ("2–3 weeks") and becomes a plain
 *     hyphen ("2-3 weeks") — a comma there would corrupt the meaning;
 *   - every other run of em (—, U+2014) or en (–, U+2013) dashes, with any
 *     surrounding spaces, becomes the locale's pause mark (", " by default,
 *     "、" for ja, "، " for ar — pass the text's language as `locale`),
 *     absorbing adjacent commas of any script so nothing doubles up;
 *   - a dash that opened or closed a line is dropped together with the commas
 *     it would strand there (newlines are kept);
 *   - ONLY replacement sites are touched: commas, spacing and line edges the
 *     dash never interacted with are preserved exactly (dash runs are first
 *     swapped for a \u0000 sentinel and cleanup targets the sentinel);
 *   - regular hyphens (-) are never touched, and neither is the katakana
 *     prolonged sound mark ー (U+30FC), which only looks like a dash.
 * Pure and idempotent — safe to run on already-clean text.
 */
export function scrubDashes(text: string, locale?: string): string {
  if (!EM_EN_DASH.test(text)) return text;
  const sep = (locale && DASH_REPLACEMENTS[locale]) || ", ";
  // The sentinel cannot occur in real review text; strip any stray one so
  // cleanup only ever sees sentinels this function planted.
  let out = text.replace(/\u0000/g, "");
  // Digit–digit dash runs are ranges — keep them as hyphens.
  out = out.replace(/(\d)[ \t]*[–—]+[ \t]*(?=\d)/g, "$1-");
  out = out.replace(/[ \t]*[–—]+[ \t]*/g, "\u0000");
  // A dash at a line edge is dropped with the commas/spaces it strands there.
  out = out.replace(/^(?:[ \t]*[,、،]*[ \t]*\u0000)+[ \t]*[,、،]*[ \t]*/gm, "");
  out = out.replace(/[ \t]*[,、،]*[ \t]*(?:\u0000[ \t]*[,、،]*[ \t]*)+$/gm, "");
  // Interior dashes become the pause mark, absorbing adjacent commas (ASCII
  // or locale, mixed scripts included) so the result never doubles up.
  out = out.replace(/[ \t]*[,、،]*[ \t]*(?:\u0000[ \t]*[,、،]*[ \t]*)+/g, sep);
  return out.trim();
}
