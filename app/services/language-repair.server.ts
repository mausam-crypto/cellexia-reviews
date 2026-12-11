/**
 * Cellexia Reviews — repair of wrong `language` tags (v1.37.2).
 *
 * Before 1.37.2 two writers stored a language without looking at the text:
 * the QA generator (the PLANNED language, whatever the model wrote) and the
 * storefront form (the PAGE language, whatever the shopper typed). A review
 * tagged "en" over Portuguese text is never offered for translation on the
 * English storefront and is "translated" from English everywhere else, so
 * the rows already stored have to be corrected, not just future ones.
 *
 * The sweep retags a review ONLY when language-check.server.ts is sure the
 * text is in another supported language (it stays silent on short or mixed
 * text), and never touches the text itself. Cached translations stay: they
 * were produced from the same text, so they are still correct.
 *
 * It runs once per process, a little after the first storefront or admin
 * request (the scheduler pattern: globalThis singleton, unref'd timer), and
 * is idempotent — a second run finds nothing left to change. Imports and
 * bulk-adds made later are picked up by the next restart.
 */
import prisma from "~/db.server";
import { languageMismatch, reviewSample } from "./language-check.server";

/** Let boot traffic settle first; the sweep is cheap but not urgent. */
const BOOT_DELAY_MS = 20 * 1000;
const PAGE_SIZE = 500;

const globalStore = globalThis as typeof globalThis & {
  __cellexiaLanguageRepair?: { armed: boolean };
};
const state = globalStore.__cellexiaLanguageRepair ?? { armed: false };
globalStore.__cellexiaLanguageRepair = state;

/** Idempotent, cheap arming — called from listReviews. */
export function ensureLanguageRepair(): void {
  if (state.armed) return;
  state.armed = true;
  const timer = setTimeout(() => {
    repairLanguageTags().catch((error) => {
      console.error("[cellexia] language-tag repair failed", error);
    });
  }, BOOT_DELAY_MS);
  const t = timer as unknown as { unref?: () => void };
  if (typeof t.unref === "function") t.unref();
}

export interface LanguageRepairResult {
  scanned: number;
  retagged: number;
}

export async function repairLanguageTags(): Promise<LanguageRepairResult> {
  let scanned = 0;
  let retagged = 0;
  const shops = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const rows: Array<{
      id: string;
      shop: string;
      language: string;
      title: string | null;
      body: string;
    }> = await prisma.review.findMany({
      orderBy: { id: "asc" },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, shop: true, language: true, title: true, body: true },
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;
    scanned += rows.length;
    for (const row of rows) {
      const actual = languageMismatch(reviewSample(row.title, row.body), row.language);
      if (!actual) continue;
      // Compare-and-set on the old tag: an admin edit that landed while the
      // sweep was running wins.
      const updated = await prisma.review.updateMany({
        where: { id: row.id, language: row.language },
        data: { language: actual },
      });
      if (updated.count === 0) continue;
      retagged += 1;
      shops.add(row.shop);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  if (retagged > 0) {
    console.error(
      `[cellexia] language-tag repair: ${retagged} of ${scanned} reviews were tagged with a language their text is not written in — corrected`,
    );
    // The brand page server-renders its cards (language included) from a
    // metafield; refresh it the way a moderation action would.
    for (const shop of shops) {
      try {
        const { unauthenticated } = await import("~/shopify.server");
        const { admin } = await unauthenticated.admin(shop);
        const { scheduleBrandPagePublish } = await import("./brand-page.server");
        scheduleBrandPagePublish(shop, admin);
      } catch (error) {
        console.error("[cellexia] brand-page refresh after language repair failed", error);
      }
    }
  }
  return { scanned, retagged };
}
