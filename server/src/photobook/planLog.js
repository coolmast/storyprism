// What the logs say about a planned book: a summary line, plus one warning
// for everything the user asked for that the plan could not do as asked
// (a pinned photo count that was clamped, a layout choice that no longer
// applies, a tall opener or right-page start that fell back). Ids and counts
// only - no story text. See log.js.
import { log, shortId } from "../log.js";

export function logPlan(plan, story, where) {
  const sid = shortId(story.id);
  const stops = story.stops || [];
  const short = (id) => shortId(id);
  const pinned = stops.filter((s) => (s.bookSpreadCounts || []).some(Boolean));
  log.info("book-plan", {
    where,
    story: sid,
    pack: story.bookLayoutPack || "default",
    product: plan.product?.id || story.bookProduct || "default",
    stops: stops.length,
    spreads: plan.spreads.length,
    pages: plan.contentPages,
    pinnedStops: pinned.length,
    overflow: plan.overflow ? "yes" : undefined,
  });
  for (const s of pinned) log.debug("book-pins", { story: sid, stop: short(s.id), pins: (s.bookSpreadCounts || []).map((p) => p || "-") });
  for (const n of plan.notes || []) {
    log.warn("book-pin-not-applied", { story: sid, stop: short(n.stop), spread: n.spread, asked: n.asked, got: n.got, why: n.why });
  }
  if (plan.firstPageTall === false) log.warn("book-first-page-tall-fallback", { story: sid });
  for (const s of stops) {
    if (s.bookHidden) continue;
    if (s.bookChapterStyle === "tall" && !plan.tallChapters?.has(s.id)) log.warn("book-tall-opener-fallback", { story: sid, stop: short(s.id) });
    if (s.bookStartRight && !plan.startedRight?.has(s.id) && s.id !== stops[0]?.id) log.debug("book-start-right-fallback", { story: sid, stop: short(s.id) });
  }
}
