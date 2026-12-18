import { getBookProduct, vendorOf, coverSize, resolvePageCount, knownPageCounts, childArticleIdFor } from "./products.js";
import { getBookLayoutPack, packFamilyOf } from "./bookLayoutPacks.js";
import {
  SPREAD_LAYOUTS,
  chapterSpread,
  anneChapterSpread,
  tallOpenerSpread,
  COMPACT_CARD_MAX_PHOTOS,
  infoCardSpread,
  infoCardHostSpread,
  layoutWithLines,
  tilePlaceholder,
  tilesToText,
  headingSquareSpread,
  textBesideSpread,
  sharedSpread,
  firstPageSpread,
  tallFirstPageFits,
  openerTextFits,
  routeMapSpread,
  coverSpread,
  resolveFonts,
  backdropScore,
  captionOverlaysFor,
  layoutFamilyOf,
  layoutIdsInFamily,
  maxPhotosPerSpread,
  FALLBACK_LAYOUT,
} from "./spreadLayouts.js";
import { planAnneTallGrid, pickTallPhoto } from "./anneLayouts.js";
import { getPageStyle, tailSize } from "./pageStyles.js";
import { dateRange } from "../textUtil.js";
import { getTheme } from "../themes.js";
import { embedKind, komootImageUrl, stravaActivityInfo } from "../embeds.js";

// Turns a story into a printed photobook: a wrap-around cover plus a list of
// lay-flat spreads, each a list of positioned elements (see
// spreadLayouts.js). Pure and deterministic, so the editor's live preview
// and the Saal export plan exactly the same book.
//
// Per stop:
//   - with narrative: a chapter spread (photo across the spread, story on a
//     translucent panel) using the featured photo
//   - without: the stop title goes onto its first photo spread
//   - photos: chunked into spreads; layout *and* photo count per spread are
//     chosen by how well the photos' shapes suit each layout, with variety
//     penalties so the book doesn't repeat itself
//   - info cards: one spread each (place photo + facts), at their placement
//   - "start on the right page": the previous stop's last photos move to a
//     left page, this stop opens on the right page next to them

// Most photos a single spread can take (the densest layout's capacity).
// Per template family (a style's templates are never mixed with another's).
export const MAX_PHOTOS_PER_SPREAD = maxPhotosPerSpread("default");

// The family a weights table (= one pack's templates) belongs to.
const familyOfWeights = (weights) => layoutFamilyOf(Object.keys(weights).find((id) => SPREAD_LAYOUTS[id]));

// Best layout for exactly `group` (a fixed photo count): the pack's
// preferred layouts first, any layout that can hold that many as fallback.
function bestLayoutFor(group, weights, spread, recent) {
  const k = group.length;
  const pick = (entries, allowZero) => {
    let best = null;
    for (const [id, weight] of entries) {
      const l = SPREAD_LAYOUTS[id];
      if (!l || k < l.photos.min || k > l.photos.max) continue;
      const fit = l.fit(group, spread);
      if (fit <= 0 && !allowZero) continue;
      let score = fit * weight;
      if (recent.at(-1) === id) score -= 0.45;
      else if (recent.includes(id)) score -= 0.12;
      if (!best || score > best.score) best = { id, score };
    }
    return best;
  };
  const family = familyOfWeights(weights);
  const all = layoutIdsInFamily(family).map((id) => [id, weights[id] ?? 0.8]);
  return (pick(Object.entries(weights), false) || pick(all, false) || pick(all, true))?.id || FALLBACK_LAYOUT[family];
}

// Splits a stop's photos into spreads. `pinned` (the user's per-spread
// choices for this stop, in order - a plain number for a legacy count-only
// pin, or { count?, layoutId? }) fixes what the first spreads hold; the
// rest is automatic: layout *and* count per spread are chosen by how well
// the photos' shapes suit each layout, with variety penalties so the book
// doesn't repeat itself. A pinned layout with no pinned count still picks
// its own best photo count automatically, same scoring as the fully
// automatic branch just restricted to that one layout.
function chunkIntoSpreads(photos, weights, spread, nextVariant, pinned = []) {
  const entries = Object.entries(weights).filter(([id]) => SPREAD_LAYOUTS[id]);
  const family = familyOfWeights(weights);
  const maxPerSpread = maxPhotosPerSpread(family);
  const spreads = [];
  const recent = [];
  let i = 0;
  while (i < photos.length) {
    const remaining = photos.length - i;
    const pin = pinned[spreads.length];
    const pinnedCount = typeof pin === "number" ? pin : pin?.count;
    // A pin made under another style's template doesn't carry over.
    const pinnedLayoutId =
      typeof pin === "object" && pin && SPREAD_LAYOUTS[pin.layoutId] && layoutFamilyOf(pin.layoutId) === family
        ? pin.layoutId
        : null;
    let best = null;
    let ignored = null; // why a pinned layout was not used, for the logs
    if (typeof pin === "object" && pin?.layoutId && !pinnedLayoutId) ignored = SPREAD_LAYOUTS[pin.layoutId] ? "other-style" : "unknown-layout";
    // Photos marked "big in the book" (bookBig) get a spread of their own. A
    // user's pin for this spread still wins; auto-chunks stop short of the
    // next big photo so it can start its own spread.
    const featuredHere = !pinnedLayoutId && !pinnedCount && photos[i].bookBig;
    let room = remaining;
    if (!featuredHere) {
      const nextFeatured = photos.findIndex((p, idx) => idx > i && p.bookBig);
      if (nextFeatured > 0) room = Math.min(room, nextFeatured - i);
    }
    if (featuredHere) {
      best = { id: bestLayoutFor([photos[i]], weights, spread, recent), k: 1 };
    } else if (pinnedLayoutId) {
      const l = SPREAD_LAYOUTS[pinnedLayoutId];
      if (pinnedCount) {
        const k = Math.min(pinnedCount, remaining, l.photos.max, maxPerSpread);
        best = { id: pinnedLayoutId, k, pinned: true, layoutPinned: true };
      } else {
        let bestK = null;
        for (let k = l.photos.min; k <= Math.min(l.photos.max, remaining); k++) {
          const group = photos.slice(i, i + k);
          const fit = l.fit(group, spread);
          const score = fit - Math.abs(k - l.photos.ideal) * 0.05;
          if (!bestK || score > bestK.score) bestK = { k, score };
        }
        best = { id: pinnedLayoutId, k: bestK?.k ?? l.photos.min, pinned: true, layoutPinned: true };
      }
    } else if (pinnedCount) {
      const k = Math.min(pinnedCount, remaining, maxPerSpread);
      best = { id: bestLayoutFor(photos.slice(i, i + k), weights, spread, recent), k, pinned: true, layoutPinned: false };
    } else {
      for (const [id, weight] of entries) {
        const l = SPREAD_LAYOUTS[id];
        for (let k = l.photos.min; k <= Math.min(l.photos.max, room); k++) {
          const group = photos.slice(i, i + k);
          const fit = l.fit(group, spread);
          if (fit <= 0) continue;
          const left = remaining - k;
          let score = fit * weight - Math.abs(k - l.photos.ideal) * 0.05;
          if (recent.at(-1) === id) score -= 0.45;
          else if (recent.includes(id)) score -= 0.12;
          if (left > 0 && left < 2) score -= 0.15;
          if (!best || score > best.score) best = { id, k, score };
        }
      }
      if (!best) best = { id: FALLBACK_LAYOUT[family], k: 1 };
    }
    // A pinned layout can end up with fewer photos than it can hold (photos
    // removed since, or an info card splitting the run): pick one that fits
    // instead. The saved pin stays and applies again once there are enough.
    const count = Math.min(best.k, remaining);
    if (best.layoutPinned && count < SPREAD_LAYOUTS[best.id].photos.min) {
      best = { ...best, id: bestLayoutFor(photos.slice(i, i + count), weights, spread, recent), layoutPinned: false };
      ignored = "too-few-photos";
    }
    let why = null;
    if (pinnedCount && best.k !== pinnedCount) {
      why =
        remaining < pinnedCount
          ? "not-enough-photos-left"
          : pinnedLayoutId && SPREAD_LAYOUTS[pinnedLayoutId].photos.max < pinnedCount
            ? "layout-max"
            : maxPerSpread < pinnedCount
              ? "style-max"
              : "other";
    }
    spreads.push({
      layoutId: best.id,
      photos: photos.slice(i, i + best.k),
      variant: nextVariant(),
      pinned: !!best.pinned,
      layoutPinned: !!best.layoutPinned,
      asked: pinnedCount || 0,
      why,
      ignored,
    });
    i += best.k;
    recent.push(best.id);
    if (recent.length > 3) recent.shift();
  }
  // A sub-heading square can't have a double page to itself (a pinned count of
  // one can ask for that): it joins the neighbouring spread.
  for (let n = spreads.length - 1; n >= 0 && spreads.length > 1; n--) {
    if (spreads[n].photos.some((p) => !p.__tile)) continue;
    const [alone] = spreads.splice(n, 1);
    if (n < spreads.length) spreads[n].photos = [...alone.photos, ...spreads[n].photos];
    else spreads[n - 1].photos = [...spreads[n - 1].photos, ...alone.photos];
  }
  return spreads;
}

// Burst shots: photos taken within a few seconds of each other are almost
// always the same moment shot several times, not distinct pictures. Keep
// one per burst (the featured one, else the best-rated by PhotoPrism, else
// the first) unless the story says to keep them all.
const BURST_MS = 3000;

function skipBursts(photos) {
  const kept = [];
  const skipped = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const best =
      group.find((p) => p.featured) ||
      group.reduce((a, p) => ((p.insights?.quality ?? 0) > (a.insights?.quality ?? 0) ? p : a), group[0]);
    kept.push(best);
    skipped.push(...group.filter((p) => p !== best));
    group = [];
  };
  for (const p of photos) {
    const prev = group.at(-1);
    const t = p.insights?.takenAt;
    const tp = prev?.insights?.takenAt;
    if (prev && t != null && tp != null && Math.abs(t - tp) <= BURST_MS) group.push(p);
    else {
      flush();
      group = [p];
    }
  }
  flush();
  return { kept, skipped };
}

function heroForCard(card, stop) {
  if (!card.heroPhotoHash) return null;
  return stop.photos.find((p) => p.hash === card.heroPhotoHash || (p.thumbUrl || "").includes(card.heroPhotoHash)) || null;
}

// The server's own origin - needed only for the *export*'s server-side
// fetch (exportShared.js's fetchExternalBuffer, plain node fetch, no
// notion of "current page" to resolve a relative URL against). The live
// preview's own fetch is a normal <img src>, which resolves a relative URL
// against whatever page it's showing in just fine (see thumbUrl below).
const SELF_ORIGIN = `http://localhost:${process.env.PORT || 3001}`;

// A route embed's map, as a "photo" for the image element it's placed in -
// not a PhotoPrism photo at all (see exportShared.js's fetchExternalBuffer
// / photoKey, which key on this externalUrl when there's no hash).
// width/height are only ever a preview-time placement estimate (a real
// tour's elevation profile, or a Strava widget's actual layout, varies the
// image's exact proportions) - the actual export measures the real fetched
// pixels instead of trusting these.
function routeMapPhoto(embed) {
  const kind = embedKind(embed.url);
  if (kind === "strava-widget") {
    const info = stravaActivityInfo(embed.url);
    if (!info) return null;
    const q = `activityId=${encodeURIComponent(info.activityId)}&token=${encodeURIComponent(info.token)}&style=${encodeURIComponent(info.style)}`;
    return {
      id: `route-${embed.id}`,
      thumbUrl: `/api/embeds/strava-map?${q}`,
      fullUrl: `/api/embeds/strava-map?${q}`,
      externalUrl: `${SELF_ORIGIN}/api/embeds/strava-map?${q}`,
      width: 700,
      height: 900,
    };
  }
  const url = komootImageUrl(embed.url);
  // thumbUrl/fullUrl are what the live preview's inline SVG loads directly
  // in the browser (bookPreview.js's previewRef); externalUrl is what the
  // real Saal/CEWE export fetches server-side (exportShared.js) - both need
  // to point at the same image.
  return url ? { id: `route-${embed.id}`, externalUrl: url, thumbUrl: url, fullUrl: url, width: 1280, height: 1160 } : null;
}

function isStopEmpty(stop) {
  return (
    !stop.photos.some((p) => p.included) &&
    !stop.narrative &&
    !stop.pullQuote &&
    !(stop.infoCards || []).length &&
    !(stop.embeds || []).length
  );
}

function tripDates(story, locale) {
  const dated = story.stops.filter((s) => s.startedAt);
  if (!dated.length) return "";
  const last = dated[dated.length - 1];
  return dateRange(dated[0].startedAt, last.endedAt || last.startedAt, locale).replace("&ndash;", "–");
}

export function planBook(story, { product: productId, strings } = {}) {
  const product = getBookProduct(productId || story.bookProduct);
  const spreadSize = product.spread;
  const theme = getTheme(story.theme);
  const typeScale = Math.min(spreadSize.w / 2, spreadSize.h) / 2730;
  let variant = 0;
  const nextVariant = () => variant++;
  const fonts = resolveFonts(story, vendorOf(product));
  const layoutPack = getBookLayoutPack(story.bookLayoutPack);
  // User text size choice (Photobook panel), on top of the product scale.
  const textScale = { title: story.bookTitleScale || 1, body: story.bookBodyScale || 1 };
  // How this style fills a single page (pageStyles.js).
  const pageStyle = getPageStyle(story.bookLayoutPack);
  const baseCtx = { typeScale, accentColor: theme.accent, fonts, textScale, pageStyle };
  // Text parts the user took out of the book (re-addable in the preview).
  const hiddenItems = [];
  // Things the user asked for that the plan could not do as asked (logged by planLog.js).
  const notes = [];

  const spreads = [];
  let burstSkips = 0;
  // Builds one spread. `photos` may contain tile placeholders (a sub-heading
  // as a square among the photos); `lines` = sub-heading lines
  // [{ title, subtitle, after }] (`after` = how many of `photos` precede it).
  // `builder` replaces the template named by `layoutId`.
  const build = (layoutId, photos, v, extra = {}) => {
    const { lines: givenLines = [], builder, ...rest } = extra;
    const ctx = { ...baseCtx, variant: v, ...rest };
    let lines = givenLines;
    // A square cell next to fewer than 5 photos would be huge: those tiles
    // become lines at their spot instead.
    const realCount = photos.filter((p) => !p.__tile).length;
    if (!builder && photos.some((p) => p.__tile) && (realCount < 5 || layoutFamilyOf(layoutId) !== "anne")) {
      const converted = [];
      const kept = [];
      photos.forEach((p) => {
        if (p.__tile) converted.push({ ...p.__tile, after: kept.length });
        else kept.push(p);
      });
      photos = kept;
      lines = [...lines, ...converted];
    }
    const hasTiles = photos.some((p) => p.__tile);
    let { elements, paper } = layoutWithLines(
      (size) => (builder ? builder(photos, size, ctx) : SPREAD_LAYOUTS[layoutId].build(photos, size, ctx)),
      spreadSize,
      ctx,
      lines,
      photos.length
    );
    if (hasTiles) elements = tilesToText(elements, ctx);
    const captions = elements.flatMap((el) => captionOverlaysFor(el, ctx));
    return { layoutId, elements: [...elements, ...captions], paper: paper || "#ffffff" };
  };

  // Sections the user hid (stop.bookHidden) stay in the plan while it is built,
  // so no other section's layout changes; their spreads are taken out
  // afterwards (see below). The cover and backdrops do not use their photos.
  const hiddenStopIds = new Set(story.stops.filter((s) => s.bookHidden).map((s) => s.id));
  const bookStops = hiddenStopIds.size ? story.stops.filter((s) => !hiddenStopIds.has(s.id)) : story.stops;
  const allIncluded = bookStops.flatMap((s) => s.photos.filter((p) => p.included));
  const featured = bookStops.map((s) => s.photos.find((p) => p.included && p.featured)).filter(Boolean);
  const coverPool = featured.length ? featured : allIncluded;

  // Intro spread: story title + intro text over a photo from the trip.
  // coverPool[1] (not [0]) for the automatic pick since [0] is the photo
  // most likely to double as the cover's own background - a manual pick
  // (introBackdropHash) always wins over either.
  if (story.intro && story.bookHideIntro) hiddenItems.push({ label: "Intro", toggle: { target: "intro" } });
  // Glued books (CEWE) have a single right-hand page 1 next to the inside of
  // the cover. With story.bookFirstPage (new books; older ones keep it blank)
  // it is used: by the intro if there is one, else by the first section when
  // that opens on the right page.
  const usePageOne = !!story.bookFirstPage && (product.singlePages || 0) > 0;
  const introOnPageOne = usePageOne && !!story.intro && !story.bookHideIntro;
  let firstPage = null;
  // Did page 1 get the tall-photo layout it was asked for (null: not asked)?
  let firstPageTall = story.bookFirstPageStyle === "tall" && usePageOne ? false : null;
  if (story.intro && !story.bookHideIntro) {
    const manualIntroBackdrop = story.introBackdropHash
      ? allIncluded.find((p) => p.hash === story.introBackdropHash)
      : null;
    const backdrop = manualIntroBackdrop || coverPool[1] || coverPool[0] || null;
    if (introOnPageOne) {
      // "Tall" page 1: a portrait photo beside the text. The user's pick if it
      // is upright, else the most upright photo of the trip; without one (or
      // when the text does not fit beside it) the usual page 1 is used.
      const introRight = { title: story.title, narrative: story.intro, pullQuote: null, hero: backdrop, photos: [], headings: [] };
      let tallOne = false;
      if (story.bookFirstPageStyle === "tall") {
        const upright = manualIntroBackdrop && pickTallPhoto([manualIntroBackdrop]) === 0 ? manualIntroBackdrop : allIncluded[pickTallPhoto(allIncluded)];
        if (upright && tallFirstPageFits(spreadSize, baseCtx, { ...introRight, hero: upright })) {
          introRight.hero = upright;
          tallOne = true;
        }
      }
      firstPageTall = tallOne;
      firstPage = {
        kind: "intro",
        firstPage: true,
        label: "Intro",
        toggle: { target: "intro" },
        layoutLabel: "Intro on page 1",
        layoutId: "first-page",
        ...firstPageSpread(spreadSize, baseCtx, { right: introRight }, { tall: tallOne }),
      };
    } else spreads.push({
      kind: "intro",
      label: "Intro",
      toggle: { target: "intro" },
      ...chapterSpread(spreadSize, baseCtx, { backdrop, title: story.title, narrative: story.intro }),
      layoutId: "chapter",
    });
  }

  const anne = packFamilyOf(layoutPack) === "anne";
  // Can `stop` open on a single page? Needs photos or a story text, and a
  // story short enough for that page.
  const canStartRight = (stop) => {
    if (!stop?.bookStartRight) return false;
    const text = !stop.bookHideText && (stop.narrative || stop.pullQuote);
    if (!text) return stop.photos.some((p) => p.included);
    return openerTextFits(spreadSize, baseCtx, { title: stop.heading, narrative: stop.narrative, pullQuote: stop.pullQuote });
  };
  const filled = story.stops.filter((s) => !isStopEmpty(s));
  // The previous stop's last photos, waiting to become the left page of the
  // spread the next stop opens on.
  let carry = null;
  // Page 1 (see usePageOne above): the first section's right-page opener goes
  // there, with nothing to its left.
  let pageOneStop = null;
  if (usePageOne && !introOnPageOne && filled[0] && canStartRight(filled[0])) {
    pageOneStop = filled[0].id;
    carry = { photos: [], headings: [], title: null, available: 0, pageOne: true };
  }
  const startedRight = new Set();
  // Sections that really got the Anne "tall photo" opener they asked for.
  const tallChapters = new Set();

  filled.forEach((stop, stopIndex) => {
    const nextStartsRight = canStartRight(filled[stopIndex + 1]);
    // What a user can ask for on either page of a shared spread: Anne's grid
    // holds a dozen, the other styles five. (Automatic stays smaller.)
    const SIDE_MAX = anne ? COMPACT_CARD_MAX_PHOTOS : Math.max(pageStyle.perPage, 5);
    const countOf = (n) => (Number.isInteger(n) && n >= 1 ? Math.min(n, SIDE_MAX) : null);
    const leftWanted = nextStartsRight ? countOf(filled[stopIndex + 1].bookStartLeftCount) : null;
    const rightWanted = countOf(stop.bookStartRightCount);
    const left = carry;
    carry = null;
    const allIncludedHere = stop.photos.filter((p) => p.included);
    const { kept: included, skipped } = story.bookKeepBursts
      ? { kept: allIncludedHere, skipped: [] }
      : skipBursts(allIncludedHere);
    burstSkips += skipped.length;
    const feat = included.find((p) => p.featured);
    const stopHasText = Boolean(stop.narrative || stop.pullQuote);
    const hasText = stopHasText && !stop.bookHideText;
    if (stopHasText && stop.bookHideText)
      hiddenItems.push({ label: `Story text · ${stop.heading}`, stopId: stop.id, toggle: { target: "chapter", stopId: stop.id } });
    const tag = { stopId: stop.id, stopHeading: stop.heading };
    const stopSpreads = [];

    // The chapter's backdrop: the user's own pick (bookChapterBackdropHash -
    // same idea as an info card's own hero photo, see InfoCards.jsx) if they
    // set one, else the best-scoring scenery for a full spread (a face-free
    // featured photo wins through backdropScore's featured bonus). A manual
    // pick earns the stop a full chapter-opener spread even with no
    // narrative/pull quote - picking a specific backdrop is itself a strong
    // signal the user wants the "photo behind a heading" treatment, not just
    // the plain title-over-first-photo-grid fallback below.
    const manualBackdrop = stop.bookChapterBackdropHash
      ? included.find((p) => p.hash === stop.bookChapterBackdropHash)
      : null;
    const showChapterSpread = !left && (hasText || Boolean(manualBackdrop));

    // Anne: the user picked the tall-photo opener for this section - one tall
    // photo, the title and story beside it, a photo grid opposite. Needs a
    // story text, at least 3 photos including a portrait one, a text that
    // fits, and a normal (left page) start; otherwise the usual opener is used.
    let tallChapter = null;
    // With sub-headings, two photos stay behind so they have a spread to sit on.
    const reserve = (stop.subheadings || []).some((h) => String(h.title || "").trim()) ? 2 : 0;
    if (stop.bookChapterStyle === "tall" && !left && hasText && included.length >= 3 + reserve) {
      // Anne's grids take up to 8 beside the tall photo; the other styles a page worth.
      // A count the user set (bookChapterCount: the tall photo plus the ones beside it) wins.
      const openerMax = Math.min(included.length - reserve, anne ? 9 : 1 + Math.min(pageStyle.perPage, 6));
      const openerWanted = Number.isInteger(stop.bookChapterCount) && stop.bookChapterCount >= 1 ? Math.max(3, stop.bookChapterCount) : null;
      let take = openerWanted ? Math.min(openerWanted, openerMax) : openerMax;
      if (openerWanted && take !== openerWanted) notes.push({ stop: stop.id, spread: "opener", asked: openerWanted, got: take, why: "not-enough-photos" });
      if (!openerWanted && !reserve && included.length - take === 1) take += 1; // never leave one photo behind
      let picked = included.slice(0, take);
      if (pickTallPhoto(picked) < 0) {
        const later = included.slice(take);
        const at = pickTallPhoto(later);
        picked = at < 0 ? null : [...picked.slice(0, -1), later[at]];
      }
      const opener = anne ? anneChapterSpread : tallOpenerSpread;
      const result = picked
        ? opener(spreadSize, { ...baseCtx, variant: 0 }, { photos: picked, title: stop.heading, narrative: stop.narrative, pullQuote: stop.pullQuote })
        : null;
      if (result) tallChapter = { picked, result, max: openerMax, pinned: openerWanted != null };
    }

    let pool = included;
    // Starting on the right page with a story: one photo goes above the text.
    let openerHero = null;
    if (left && hasText) {
      openerHero = manualBackdrop || feat || included[0] || null;
      // Page 1 in the "tall" style: a portrait photo beside the text (the
      // section's own pick or featured photo if upright, else its most upright).
      if (left.pageOne && story.bookFirstPageStyle === "tall") {
        const upright = pickTallPhoto([openerHero]) === 0 ? openerHero : included[pickTallPhoto(included)];
        if (upright && tallFirstPageFits(spreadSize, baseCtx, { title: stop.heading, narrative: stop.narrative, pullQuote: stop.pullQuote, hero: upright })) {
          openerHero = upright;
          firstPageTall = true;
        }
      }
      pool = included.filter((p) => p !== openerHero);
    } else if (tallChapter) {
      pool = included.filter((p) => !tallChapter.picked.includes(p));
      tallChapters.add(stop.id);
      stopSpreads.push({
        kind: "chapter",
        ...tag,
        toggle: { target: "chapter", stopId: stop.id },
        layoutId: anne ? "anne-chapter" : "tall-chapter",
        layoutLabel: "Opener: tall photo + text",
        openerCounts: { stopId: stop.id, count: tallChapter.picked.length, min: 3, max: Math.max(tallChapter.max, tallChapter.picked.length), pinned: tallChapter.pinned },
        elements: [...tallChapter.result.elements, ...tallChapter.result.elements.flatMap((el) => captionOverlaysFor(el, baseCtx))],
        paper: tallChapter.result.paper,
      });
    } else if (showChapterSpread) {
      const spreadAspect = spreadSize.w / spreadSize.h;
      const backdrop =
        manualBackdrop ||
        included.toSorted((a, b) => backdropScore(b, spreadAspect) - backdropScore(a, spreadAspect))[0] ||
        null;
      pool = included.filter((p) => p !== backdrop);
      stopSpreads.push({
        kind: "chapter",
        ...tag,
        toggle: { target: "chapter", stopId: stop.id },
        ...chapterSpread(spreadSize, baseCtx, {
          backdrop,
          title: stop.heading,
          narrative: stop.narrative,
          pullQuote: stop.pullQuote,
        }),
        layoutId: "chapter",
      });
    } else if (feat) {
      pool = [feat, ...included.filter((p) => p !== feat)];
    }

    // Route map spreads - one per embed with a derivable map image. Each
    // also gets a handful of the stop's own photos: 1-2 small ones sharing
    // the map's own page (so the map doesn't have to fill, and dominate,
    // the whole page) plus a few more on the opposite page (see
    // routeMapSpread), so a route spread never reads as a mostly-empty
    // page(s) facing a map. Every embed draws from the same shrinking
    // `pool` in turn (not just the first) so two routes on one stop each
    // still get their share, and none of these photos also repeat later in
    // the normal photo-grid chunking below.
    const routeSpreads = (stop.embeds || [])
      .map((embed) => ({ embed, hero: routeMapPhoto(embed) }))
      .filter((r) => r.hero)
      .map(({ embed, hero }) => {
        const picked = pool.slice(0, Math.min(5, pool.length));
        pool = pool.filter((p) => !picked.includes(p));
        const mapPagePhotos = picked.slice(0, Math.min(2, picked.length));
        const galleryPhotos = picked.slice(mapPagePhotos.length);
        return {
          kind: "route",
          ...tag,
          ...routeMapSpread(spreadSize, baseCtx, {
            hero,
            title: embed.title || null,
            mapPagePhotos,
            galleryPhotos,
            variant: nextVariant(),
          }),
          layoutId: "route-map",
        };
      });

    const packFamily = packFamilyOf(layoutPack);
    const weights =
      stop.bookLayoutOverride &&
      SPREAD_LAYOUTS[stop.bookLayoutOverride] &&
      layoutFamilyOf(stop.bookLayoutOverride) === packFamily
        ? { [stop.bookLayoutOverride]: 1, [FALLBACK_LAYOUT[packFamily]]: 0.01 }
        : layoutPack.templates;
    const allCards = stop.infoCards || [];
    allCards.forEach((card, cardIndex) => {
      if (card.bookHidden)
        hiddenItems.push({
          label: `Info card · ${card.placeName}`,
          stopId: stop.id,
          toggle: { target: "info", stopId: stop.id, cardIndex },
        });
    });
    const cards = allCards.filter((c) => !c.bookHidden);
    const heroFor = (card) => heroForCard(card, stop) || feat || included[0] || null;
    const infoSpread = (card) => ({
      kind: "info",
      ...tag,
      toggle: { target: "info", stopId: stop.id, cardIndex: allCards.indexOf(card) },
      ...infoCardSpread(spreadSize, baseCtx, { card, hero: heroFor(card) }),
      layoutId: "info-card",
    });

    // --- Placeholders: info cards and sub-headings sit at an exact spot in the
    // stop's photo sequence ("after photo X", set by dragging in the editor).
    // Items saved before that existed only carry a 0-1 fraction; it maps to
    // the same fraction of the photo sequence.
    const legacyFraction = (item) =>
      typeof item.photoPosition === "number"
        ? item.photoPosition
        : item.placement === "end"
          ? 1
          : item.placement === "middle"
            ? 0.5
            : 0;
    const positionOf = (item) => {
      if (typeof item.afterPhotoId === "string") {
        if (item.afterPhotoId === "") return 0;
        // The anchor photo, else the nearest earlier photo of the stop that is
        // part of this sequence (the anchor may be excluded or a skipped burst).
        for (let k = stop.photos.findIndex((p) => p.id === item.afterPhotoId); k >= 0; k--) {
          const at = pool.indexOf(stop.photos[k]);
          if (at >= 0) return at + 1;
        }
        if (stop.photos.some((p) => p.id === item.afterPhotoId)) return 0;
      }
      return Math.round(legacyFraction(item) * pool.length);
    };
    const subs = (stop.subheadings || []).filter((h) => String(h.title || "").trim());
    const items = [
      ...subs.map((h) => ({ type: "sub", h, pos: positionOf(h) })),
      ...cards.map((c) => ({ type: "card", c, pos: positionOf(c) })),
    ]
      .map((it, order) => ({ ...it, order }))
      .toSorted((a, b) => a.pos - b.pos || a.order - b.order);

    const out = []; // this stop's photo / info-card spreads, in order
    let seg = []; // photos (and tile placeholders) since the last break
    let lines = []; // sub-heading lines waiting for their segment: { h, at }
    let pinCursor = 0;
    let titleOpen = !showChapterSpread && !tallChapter && !left; // the stop heading rides on the first photo spread
    const pins = stop.bookSpreadCounts || [];

    let lastBuilt = null; // the latest photo spread, to add late sub-headings to
    const flush = () => {
      // Sub-headings without any photo wait for the next spread.
      if (!seg.some((p) => !p.__tile)) {
        lines = [...lines, ...seg.map((p) => ({ h: p.__tile }))].map((l) => ({ h: l.h, at: 0 }));
        seg = [];
        return;
      }
      const chunks = chunkIntoSpreads(seg, weights, spreadSize, nextVariant, pins.slice(pinCursor));
      let start = 0;
      chunks.forEach((c, idx) => {
        const end = start + c.photos.length;
        const last = idx === chunks.length - 1;
        let mine = lines
          .filter((l) => (l.at >= start && l.at < end) || (last && l.at >= end))
          .map((l) => ({ ...l.h, after: Math.min(c.photos.length, Math.max(0, l.at - start)) }));
        // A "text box" sub-heading turns its spread into the tall-photo
        // layout and fills the space beside that photo. Without a portrait
        // photo there (or with another layout pinned) it stays a line.
        let layoutId = c.layoutId;
        let sideText = mine.find((h) => h.side);
        // (Squares next to fewer than 5 photos become lines, see build().)
        const realPhotos = c.photos.filter((p) => !p.__tile);
        const cells = realPhotos.length < 5 ? realPhotos : c.photos;
        let builder;
        let photos = c.photos;
        if (
          anne &&
          sideText &&
          (!c.layoutPinned || c.layoutId === "anne-tall-grid") &&
          planAnneTallGrid(cells, spreadSize, { variant: c.variant, textBox: true })
        ) {
          layoutId = "anne-tall-grid";
          mine = mine.filter((h) => h !== sideText);
        } else if (!anne && sideText && !c.layoutPinned && photos.length >= 2 && photos.length <= 6 && pickTallPhoto(photos) >= 0) {
          layoutId = "text-beside";
          builder = textBesideSpread;
          mine = mine.filter((h) => h !== sideText);
        } else sideText = undefined;
        // A square sub-heading outside the Anne grids: the spread is arranged
        // around it. (Anne's squares are already part of the photo sequence.)
        // With a single photo, too many, or a pinned layout it stays a line.
        const square = mine.find((h) => h.square);
        if (!builder && square && !c.layoutPinned && photos.length >= 2 && photos.length <= 10) {
          photos = [...photos];
          photos.splice(square.after, 0, tilePlaceholder({ title: square.title, subtitle: square.subtitle, wide: square.wide }));
          layoutId = "heading-square";
          builder = headingSquareSpread;
          mine = mine.filter((h) => h !== square);
        }
        if (c.why || c.ignored || (c.asked && c.asked !== c.photos.length)) {
          notes.push({ stop: stop.id, spread: pinCursor + idx, asked: c.asked, got: c.photos.length, why: c.why || (c.ignored ? `layout-pin-${c.ignored}` : "merged-with-neighbour") });
        }
        const extra = { title: titleOpen ? stop.heading : null, lines: mine, sideText, builder };
        out.push({
          kind: "photos",
          ...tag,
          photoIndex: pinCursor + idx,
          photoCount: c.photos.filter((p) => !p.__tile).length,
          // What a pinned count counts: photos and heading squares alike.
          cellCount: c.photos.length,
          pinned: c.pinned,
          layoutPinned: c.layoutPinned,
          ...(builder ? { layoutLabel: builder === textBesideSpread ? "Tall photo + text box" : "Photos + heading square" } : {}),
          ...build(layoutId, photos, c.variant, extra),
        });
        lastBuilt = { entry: out.at(-1), layoutId, photos, variant: c.variant, extra };
        titleOpen = false;
        start = end;
      });
      pinCursor += chunks.length;
      seg = [];
      lines = [];
    };

    // Photos a compact card shares its spread with: up to a page worth, never
    // across another placeholder.
    const PAGE_WINDOW = pageStyle.perPage;
    // The most a user can ask for beside a card with +: Anne's grid holds a
    // dozen, the other styles' pages five. (Automatic stays at PAGE_WINDOW.)
    const HOST_MAX = anne ? COMPACT_CARD_MAX_PHOTOS : Math.max(PAGE_WINDOW, 5);
    const hostCompact = (card, i, nextPos) => {
      // A pinned count (2..a page) replaces the automatic page worth.
      const window = Number.isInteger(card.bookHostCount) && card.bookHostCount >= 2 ? Math.min(card.bookHostCount, HOST_MAX) : PAGE_WINDOW;
      const after = pool.slice(i, Math.min(i + window, nextPos, pool.length));
      let photos;
      let side;
      let consumed = 0;
      if (after.length >= 2) {
        photos = after;
        side = "left";
        consumed = after.length;
      } else {
        // At the end of a run: the page of photos just before the card.
        const tail = [];
        for (let k = seg.length - 1; k >= 0 && tail.length < window && !seg[k].__tile; k--) tail.unshift(seg[k]);
        if (tail.length < 2) return null;
        seg = seg.slice(0, seg.length - tail.length);
        photos = tail;
        side = "right";
      }
      // A portrait card takes the most upright of the photos beside it (unless
      // the user picked the card's photo), so it is not shown twice.
      let hero = heroFor(card);
      let heroTaken = 0;
      if (card.bookCardStyle?.startsWith("tall")) {
        const picked = heroForCard(card, stop);
        const at = picked || photos.length <= 2 ? -1 : pickTallPhoto(photos);
        if (at >= 0) {
          hero = photos[at];
          photos = photos.filter((_, k) => k !== at);
          heroTaken = 1;
        } else hero = picked || included[pickTallPhoto(included)] || hero;
      }
      const hostTitle = titleOpen && !seg.length && !out.length ? stop.heading : null;
      flush();
      const ctx = { ...baseCtx, variant: nextVariant() };
      const { elements, paper } = infoCardHostSpread(spreadSize, ctx, {
        card,
        hero,
        photos,
        side,
        title: hostTitle,
      });
      if (hostTitle) titleOpen = false;
      out.push({
        kind: "info",
        ...tag,
        layoutId: "info-card-compact",
        layoutLabel: "Info card + photos",
        host: { stopId: stop.id, cardIndex: allCards.indexOf(card), count: photos.length + heroTaken, max: HOST_MAX, pinned: Number.isInteger(card.bookHostCount) && card.bookHostCount >= 2 },
        toggle: { target: "info", stopId: stop.id, cardIndex: allCards.indexOf(card) },
        elements: [...elements, ...elements.flatMap((el) => captionOverlaysFor(el, ctx))],
        paper,
      });
      return consumed;
    };

    let i = 0;
    let qi = 0;
    if (left) {
      // Sub-headings at the very start belong on the opening page.
      let photos = [];
      let rightMax = null; // how many photos the right page could take (no text page)
      if (!hasText) {
        const nextPos = items.find((it) => it.pos > 0)?.pos ?? pool.length;
        let take = Math.min(rightWanted || PAGE_WINDOW, nextPos, pool.length);
        // Don't leave a single photo behind for a spread of its own.
        if (!rightWanted && pool.length - take === 1 && nextPos >= pool.length) take = pool.length;
        if (rightWanted && take !== rightWanted) notes.push({ stop: stop.id, spread: "start-right", asked: rightWanted, got: take, why: nextPos < rightWanted ? "placeholder-in-the-way" : "not-enough-photos" });
        rightMax = Math.min(Math.max(SIDE_MAX, take), nextPos, pool.length);
        photos = pool.slice(0, take);
        i = take;
      }
      // ... as do all of them when no photo is left for a later spread.
      const headings = items.filter((it) => it.type === "sub" && (it.pos === 0 || i >= pool.length));
      const rest = items.filter((it) => !headings.includes(it));
      items.length = 0;
      items.push(...rest);
      const ctx = { ...baseCtx, variant: nextVariant() };
      stopSpreads.push({
        kind: "shared",
        ...tag,
        layoutId: "shared-start",
        layoutLabel: left.pageOne ? "New section on page 1" : "New section on the right page",
        ...(left.pageOne ? { firstPage: true } : {}),
        // Whose photos stand on the left page (the previous section's last ones).
        leftStopId: left.stopId || null,
        startCounts: {
          stopId: stop.id,
          // Nothing to the left of page 1: no left-page count.
          left: left.pageOne ? null : left.photos.length,
          leftPinned: !left.pageOne && Number.isInteger(stop.bookStartLeftCount) && stop.bookStartLeftCount >= 1,
          right: hasText ? null : photos.length,
          rightPinned: !hasText && rightWanted != null,
          // The most each page can show: the left page only takes what the
          // previous section still has in its last run, the right one what
          // comes before the next placeholder.
          // (the automatic run can be one longer than the usual maximum: no photo is left alone)
          leftMax: left.pageOne ? null : Math.min(Math.max(SIDE_MAX, left.photos.length), left.available ?? left.photos.length),
          rightMax,
          max: SIDE_MAX,
        },
        ...(hasText ? { toggle: { target: "chapter", stopId: stop.id } } : {}),
        ...(left.pageOne ? firstPageSpread : sharedSpread)(spreadSize, ctx, {
          ...(left.pageOne ? {} : { left }),
          right: {
            title: stop.heading,
            narrative: hasText ? stop.narrative : null,
            pullQuote: hasText ? stop.pullQuote : null,
            hero: openerHero,
            photos,
            headings: headings.map((it) => it.h),
          },
        }, ...(left.pageOne ? [{ tall: firstPageTall === true && !headings.length }] : [])),
      });
      startedRight.add(stop.id);
    }
    for (;;) {
      while (qi < items.length && items[qi].pos <= i) {
        const it = items[qi++];
        if (it.type === "sub") {
          // Anne: a square or a wide rectangle among the photos.
          if ((it.h.style === "tile" || it.h.style === "rect") && anne)
            seg.push(tilePlaceholder({ title: it.h.title, subtitle: it.h.subtitle, wide: it.h.style === "rect" }));
          else {
            const flags = { side: it.h.style === "side", square: it.h.style === "tile" || it.h.style === "rect", wide: it.h.style === "rect" };
            lines.push({ h: { title: it.h.title, subtitle: it.h.subtitle, ...flags }, at: seg.length });
          }
        } else if (it.c.bookSize === "compact") {
          const nextPos = qi < items.length ? items[qi].pos : pool.length;
          const consumed = hostCompact(it.c, i, nextPos);
          if (consumed === null) {
            flush();
            out.push(infoSpread(it.c));
          } else i += consumed;
        } else {
          flush();
          out.push(infoSpread(it.c));
        }
      }
      if (i >= pool.length) break;
      seg.push(pool[i]);
      i++;
    }
    if (nextStartsRight) {
      // Hold the last photos back: they become the left page of the next
      // stop's opening spread. (Nothing to hold back if this stop doesn't end
      // on photos - the next one then starts normally.)
      const real = seg.filter((p) => !p.__tile).length;
      const keep = leftWanted ? Math.min(leftWanted, real) : tailSize(pageStyle, real);
      if (leftWanted && keep !== leftWanted) notes.push({ stop: filled[stopIndex + 1].id, spread: "start-left", asked: leftWanted, got: keep, why: "not-enough-photos-before" });
      let cut = seg.length;
      for (let n = 0; n < keep; ) if (!seg[--cut].__tile) n++;
      if (keep > 0) {
        if (real === keep) cut = 0;
        const tail = seg.slice(cut);
        const tailLines = lines.filter((l) => l.at >= cut);
        lines = lines.filter((l) => l.at < cut);
        seg = seg.slice(0, cut);
        const headings = [...tail.filter((p) => p.__tile).map((p) => p.__tile), ...tailLines.map((l) => l.h)];
        // Sub-headings of the part that stays behind still need a spread.
        if (!seg.length) {
          headings.unshift(...lines.map((l) => l.h));
          lines = [];
        }
        flush();
        carry = { photos: tail.filter((p) => !p.__tile), headings, title: titleOpen ? stop.heading : null, available: real, stopId: stop.id };
      }
    }
    flush();
    // Sub-headings after the stop's last photo go to the foot of its last
    // photo spread.
    if (lines.length && lastBuilt) {
      const { entry, layoutId, photos, variant: v, extra } = lastBuilt;
      const late = lines.map((l) => ({ ...l.h, after: photos.length }));
      Object.assign(entry, build(layoutId, photos, v, { ...extra, lines: [...extra.lines, ...late] }));
    }

    // The route map comes right after the first spread (the one carrying the
    // stop title, or the chapter page).
    if (pageOneStop === stop.id) firstPage = stopSpreads.splice(stopSpreads.findIndex((x) => x.firstPage), 1)[0] || null;
    const lead = stopSpreads.length ? stopSpreads : out.slice(0, 1);
    const rest = stopSpreads.length ? out : out.slice(1);
    spreads.push(...lead, ...routeSpreads, ...rest);
  });

  // Hidden sections: their spreads go. On a spread shared with a neighbour
  // (a section opening on the right page) only the hidden section's page
  // goes blank; the neighbour keeps exactly the layout it had.
  if (hiddenStopIds.size) {
    const mid = spreadSize.w / 2;
    const eps = spreadSize.w * 0.004;
    const headingOf = (id) => story.stops.find((x) => x.id === id)?.heading;
    const blankHalf = (sp, side) => {
      const elements = sp.elements.filter((el) => {
        const f = el.frame;
        if (!f) return true;
        return side === "left" ? f.x + f.w > mid + eps : f.x < mid - eps;
      });
      const counts = sp.startCounts && { ...sp.startCounts, [side]: null, [`${side}Pinned`]: false, [`${side}Max`]: null };
      return {
        ...sp,
        elements,
        startCounts: counts,
        // the page that stays belongs to the neighbour: it is shown under that section
        ...(side === "right" ? { stopId: sp.leftStopId, stopHeading: headingOf(sp.leftStopId), toggle: undefined } : {}),
        layoutLabel: `${sp.layoutLabel} (${side} page blank: section hidden)`,
      };
    };
    const kept = [];
    for (const sp of spreads) {
      if (sp.kind === "shared") {
        const leftHidden = !!sp.leftStopId && hiddenStopIds.has(sp.leftStopId);
        const rightHidden = hiddenStopIds.has(sp.stopId);
        if (leftHidden && rightHidden) continue;
        kept.push(leftHidden ? blankHalf(sp, "left") : rightHidden ? blankHalf(sp, "right") : sp);
      } else if (!(sp.stopId && hiddenStopIds.has(sp.stopId))) kept.push(sp);
    }
    spreads.splice(0, spreads.length, ...kept);
    if (pageOneStop && hiddenStopIds.has(pageOneStop)) firstPage = null; // page 1 stays empty
    for (let i = hiddenItems.length - 1; i >= 0; i--) if (hiddenItems[i].stopId && hiddenStopIds.has(hiddenItems[i].stopId)) hiddenItems.splice(i, 1);
    for (let i = notes.length - 1; i >= 0; i--) if (hiddenStopIds.has(notes[i].stop)) notes.splice(i, 1);
  }
  // Re-addable from the preview.
  for (const stop of story.stops)
    if (hiddenStopIds.has(stop.id)) hiddenItems.push({ label: `Section · ${stop.heading || "?"}`, toggle: { target: "stop-hidden", stopId: stop.id } });

  if (story.outro && story.bookHideOutro) hiddenItems.push({ label: "Outro", toggle: { target: "outro" } });
  if (story.outro && !story.bookHideOutro) {
    // The automatic pick is the *second*-to-last photo, not the very last
    // one - the last included photo of the last stop is always the last
    // photo shown in that stop's own photo grid too (nothing removes it
    // from that pool), so defaulting to it here would show the same photo
    // twice back to back, right before the outro. A manual pick
    // (outroBackdropHash) always wins over this heuristic.
    const manualOutroBackdrop = story.outroBackdropHash
      ? allIncluded.find((p) => p.hash === story.outroBackdropHash)
      : null;
    const backdrop = manualOutroBackdrop || allIncluded.at(-2) || allIncluded.at(-1) || null;
    spreads.push({
      kind: "outro",
      label: "Outro",
      toggle: { target: "outro" },
      ...chapterSpread(spreadSize, baseCtx, { backdrop, narrative: story.outro }),
      layoutId: "chapter",
    });
  }

  // Only page counts the vendor's catalog offers are accepted (see
  // products.js); pad with blank spreads (easy to delete there) up to the
  // next one. More content than the largest known count is an overflow
  // the export refuses rather than silently dropping pages.
  const contentPages = spreads.length * 2;
  const { pages: numPages, overflow } = resolvePageCount(product, contentPages);
  const blanks = Math.max(0, (numPages - (product.singlePages || 0)) / 2 - spreads.length);
  for (let b = 0; b < blanks; b++) spreads.push({ kind: "blank", layoutId: "blank", elements: [], paper: "#ffffff" });

  // Cover: best-fitting featured photo as backdrop, two more as prints -
  // unless the user picked specific photos instead (bookCoverBackdropHash /
  // bookCoverCards, same "Auto unless overridden" pattern as a stop's
  // chapter backdrop). Each of the 2 card slots overrides independently -
  // a null entry there still lets that one slot auto-pick.
  const cSize = coverSize(product, numPages);
  const cAspect = cSize.w / cSize.h;
  const manualCoverBg = story.bookCoverBackdropHash
    ? allIncluded.find((p) => p.hash === story.bookCoverBackdropHash)
    : null;
  const coverCandidates = [...coverPool, ...allIncluded.filter((p) => !coverPool.includes(p))];
  const coverBg =
    manualCoverBg ||
    coverCandidates.toSorted((a, b) => backdropScore(b, cAspect) + (coverPool.includes(b) ? 0.15 : 0) - backdropScore(a, cAspect) - (coverPool.includes(a) ? 0.15 : 0))[0] ||
    null;
  const manualCoverCards = (story.bookCoverCards || []).map((h) => (h ? allIncluded.find((p) => p.hash === h) : null));
  const autoCoverCardPool = [...coverPool, ...allIncluded].filter(
    (p, i, arr) => p !== coverBg && !manualCoverCards.includes(p) && arr.indexOf(p) === i
  );
  let autoCoverCardIdx = 0;
  const coverCards = [0, 1]
    .map((i) => manualCoverCards[i] || autoCoverCardPool[autoCoverCardIdx++] || null)
    .filter(Boolean);
  const cover = {
    kind: "cover",
    size: cSize,
    ...coverSpread(cSize, baseCtx, {
      backdrop: coverBg,
      cards: coverCards,
      title: story.title,
      subtitle: tripDates(story, strings?.dateLocale),
    }),
  };

  return {
    product,
    layoutPack,
    spreadSize,
    cover,
    firstPage,
    firstPageTall,
    // The first section (or the intro) can use page 1 of this product.
    pageOneAvailable: usePageOne && !introOnPageOne,
    spreads,
    numPages,
    fonts,
    contentPages,
    overflow,
    knownPageCounts: knownPageCounts(product),
    childArticleID: childArticleIdFor(product, numPages),
    blankSpreads: blanks,
    hiddenItems,
    startedRight,
    notes,
    tallChapters,
    burstSkips,
  };
}
