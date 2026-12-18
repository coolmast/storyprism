// Photo-count invariants for the photobook planner and its preview.
//
// The photo counts shown next to a spread, the number a -/+ click works on,
// and what the planner really draws must always agree (see
// docs/photo-counts.md). This test plans many random books in every layout
// style and checks that, so a count bug shows up here, not in a user's book.
//
//   npm run count-test --workspace server
//   COUNT_TEST_BOOKS=2000 npm run count-test --workspace server   (more books)
process.env.LOG_LEVEL ??= "error"; // keep the planner's log lines out of the output
const { planBook } = await import("../src/photobook/bookPlanner.js");
const { buildBookPreviewHtml } = await import("../src/photobook/bookPreview.js");
const { BOOK_LAYOUT_PACKS, packFamilyOf } = await import("../src/photobook/bookLayoutPacks.js");
const { serializeSpreadCounts, parseSpreadCounts } = await import("../src/photobook/spreadCounts.js");
const { maxPhotosPerSpread, SPREAD_LAYOUTS } = await import("../src/photobook/spreadLayouts.js");

const BOOKS = Number(process.env.COUNT_TEST_BOOKS) || 60;
let seed = 12345;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[int(0, arr.length - 1)];

function randomBook(pack) {
  const nStops = int(2, 5);
  const text = "Ein schöner Tag am See, an dem wir lange draußen waren. ".repeat(3);
  const stops = Array.from({ length: nStops }, (_, s) => {
    const n = int(1, 30);
    const photos = Array.from({ length: n }, (_, k) => {
      const portrait = rnd() < 0.35;
      return { id: `p${s}-${k}`, hash: `h${s}-${k}`, included: true, featured: rnd() < 0.05, width: portrait ? 3000 : 4000, height: portrait ? 4000 : 3000, thumbUrl: `/t/${s}-${k}` };
    });
    const stop = { id: `s${s}`, heading: `Abschnitt ${s}`, photos, infoCards: [], subheadings: [], embeds: [] };
    if (rnd() < 0.4) stop.narrative = text;
    if (s > 0 && rnd() < 0.4) stop.bookStartRight = true;
    if (stop.narrative && rnd() < 0.5) stop.bookChapterStyle = "tall";
    if (n > 8 && rnd() < 0.5) stop.subheadings.push({ id: `h${s}`, title: `UNIQ-${s}`, subtitle: "x", style: pick(["line", "tile", "rect", "side"]), afterPhotoId: `p${s}-${int(1, n - 2)}` });
    if (n > 8 && rnd() < 0.4) stop.infoCards.push({ id: `c${s}`, placeName: "Schloss", summary: "Eine Burg. Sehr alt.", facts: [], afterPhotoId: `p${s}-${int(1, n - 2)}`, bookSize: "compact", ...(rnd() < 0.5 ? { bookHostCount: int(2, 6) } : {}), ...(rnd() < 0.4 ? { bookCardStyle: pick(["tall-left", "tall-right"]) } : {}) });
    if (rnd() < 0.35) stop.bookSpreadCounts = Array.from({ length: int(1, 4) }, () => (rnd() < 0.6 ? { count: int(2, 8) } : null));
    return stop;
  });
  return { title: "T", intro: "Hi", outro: "Bye", bookKeepBursts: true, bookLayoutPack: pack, stops };
}

const failures = [];
const fail = (ctx, msg) => failures.length < 25 && failures.push(`${ctx}: ${msg}`);
const realImages = (s) => new Set(s.elements.filter((e) => e.kind === "image" && e.photo && !e.photo.__tile).map((e) => e.photo.id));

// 0. Every pin the preview can offer survives saving and loading (a cap that is
//    too low silently drops pins on save; Anne spreads hold up to 22 cells).
for (const family of ["default", "anne"])
  for (let n = 1; n <= maxPhotosPerSpread(family); n++) {
    const back = parseSpreadCounts(serializeSpreadCounts([null, { count: n }]));
    if (back[1]?.count !== n) fail(`save/load (${family})`, `a pin of ${n} photos comes back as ${JSON.stringify(back[1])}`);
  }

let checked = 0;
let tallFirstPages = 0;
for (let b = 0; b < BOOKS; b++) {
  const pack = Object.keys(BOOK_LAYOUT_PACKS)[b % Object.keys(BOOK_LAYOUT_PACKS).length];
  const story = randomBook(pack);
  // Every third book is a CEWE book that uses page 1 (the intro, or the
  // first section when it starts on the right page).
  if (b % 3 === 1) {
    story.bookProduct = "cewe-a4-portrait";
    story.bookFirstPage = true;
    if (b % 2 === 0) story.intro = "";
    story.stops[0].bookStartRight = b % 4 !== 0;
  }
  const ctx = `book ${b} (${pack})`;
  // Every fourth book has sections hidden; the same book planned without
  // hiding is the reference for "nothing else changes".
  let fullPlan = null;
  if (b % 4 === 2 && story.stops.length > 1) {
    fullPlan = planBook(story, {});
    story.stops.forEach((st, k) => {
      if (k % 3 === b % 3 || (k === 0 && b % 8 === 2)) st.bookHidden = true;
    });
  }
  const plan = planBook(story, {});
  const pageOne = plan.firstPage ? [plan.firstPage] : [];
  if (story.bookFirstPage && !pageOne.length && (story.intro || (story.stops[0].bookStartRight && !story.stops[0].bookHidden))) fail(ctx, "page 1 is not used although it is free");
  if (!story.bookFirstPage && plan.firstPage) fail(ctx, "page 1 used without bookFirstPage");
  // 0a. The tall page 1 only changes page 1: same pages, same photos on them. When
  //     it was applied, the page is one portrait photo with text beside it.
  if (story.bookFirstPage && plan.firstPage) {
    const tallPlan = planBook({ ...story, bookFirstPageStyle: "tall" }, {});
    if (JSON.stringify(tallPlan.spreads.map((x) => x.elements)) !== JSON.stringify(plan.spreads.map((x) => x.elements)) && story.stops.every((st) => !st.bookHidden))
      fail(ctx, "tall page 1 changed other spreads");
    if (tallPlan.firstPageTall) {
      tallFirstPages++;
      const els = tallPlan.firstPage.elements;
      const imgs = els.filter((e) => e.kind === "image" && !e.background);
      const texts = els.filter((e) => e.kind === "text");
      if (imgs.length !== 1 || !texts.length) fail(ctx, "tall page 1 is not one photo with text");
      else if (imgs[0].frame.h <= imgs[0].frame.w) fail(ctx, "tall page 1 photo is not upright");
    } else if (tallPlan.firstPageTall === false && JSON.stringify(tallPlan.firstPage.elements) !== JSON.stringify(plan.firstPage.elements))
      fail(ctx, "tall page 1 fell back but looks different");
    const spreadsAlone = [tallPlan.firstPage, ...tallPlan.spreads];
    const ids = new Set(spreadsAlone.flatMap((x) => [...realImages(x)]));
    for (const stop of story.stops) for (const p of stop.photos) if (!stop.bookHidden && !ids.has(p.id)) fail(ctx, `tall page 1 lost photo ${p.id}`);
  }

  // 1. No photo is lost, and no photo stands on two photo spreads.
  const seen = new Map();
  for (const s of [...pageOne, ...plan.spreads]) for (const id of realImages(s)) seen.set(id, (seen.get(id) || 0) + (s.kind === "photos" ? 1 : 0));
  for (const stop of story.stops)
    for (const p of stop.photos) {
      if (stop.bookHidden && seen.has(p.id)) fail(ctx, `photo ${p.id} of a hidden section is still in the book`);
      if (!stop.bookHidden && !seen.has(p.id)) fail(ctx, `photo ${p.id} is in no spread`);
    }
  for (const [id, n] of seen) if (n > 1) fail(ctx, `photo ${id} is on ${n} photo spreads`);

  // 1a. Hiding sections changes nothing else: every other section's own spreads are
  //     exactly those of the book without hiding, and a shared spread keeps the
  //     visible neighbour's page and leaves the hidden one's page empty.
  if (fullPlan) {
    const hidden = new Set(story.stops.filter((x) => x.bookHidden).map((x) => x.id));
    const own = (pl) => pl.spreads.filter((x) => x.stopId && !hidden.has(x.stopId) && x.kind !== "shared").map((x) => JSON.stringify([x.kind, x.layoutId, x.elements]));
    const a = own(fullPlan);
    const c = own(plan);
    if (a.length !== c.length || a.some((x, k) => x !== c[k])) fail(ctx, "hiding sections changed the layout of another section");
    const sharedFull = fullPlan.spreads.filter((x) => x.kind === "shared");
    const sharedNow = plan.spreads.filter((x) => x.kind === "shared" || x.leftStopId);
    const expectShared = sharedFull.filter((x) => !(hidden.has(x.leftStopId) && hidden.has(x.stopId))).length;
    if (sharedNow.length !== expectShared) fail(ctx, `shared spreads: ${sharedNow.length}, expected ${expectShared}`);
    for (const x of sharedNow) {
      const half = plan.spreadSize.w / 2;
      const leftHidden = hidden.has(x.leftStopId);
      const rightHidden = hidden.has(x.stopId) || (x.stopId === x.leftStopId && hidden.has(x.stopId)); // retagged
      const src = sharedFull.find((y) => y.leftStopId === x.leftStopId && (y.stopId === x.stopId || hidden.has(y.stopId)));
      if (!src) { fail(ctx, "a shared spread has no counterpart in the full book"); continue; }
      const onLeft = x.elements.filter((el) => el.frame && el.frame.x + el.frame.w <= half + 1).length;
      const onRight = x.elements.filter((el) => el.frame && el.frame.x >= half - 1).length;
      if (leftHidden && onLeft) fail(ctx, "a hidden section's page is not empty (left)");
      if (!leftHidden && src.elements.some((el) => el.frame && el.frame.x + el.frame.w <= half + 1) && !onLeft) fail(ctx, "the visible neighbour lost its left page");
      if (hidden.has(src.stopId) && onRight) fail(ctx, "a hidden section's page is not empty (right)");
      if (!hidden.has(src.stopId) && src.elements.some((el) => el.frame && el.frame.x >= half - 1) && !onRight) fail(ctx, "the visible section lost its right page");
      void rightHidden;
    }
    const expectedSpreads = fullPlan.spreads.filter((x) => x.kind === "blank" ? false : x.kind === "shared" ? !(hidden.has(x.leftStopId) && hidden.has(x.stopId)) : !(x.stopId && hidden.has(x.stopId))).length;
    if (plan.spreads.filter((x) => x.kind !== "blank").length !== expectedSpreads) fail(ctx, `spread count ${plan.spreads.filter((x) => x.kind !== "blank").length}, expected ${expectedSpreads}`);
  }

  // 1b. No sub-heading is lost (each has a unique title in this test).
  const drawnText = JSON.stringify(plan.spreads.flatMap((x) => x.elements));
  for (const stop of story.stops.filter((x) => !x.bookHidden)) for (const h of stop.subheadings) if (!drawnText.includes(h.title)) fail(ctx, `sub-heading ${h.title} (${h.style}) is on no spread`);

  // 2. The shown number is what is drawn; the pin number also counts heading squares.
  const photoSpreads = plan.spreads.filter((s) => s.kind === "photos");
  for (const s of photoSpreads) {
    if (s.photoCount !== realImages(s).size) fail(ctx, `${s.stopId} spread ${s.photoIndex}: photoCount ${s.photoCount} but ${realImages(s).size} photos drawn`);
    if (!(s.cellCount >= s.photoCount)) fail(ctx, `${s.stopId} spread ${s.photoIndex}: cellCount ${s.cellCount} < photoCount ${s.photoCount}`);
  }

  // 3. The preview's -/+ buttons work on cellCount and show photoCount.
  const html = buildBookPreviewHtml(story); // plans the same default product as above
  const paces = [...html.matchAll(/class="bp-pace" data-stop-id="[^"]*" data-index="(\d+)" data-count="(\d+)"[^>]*>\s*(?:<span class="bp-tip"[^>]*>)?<button[^>]*>[^<]*<\/button>(?:<\/span>)?\s*<b>(\d+) /g)];
  if (paces.length !== photoSpreads.length) fail(ctx, `preview has ${paces.length} -/+ controls for ${photoSpreads.length} photo spreads`);
  // What -/+ sends back for a pinned spread is its cell count (data-entries), not the shown photo count.
  const entryLists = [...html.matchAll(/class="bp-pace" data-stop-id="([^"]*)" data-index="(\d+)" data-count="\d+" data-entries="([^"]*)"/g)];
  entryLists.forEach((m, i) => {
    const s = photoSpreads[i];
    if (!s || !s.pinned) return;
    const entries = JSON.parse(m[3].replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    if (entries[s.photoIndex]?.count !== s.cellCount) fail(ctx, `${s.stopId} spread ${s.photoIndex}: pinned entry is ${entries[s.photoIndex]?.count}, the spread has ${s.cellCount} cells`);
  });
  paces.forEach((m, i) => {
    const s = photoSpreads[i];
    if (!s) return;
    if (Number(m[2]) !== s.cellCount) fail(ctx, `${s.stopId} spread ${s.photoIndex}: -/+ works on ${m[2]} but the plan has ${s.cellCount} cells`);
    if (Number(m[3]) !== s.photoCount) fail(ctx, `${s.stopId} spread ${s.photoIndex}: preview shows ${m[3]} photos, plan says ${s.photoCount}`);
  });

  // 4. Click "+" / "-" like the preview does: pin one spread at cellCount +/- 1
  //    (all others unpinned). The spread must get exactly that many cells,
  //    unless the planner says why not (plan.notes).
  for (const delta of [1, -1]) {
    const s = pick(photoSpreads.filter((x) => x.cellCount + delta >= (x.cellCount > x.photoCount ? 2 : 1))); // the preview disables "-" below that
    if (!s) continue;
    const stop = story.stops.find((x) => x.id === s.stopId);
    const pins = [];
    pins[s.photoIndex] = { count: s.cellCount + delta };
    const again = planBook({ ...story, stops: story.stops.map((x) => (x === stop ? { ...x, bookSpreadCounts: Array.from(pins, (p) => p ?? null) } : x)) }, {});
    const t = again.spreads.filter((x) => x.kind === "photos" && x.stopId === s.stopId)[s.photoIndex];
    const explained = again.notes?.some((n) => n.stop === s.stopId && n.spread === s.photoIndex);
    const isLast = s.photoIndex === photoSpreads.filter((x) => x.stopId === s.stopId).length - 1;
    if (t && t.cellCount !== s.cellCount + delta && !explained && !(delta > 0 && isLast))
      fail(ctx, `${s.stopId} spread ${s.photoIndex}: ${delta > 0 ? "+" : "-"} asked ${s.cellCount + delta} cells, got ${t.cellCount}, no note`);
  }

  // 3b. Every spread shows the -/+ controls, and a button that cannot be used says why:
  //     it is disabled inside a wrapper that carries the tooltip.
  const figures = html.split('<figure class="bp-spread"').slice(1);
  if (figures.length !== plan.spreads.length + pageOne.length) fail(ctx, `preview has ${figures.length} spreads, the plan ${plan.spreads.length + pageOne.length}`);
  if (/NaN|undefined/.test(html)) fail(ctx, "preview shows NaN/undefined");
  figures.forEach((f, i) => {
    const caption = f.slice(f.indexOf("<figcaption>"), f.indexOf("</figcaption>"));
    if (!/class="bp-pace\b/.test(caption)) fail(ctx, `spread ${i} (${plan.spreads[i]?.kind}) shows no -/+ controls`);
    for (const m of caption.matchAll(/<button[^>]*\bdisabled\b[^>]*>/g)) {
      const before = caption.slice(Math.max(0, m.index - 220), m.index);
      const wrap = before.match(/<span class="bp-tip" title="([^"]*)">$/);
      if (!wrap || !wrap[1].trim()) fail(ctx, `spread ${i}: a disabled button has no tooltip explaining why`);
    }
  });

  // 3c. The tall opener's photo count: shown as the plan says, and -/+ (pinning
  //     count +/- 1) gives exactly that many unless the planner explains why not.
  for (const o of plan.spreads.filter((x) => x.openerCounts)) {
    const { stopId, count, min, max } = o.openerCounts;
    if (o.photoCount !== undefined && o.photoCount !== count) fail(ctx, `${stopId} opener: counts say ${count}`);
    const drawn = new Set(o.elements.filter((el) => el.kind === "image" && el.photo && !el.photo.__tile).map((el) => el.photo.id)).size;
    if (drawn !== count) fail(ctx, `${stopId} opener: shows ${count} photos in the controls but draws ${drawn}`);
    if (!(html.includes(`data-opener="{&quot;stopId&quot;:&quot;${stopId}&quot;,&quot;count&quot;:${count + 1}}"`))) fail(ctx, `${stopId} opener: preview has no "+" sending ${count + 1}`);
    for (const target of [count + 1, count - 1]) {
      if (target < min || target > max) continue;
      const again = planBook({ ...story, stops: story.stops.map((x) => (x.id === stopId ? { ...x, bookChapterCount: target } : x)) }, {});
      const t = again.spreads.find((x) => x.openerCounts?.stopId === stopId);
      const explained = again.notes?.some((n) => n.stop === stopId && n.spread === "opener");
      if (t && t.openerCounts.count !== target && !explained) fail(ctx, `${stopId} opener: asked ${target} photos, got ${t.openerCounts.count}, no note`);
      if (t && !t.openerCounts.pinned) fail(ctx, `${stopId} opener: a set count is not reported as pinned`);
    }
  }

  // 4b. "To previous" on a lone photo: the preview offers it exactly when the
  //     previous spread can take one more; clicking pins that spread at +1 and the
  //     lone photo moves there (nothing lost, the spread count grows by one).
  const toPrevButtons = [...html.matchAll(/class="bp-to-prev" data-prev-count="(\d+)"/g)].length;
  let expectedButtons = 0;
  for (const s of photoSpreads) {
    if (s.photoCount !== 1 || s.photoIndex === 0) continue;
    const prev = photoSpreads.find((x) => x.stopId === s.stopId && x.photoIndex === s.photoIndex - 1);
    if (!prev) continue;
    const family = packFamilyOf(plan.layoutPack);
    const max = prev.layoutPinned && SPREAD_LAYOUTS[prev.layoutId] ? SPREAD_LAYOUTS[prev.layoutId].photos.max : maxPhotosPerSpread(family);
    if (prev.cellCount >= max) continue;
    expectedButtons++;
    const stop = story.stops.find((x) => x.id === s.stopId);
    const pins = [];
    for (const x of photoSpreads) if (x.stopId === s.stopId && x.photoIndex < prev.photoIndex && (x.pinned || x.layoutPinned)) pins[x.photoIndex] = { count: x.pinned ? x.cellCount : undefined, layoutId: x.layoutPinned ? x.layoutId : null };
    pins[prev.photoIndex] = { count: prev.cellCount + 1, layoutId: prev.layoutPinned ? prev.layoutId : null };
    const again = planBook({ ...story, stops: story.stops.map((x) => (x === stop ? { ...x, bookSpreadCounts: Array.from(pins, (p) => p ?? null) } : x)) }, {});
    const t = again.spreads.filter((x) => x.kind === "photos" && x.stopId === s.stopId)[prev.photoIndex];
    const explained = again.notes?.some((n) => n.stop === s.stopId && n.spread === prev.photoIndex);
    if (t && t.cellCount !== prev.cellCount + 1 && !explained) fail(ctx, `${s.stopId} spread ${s.photoIndex}: "to previous" asked ${prev.cellCount + 1} cells on the previous spread, got ${t.cellCount}, no note`);
    const ids = new Set([...(again.firstPage ? [again.firstPage] : []), ...again.spreads].flatMap((x) => [...realImages(x)])); // photos also sit on start/info spreads
    for (const ph of stop.photos) if (!ids.has(ph.id)) fail(ctx, `${s.stopId}: "to previous" lost photo ${ph.id}`);
  }
  if (toPrevButtons !== expectedButtons) fail(ctx, `preview has ${toPrevButtons} "to previous" buttons, expected ${expectedButtons}`);

  // 5. Info card host: the number it shows is the photos beside the card.
  for (const s of plan.spreads.filter((x) => x.kind === "info" && x.host)) {
    const drawn = realImages(s).size;
    // The count is the photos beside the card; the card's own picture is not
    // counted unless a portrait card took it from them, so drawn is count or count+1.
    if (drawn !== s.host.count && drawn !== s.host.count + 1) fail(ctx, `${s.stopId} info card: host.count ${s.host.count} but ${drawn} photos drawn`);
  }

  // 6. A section starting on the right page: the shown counts add up to the photos drawn.
  for (const s of plan.spreads.filter((x) => x.startCounts)) {
    const drawn = realImages(s).size;
    const sum = s.startCounts.left + (s.startCounts.right ?? 0);
    if (sum !== drawn && s.startCounts.right != null) fail(ctx, `${s.stopId} right-page start: ${s.startCounts.left}+${s.startCounts.right} shown, ${drawn} drawn`);
  }
  // 6b. The "+" on a right-page start is offered only while it can work: pin one more
  //     photo on either page (up to the shown maximum) and the page gets it.
  for (const s of plan.spreads.filter((x) => x.startCounts)) {
    const c = s.startCounts;
    if (c.left > c.leftMax) fail(ctx, `${s.stopId} right-page start: ${c.left} on the left page, maximum says ${c.leftMax}`);
    if (c.right != null && c.rightMax != null && c.right > c.rightMax) fail(ctx, `${s.stopId} right-page start: ${c.right} on the right page, maximum says ${c.rightMax}`);
    for (const [field, now, top] of [["left", c.left, c.leftMax], ["right", c.right, c.rightMax]]) {
      if (now == null || top == null || now >= top) continue;
      const key = field === "left" ? "bookStartLeftCount" : "bookStartRightCount";
      const stops = story.stops.map((x) => (x.id === s.stopId ? { ...x, [key]: now + 1 } : x));
      const t = planBook({ ...story, stops }, {}).spreads.find((x) => x.startCounts?.stopId === s.stopId)?.startCounts;
      if (t && t[field] !== now + 1) fail(ctx, `${s.stopId} right-page start: "+" on the ${field} page asked ${now + 1} (maximum ${top}), got ${t[field]}`);
    }
  }
  checked++;
}

// 9. Page limits of a product are real: CEWE cuts pages beyond its own maximum
//    when it loads a project (the glossy XL article loaded 174 pages as 154). A
//    book that needs more must be flagged as overflow, never exported past the limit.
{
  const bigStops = Array.from({ length: 6 }, (_, s) => ({
    id: `b${s}`, heading: `Teil ${s}`, infoCards: [], subheadings: [], embeds: [],
    photos: Array.from({ length: 70 }, (_, k) => ({ id: `b${s}-${k}`, hash: `bh${s}-${k}`, included: true, width: 4000, height: 3000, thumbUrl: "/t" })),
  }));
  for (const [product, limit] of [["cewe-square-xl-gloss", 154], ["cewe-square-xl", 202]]) {
    const plan = planBook({ title: "T", intro: "", outro: "", bookKeepBursts: true, bookProduct: product, bookLayoutPack: "gallery", stops: bigStops }, {});
    if (plan.numPages > limit) fail(product, `exported at ${plan.numPages} pages, the product allows ${limit}`);
    if (plan.contentPages + 2 > limit && !plan.overflow) fail(product, `needs ${plan.contentPages + 2} pages, limit ${limit}, but overflow is not flagged`);
    if (product === "cewe-square-xl-gloss" && !plan.overflow) fail(product, "test book is too small to reach the 154-page limit");
  }
}

if (failures.length) {
  console.error(failures.join("\n") + `\n\nCount test FAILED (${failures.length}+ problems). See docs/photo-counts.md`);
  process.exit(1);
}
if (!tallFirstPages) fail("all", "the tall page 1 was never applied: the check above tests nothing");
console.log(`Count test ok: ${checked} random books, 5 layout styles, ${tallFirstPages} with a tall page 1.`);
