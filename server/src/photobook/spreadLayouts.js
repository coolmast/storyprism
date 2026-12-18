import { readFileSync } from "node:fs";
import { photoAspect, coverRetention, collage, pickBackdrop, cardLayout, resolutionFitness } from "../layoutEngine.js";
import { planAnneGrid, planAnneTallGrid, pickTallPhoto, captionHeight, clampAspect, ANNE_MAX_PER_PAGE, ANNE_MARGIN, ANNE_GAP } from "./anneLayouts.js";

// Spread layouts for printed photobooks, modeled on the user's hand-made Saal
// books: a lay-flat double page is designed as one canvas - a background
// photo running across the fold, shadowed photo "cards" floating on it,
// per-page mosaics, a hero page next to a gallery page, ...
//
// Everything is in Saal's native unit (0.1 mm) on the spread canvas
// (spread.w x spread.h incl. bleed, fold at spread.w / 2). A layout returns
// plain element descriptors; saalSvg.js turns the same descriptors into
// either the Saal project SVG or the live preview, so the preview can't
// drift from what gets exported.
//
// Element kinds:
//   image  { photo, frame, background, shadow, rotation }
//          frame = visible box; the photo always fills it (cover), and the
//          layouts size frames to the photo's own aspect ratio wherever the
//          design allows, so cards are never cropped.
//   text   { paragraphs: [{ text, role, size, color, align }], frame }
//   panel  { frame, color, opacity }  translucent box behind text
//
// Every layout: { label, photos: {min, max, ideal}, fit(photos, spread),
// build(photos, spread, ctx) -> { elements } }. `ctx`: { variant, title,
// typeScale }.
//
// `family` (optional) keeps a style's templates apart: a layout with
// `family: "anne"` is only ever offered to / picked by the pack of the same
// family (see layoutIdsInFamily), and the original templates (no `family`,
// i.e. "default") are never mixed into it.

// Fonts offered for the printed book: names as listed in Saal Design
// Software (its family name is `${name}Embedded`), each with its average
// character width measured in Chrome (see bookFonts.json).
export const BOOK_FONTS = JSON.parse(readFileSync(new URL("./bookFonts.json", import.meta.url), "utf8")).fonts;
export const DEFAULT_TITLE_FONT = "Architects Daughter";
export const DEFAULT_BODY_FONT = "Architects Daughter";

// CEWE books print with macOS system fonts on CEWE's printable list instead
// (ceweFonts.json, measured by tools/cewe_font_metrics.mjs); every Saal font
// has a closest CEWE counterpart, so a story's font choice carries over when
// switching vendor - in both directions.
export const CEWE_FONTS = JSON.parse(readFileSync(new URL("./ceweFonts.json", import.meta.url), "utf8")).fonts;
export const CEWE_FONT_FOR = {
  "Architects Daughter": "Chalkboard",
  Allison: "Apple Chancery",
  Allura: "Apple Chancery",
  Babylonica: "Apple Chancery",
  Explora: "Apple Chancery",
  "Great Vibes": "Apple Chancery",
  "Lavishly Yours": "Apple Chancery",
  Tangerine: "Apple Chancery",
  Waterfall: "Apple Chancery",
  Bainsley: "Brush Script MT",
  "Butterfly Kids": "Brush Script MT",
  "Grand Hotel": "Brush Script MT",
  Amarante: "Big Caslon",
  "Anonymous Pro": "Andale Mono",
  Bellota: "Gill Sans",
  "Brygada 1918": "Baskerville",
  Berenika: "Hoefler Text",
  Clara: "Didot",
  Coelacanth: "Cochin",
  Exo: "Futura",
};

export function fontInfo(name, vendor = "saal") {
  if (vendor === "cewe") {
    const cewe = (n) => CEWE_FONTS.find((f) => f.name === n);
    return cewe(name) || cewe(CEWE_FONT_FOR[name]) || cewe(CEWE_FONT_FOR[DEFAULT_TITLE_FONT]);
  }
  const saalName = BOOK_FONTS.some((f) => f.name === name)
    ? name
    : Object.keys(CEWE_FONT_FOR).find((k) => CEWE_FONT_FOR[k] === name);
  return BOOK_FONTS.find((f) => f.name === saalName) || BOOK_FONTS.find((f) => f.name === DEFAULT_TITLE_FONT);
}

export function resolveFonts(story, vendor = "saal") {
  return {
    title: fontInfo(story.bookTitleFont || DEFAULT_TITLE_FONT, vendor),
    body: fontInfo(story.bookBodyFont || DEFAULT_BODY_FONT, vendor),
  };
}

// Saal's text metrics: a TLF fontSize unit is 4.15 Saal units of em size
// (Saal's UI shows fontSize x 1.18 as "pt"), lines are 1.2 em apart, and
// paragraphs get no extra spacing. Glyph widths come from the OpenType fonts
// Saal itself renders with (bookFonts.json) - confirmed against a calibration
// import, where Saal's Architects Daughter measured 0.586 em per character
// and its font file says 0.587. (The ~44 mm inner margin Saal adds around
// every text element is compensated in saalSvg.js; frames here are the text
// area.)
export const SAAL_EM = 4.15;
export const SAAL_LINE = SAAL_EM * 1.2;

// Width of `text` in Saal units at `size`, from the font's advance table.
export function textWidth(text, size, font, bold = false) {
  const adv = bold && font.boldAdv ? font.boldAdv : font.adv;
  const avg = bold && font.boldAvg ? font.boldAvg : font.avg;
  let w = 0;
  for (const ch of text) w += adv[ch] ?? avg;
  return (w / 1000) * size * SAAL_EM;
}

const roleFont = (fonts, role) => (role === "title" || role === "quote" ? fonts.title : fonts.body);

// --- Content awareness ------------------------------------------------------
//
// Photos may carry `insights` from PhotoPrism (see photoInsights.js): face
// boxes (relative to the image), labels, capture time. Layouts use them to
// keep faces visible when a photo is cropped into a frame, to prefer
// face-free scenery as backgrounds, and to keep cards and titles off the
// faces in a background photo.

// Where a crop into a frame should center: the middle of all faces.
function focusOf(photo) {
  const faces = photo?.insights?.faces || [];
  if (!faces.length) return importanceCentroid(photo);
  const x0 = Math.min(...faces.map((f) => f.x));
  const y0 = Math.min(...faces.map((f) => f.y));
  const x1 = Math.max(...faces.map((f) => f.x + f.w));
  const y1 = Math.max(...faces.map((f) => f.y + f.h));
  // Faces sit in the upper part of a head-and-shoulders box; nudge down a bit.
  return { x: (x0 + x1) / 2, y: Math.min(1, (y0 + y1) / 2 + (y1 - y0) * 0.25) };
}

// Main-subject point for photos without faces: the importance-weighted
// centroid of the clearly important cells (subjects, salient highlights).
function importanceCentroid(photo) {
  const imp = photo?.insights?.importance;
  if (!imp) return null;
  const G = imp.grid;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  imp.cells.forEach((c, i) => {
    const v = c / 255;
    if (v < 0.3) return;
    sx += ((i % G) + 0.5) / G * v;
    sy += (Math.floor(i / G) + 0.5) / G * v;
    sw += v;
  });
  return sw > 0.5 ? { x: sx / sw, y: sy / sw } : null;
}

const image = (photo, frame, opts = {}) => ({
  kind: "image",
  photo,
  frame,
  background: false,
  shadow: false,
  rotation: 0,
  fit: "cover",
  focus: focusOf(photo),
  ...opts,
});

// Photo scaled to cover `frame`, positioned so `focus` (relative point in the
// photo) sits as close to the frame center as the crop allows. Shared with
// saalSvg.js so the exported crop is exactly the planned one.
export function placePhoto(frame, pxW, pxH, focus) {
  const s = Math.max(frame.w / pxW, frame.h / pxH);
  const w = pxW * s;
  const h = pxH * s;
  const fx = focus ? focus.x : 0.5;
  const fy = focus ? focus.y : 0.5;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return {
    x: clamp(frame.x + frame.w / 2 - fx * w, frame.x + frame.w - w, frame.x),
    y: clamp(frame.y + frame.h / 2 - fy * h, frame.y + frame.h - h, frame.y),
    w,
    h,
    s,
  };
}

// Photo scaled to fit *inside* `frame` with nothing cropped off, centered -
// for an image that's a legible graphic rather than a photo (a route map's
// title/track/elevation-profile composite), where a cover-crop could just
// as easily slice off the part that matters. Letterboxes onto the page's
// own background instead of covering the whole frame like placePhoto does.
export function placePhotoContain(frame, pxW, pxH) {
  const s = Math.min(frame.w / pxW, frame.h / pxH);
  const w = pxW * s;
  const h = pxH * s;
  return { x: frame.x + (frame.w - w) / 2, y: frame.y + (frame.h - h) / 2, w, h, s };
}

// What matters in a (background) image element, in spread coordinates: its
// importance grid (faces + bodies, detected subjects, saliency - see
// photoAnalysis.js) mapped through the photo's crop into the frame. Falls
// back to plain face boxes for photos without an importance grid.
function facesInSpread(photo, frame) {
  const p = placePhoto(frame, photo?.width || 3, photo?.height || 2, focusOf(photo));
  const imp = photo?.insights?.importance;
  const cells = [];
  if (imp) {
    const G = imp.grid;
    imp.cells.forEach((c, i) => {
      const v = c / 255;
      if (v < 0.04) return;
      const r = intersect(
        { x: p.x + ((i % G) / G) * p.w, y: p.y + (Math.floor(i / G) / G) * p.h, w: p.w / G, h: p.h / G },
        frame
      );
      if (r) cells.push({ ...r, v });
    });
  } else {
    for (const f of photo?.insights?.faces || []) {
      const r = intersect({ x: p.x + f.x * p.w, y: p.y + f.y * p.h, w: f.w * p.w, h: f.h * p.h }, frame);
      if (r) cells.push({ ...r, v: 1 });
    }
  }
  return cells;
}

function intersect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

// How much of what matters `boxes` would hide: the covered share of the
// importance, plus a smaller term for boxes crowding it (within ~15 mm) so
// cards keep some air around people instead of just missing them.
const HALO = 150;
function faceCost(cells, boxes) {
  if (!cells.length || !boxes.length) return 0;
  let total = 0;
  let covered = 0;
  let crowded = 0;
  for (const c0 of cells) {
    // Heads (importance 1) weigh four times: never trade a face for other
    // detail.
    const c = c0.v >= 0.99 ? { ...c0, v: 4 } : c0;
    const area = c.w * c.h;
    total += c.v * area;
    const halo = { x: c.x - HALO, y: c.y - HALO, w: c.w + 2 * HALO, h: c.h + 2 * HALO };
    const haloArea = halo.w * halo.h;
    for (const b of boxes) {
      const i = intersect(c, b);
      if (i) covered += c.v * i.w * i.h;
      const j = intersect(halo, b);
      if (j) crowded += c.v * area * ((j.w * j.h) / haloArea);
    }
  }
  return (covered + 0.3 * crowded) / total;
}

// Scenery reads well behind cards; faces don't (they get covered).
const SCENIC =
  /landscape|nature|mountain|beach|sea|ocean|lake|water|river|sky|sunset|sunrise|forest|field|snow|coast|shore|harbo|port|building|architecture|city|tower|bridge|church|castle|desert|island|hill|valley|park|garden|street|night|cloud|rock|boat|ship/;

export function backdropScore(photo, aspect) {
  const r = coverRetention(photoAspect(photo), aspect);
  let score = r;
  const ins = photo.insights;
  if (ins) {
    const faceArea = (ins.faces || []).reduce((a, f) => a + f.w * f.h, 0);
    if (ins.faceCount > 0) score -= 0.15 + Math.min(0.5, faceArea * 5);
    // People seen from behind / too small for a face count too.
    const people = (ins.objects || []).filter((o) => o.label === "person");
    if (people.length && !ins.faceCount) score -= 0.1 + Math.min(0.3, people.reduce((a, o) => a + o.w * o.h, 0) * 2);
    if (ins.labels.some((l) => SCENIC.test(l))) score += 0.2;
    if (ins.labels.includes("people") || ins.labels.includes("portrait")) score -= 0.1;
  }
  if (photo.featured) score += 0.1;
  // A low-res photo isn't disqualified outright, just scored down sharply -
  // it's fine in a small multi-photo grid frame, just not stretched across
  // a whole spread or page. See layoutEngine.js's resolutionFitness.
  score *= resolutionFitness(photo);
  return r < 0.5 ? -1 : score;
}

function pageBox(spread, side) {
  const P = spread.w / 2;
  return { x: side === "left" ? 0 : P, y: 0, w: P, h: spread.h };
}

function fullBox(spread) {
  return { x: 0, y: 0, w: spread.w, h: spread.h };
}

function inset(box, d) {
  return { x: box.x + d, y: box.y + d, w: box.w - 2 * d, h: box.h - 2 * d };
}

// cardLayout works in "page width = 100" units; map onto a real page.
function cardsOn(photos, page, variant, sizeFactor = 1) {
  if (!photos.length) return { frames: [], freeCorners: ["tl", "tr", "bl", "br"] };
  const { boxes, freeCorners } = cardLayout(photos, page.w / page.h, { variant, sizeFactor });
  const s = page.w / 100;
  return {
    frames: boxes.map((b) => ({ x: page.x + b.x * s, y: page.y + b.y * s, w: b.w * s, h: b.h * s })),
    freeCorners,
  };
}

function collageOn(photos, box, { gap, fill = 0.9, variant = 0 }) {
  return collage(photos, box, { gap, fillTolerance: fill, variant }).boxes;
}

// Stop title in a page corner, handwritten, white on photos / accent on paper.
export function titleElement(title, page, corner, ctx, { dark = false } = {}) {
  const size = 34 * ctx.typeScale * (ctx.textScale?.title || 1);
  const lineH = size * SAAL_LINE;
  const w = page.w * 0.5;
  const h = lineH * (estimateLines(title, w, size, ctx.fonts.title) + 0.3);
  const m = page.w * 0.07;
  const x = corner.includes("r") ? page.x + page.w - m - w : page.x + m;
  const y = corner.includes("b") ? page.y + page.h - m - h : page.y + m;
  return {
    kind: "text",
    frame: { x, y, w, h },
    paragraphs: [
      {
        text: title,
        role: "title",
        font: ctx.fonts.title,
        size,
        color: dark ? ctx.accentColor || "#333333" : "#ffffff",
        align: corner.includes("r") ? "right" : "left",
      },
    ],
  };
}

// Splits `photos` into a left and right group (in order) maximizing how
// well each page's collage fills its box.
function bestSplit(photos, leftBox, rightBox, opts) {
  let best = null;
  // At most 6 photos per page: beyond that the photos get too small to
  // print well, and the collage search grows exponentially.
  for (let k = Math.max(1, photos.length - 6); k <= Math.min(photos.length - 1, 6); k++) {
    const l = collage(photos.slice(0, k), leftBox, opts).coverage;
    const r = collage(photos.slice(k), rightBox, opts).coverage;
    const balance = 1 - Math.abs(k - photos.length / 2) / photos.length;
    const score = (l + r) / 2 + balance * 0.1;
    if (!best || score > best.score) best = { k, score, coverage: (l + r) / 2 };
  }
  return best;
}

function jitter(seed, i, amount) {
  const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return ((v - Math.floor(v)) * 2 - 1) * amount;
}

// The photo best suited as a background for `aspect`: good crop, ideally
// scenery without faces (featured photos get a small bonus).
export function chooseBackdrop(photos, aspect, minRetention = 0.55) {
  let best = -1;
  let bestScore = -Infinity;
  photos.forEach((p, i) => {
    if (coverRetention(photoAspect(p), aspect) < minRetention) return;
    const sc = backdropScore(p, aspect);
    if (sc > bestScore) {
      bestScore = sc;
      best = i;
    }
  });
  return best >= 0 ? best : pickBackdrop(photos, aspect);
}

// Among candidate card arrangements, the one hiding the least face area of
// `faces` (ties keep the earlier candidate, which callers order by the
// spread's variant so books still vary).
function leastFaceCost(candidates, faces) {
  let best = candidates[0];
  let bestCost = Infinity;
  for (const c of candidates) {
    const cost = faceCost(faces, c.boxes);
    if (cost < bestCost - 1e-6) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

// A title corner (from `corners`) that covers no face, if there is one.
function titleCorner(title, page, corners, ctx, faces) {
  const options = corners.length ? corners : ["tl", "tr", "bl", "br"];
  return options
    .map((corner) => ({ corner, cost: faceCost(faces, [titleElement(title, page, corner, ctx).frame]) }))
    .toSorted((a, b) => a.cost - b.cost)[0].corner;
}

// Background + cards: every split of the cards between the pages x every
// corner pattern per page (preferred order first, so books still vary); the
// arrangement hiding the least of what matters in the background wins.
function backdropCardsPlan(photos, spread, variant) {
  const bgIdx = chooseBackdrop(photos, spread.w / spread.h);
  const bg = photos[bgIdx];
  const bgFrame = fullBox(spread);
  const cells = facesInSpread(bg, bgFrame);
  const cards = photos.filter((_, i) => i !== bgIdx);
  const L = pageBox(spread, "left");
  const R = pageBox(spread, "right");
  const splits = [...new Set([Math.ceil(cards.length / 2), Math.floor(cards.length / 2)])];
  if (variant % 2) splits.reverse();
  const candidates = [];
  for (const leftCount of splits) {
    for (let dv = 0; dv < 4; dv++) {
      for (let dw = 0; dw < 4; dw++) {
        const left = cardsOn(cards.slice(0, leftCount), L, variant + dv, 0.95);
        const right = cardsOn(cards.slice(leftCount), R, variant + 1 + dw, 0.95);
        candidates.push({ leftCount, left, right, boxes: [...left.frames, ...right.frames] });
      }
    }
  }
  const pick = leastFaceCost(candidates, cells);
  return { bg, bgFrame, cells, cards, pick, L, R, cost: faceCost(cells, pick.boxes) };
}

// Two backgrounds: the two best page backgrounds (face-free scenery first),
// the remaining photos as cards, each page's arrangement chosen to hide the
// least of what matters in its background.
function pageBackdropsPlan(photos, spread, variant) {
  const pageAspect = spread.w / 2 / spread.h;
  const ranked = photos
    .map((p, i) => ({ i, score: coverRetention(photoAspect(p), pageAspect) >= 0.6 ? backdropScore(p, pageAspect) : -2 }))
    .toSorted((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((x) => x.i)
    .toSorted((a, b) => a - b);
  const bgs = ranked.map((i) => photos[i]);
  const rest = photos.filter((_, i) => !ranked.includes(i));
  const L = pageBox(spread, "left");
  const R = pageBox(spread, "right");
  const leftCells = facesInSpread(bgs[0], L);
  const rightCells = facesInSpread(bgs[1], R);
  // Which page gets the extra card matters too when their count is odd.
  let best = null;
  for (const leftCount of new Set([Math.ceil(rest.length / 2), Math.floor(rest.length / 2)])) {
    const pickFor = (cards, page, cells, v0) =>
      leastFaceCost(
        [0, 1, 2, 3].map((d) => {
          const c = cardsOn(cards, page, v0 + d, 0.9);
          return { ...c, boxes: c.frames };
        }),
        cells
      );
    const left = pickFor(rest.slice(0, leftCount), L, leftCells, variant);
    const right = pickFor(rest.slice(leftCount), R, rightCells, variant + 2);
    const cost = (faceCost(leftCells, left.frames) + faceCost(rightCells, right.frames)) / 2;
    if (!best || cost < best.cost - 1e-6) best = { leftCount, left, right, cost };
  }
  return { bgs, rest, leftCells, rightCells, L, R, ...best };
}

export const SPREAD_LAYOUTS = {
  // One photo across the whole spread, 2-4 prints floating on it.
  "backdrop-cards": {
    label: "Background + photo cards",
    photos: { min: 3, max: 5, ideal: 4 },
    fit(photos, spread) {
      const aspect = spread.w / spread.h;
      const plan = backdropCardsPlan(photos, spread, 0);
      const r = coverRetention(photoAspect(plan.bg), aspect);
      if (r < 0.55) return 0;
      // Scenery without faces makes the best backdrop; if even the best
      // card arrangement hides something important, another layout should
      // win for these photos.
      return Math.max(0.05, Math.min(1, backdropScore(plan.bg, aspect) + 0.3) - plan.cost * 1.2);
    },
    build(photos, spread, ctx) {
      const plan = backdropCardsPlan(photos, spread, ctx.variant);
      const { bg, bgFrame, cells, cards, pick, L, R } = plan;
      const elements = [
        image(bg, bgFrame, { background: true }),
        ...cards.slice(0, pick.leftCount).map((p, i) => image(p, pick.left.frames[i], { shadow: true })),
        ...cards.slice(pick.leftCount).map((p, i) => image(p, pick.right.frames[i], { shadow: true })),
      ];
      if (ctx.title) {
        const onLeft = pick.left.freeCorners.length > 0;
        const page = onLeft ? L : R;
        const corner = titleCorner(ctx.title, page, onLeft ? pick.left.freeCorners : pick.right.freeCorners, ctx, cells);
        elements.push(titleElement(ctx.title, page, corner, ctx));
      }
      return { elements };
    },
  },

  // Each page gets its own background photo with a print or two on it.
  "page-backdrops": {
    label: "Two backgrounds + cards",
    photos: { min: 2, max: 6, ideal: 4 },
    fit(photos, spread) {
      const pageAspect = spread.w / 2 / spread.h;
      const r = photos.map((p) => coverRetention(photoAspect(p), pageAspect)).toSorted((a, b) => b - a);
      if (r[1] < 0.6) return 0;
      const plan = pageBackdropsPlan(photos, spread, 0);
      return Math.max(0.05, Math.min(1, (r[0] + r[1]) / 2 + 0.2) - plan.cost * 1.2);
    },
    build(photos, spread, ctx) {
      const { bgs, rest, leftCount, left, right, leftCells, L, R } = pageBackdropsPlan(photos, spread, ctx.variant);
      // Page-sized photos are plain images: Saal allows one background per
      // spread (see saalSvg.js); `background` here only means "big".
      const elements = [
        image(bgs[0], L, { background: true }),
        image(bgs[1], R, { background: true }),
        ...rest.slice(0, leftCount).map((p, i) => image(p, left.frames[i], { shadow: true })),
        ...rest.slice(leftCount).map((p, i) => image(p, right.frames[i], { shadow: true })),
      ];
      if (ctx.title) elements.push(titleElement(ctx.title, L, titleCorner(ctx.title, L, left.freeCorners, ctx, leftCells), ctx));
      return { elements };
    },
  },

  // Aspect-true mosaic on each page, thin white gaps, running into the bleed.
  "page-mosaics": {
    label: "Mosaic on both pages",
    photos: { min: 4, max: 10, ideal: 6 },
    fit(photos, spread) {
      const L = pageBox(spread, "left");
      const R = pageBox(spread, "right");
      return bestSplit(photos, L, R, { gap: 25 }).coverage;
    },
    build(photos, spread, ctx) {
      const framed = ctx.variant % 2 === 1;
      const d = framed ? 170 : 0;
      const gap = framed ? 60 : 25;
      const band = ctx.title ? spread.h * 0.14 : 0;
      let L = inset(pageBox(spread, "left"), d);
      const R = inset(pageBox(spread, "right"), d);
      if (band) L = { ...L, y: L.y + band, h: L.h - band };
      const { k } = bestSplit(photos, L, R, { gap });
      const lf = collageOn(photos.slice(0, k), L, { gap, fill: framed ? 0.9 : 0.8, variant: ctx.variant });
      const rf = collageOn(photos.slice(k), R, { gap, fill: framed ? 0.9 : 0.8, variant: ctx.variant + 1 });
      const elements = [
        ...photos.slice(0, k).map((p, i) => image(p, lf[i], { shadow: framed })),
        ...photos.slice(k).map((p, i) => image(p, rf[i], { shadow: framed })),
      ];
      if (ctx.title) elements.push(titleElement(ctx.title, pageBox(spread, "left"), "tl", ctx, { dark: true }));
      return { elements, paper: "#ffffff" };
    },
  },

  // A full-bleed hero on one page, a small gallery on the other.
  "hero-page": {
    label: "Hero page + gallery",
    photos: { min: 3, max: 5, ideal: 4 },
    fit(photos, spread) {
      const pageAspect = spread.w / 2 / spread.h;
      const hero = pickBackdrop(photos, pageAspect);
      const r = coverRetention(photoAspect(photos[hero]), pageAspect);
      if (r < 0.62) return 0;
      const rest = photos.filter((_, i) => i !== hero);
      const cov = collage(rest, inset(pageBox(spread, "right"), 200), { gap: 70 }).coverage;
      return (r + cov) / 2 + 0.05;
    },
    build(photos, spread, ctx) {
      const pageAspect = spread.w / 2 / spread.h;
      const heroIdx = chooseBackdrop(photos, pageAspect, 0.62);
      const heroSide = ctx.variant % 2 ? "right" : "left";
      const galSide = heroSide === "left" ? "right" : "left";
      const band = ctx.title ? spread.h * 0.14 : 0;
      let gal = inset(pageBox(spread, galSide), 200);
      if (band) gal = { ...gal, y: gal.y + band, h: gal.h - band };
      const rest = photos.filter((_, i) => i !== heroIdx);
      const frames = collageOn(rest, gal, { gap: 70, fill: 0.92, variant: ctx.variant });
      const elements = [
        image(photos[heroIdx], pageBox(spread, heroSide), { background: true }),
        ...rest.map((p, i) => image(p, frames[i], { shadow: true })),
      ];
      if (ctx.title) elements.push(titleElement(ctx.title, pageBox(spread, galSide), "tl", ctx, { dark: true }));
      return { elements, paper: "#ffffff" };
    },
  },

  // Loose prints on white with lots of air.
  "white-scatter": {
    label: "Scattered prints on white",
    photos: { min: 2, max: 4, ideal: 3 },
    fit(photos, spread) {
      const L = inset(pageBox(spread, "left"), 320);
      const R = inset(pageBox(spread, "right"), 320);
      return Math.min(0.85, bestSplit(photos, L, R, { gap: 220 }).coverage + 0.1);
    },
    build(photos, spread, ctx) {
      const band = ctx.title ? spread.h * 0.12 : 0;
      let L = inset(pageBox(spread, "left"), 320);
      const R = inset(pageBox(spread, "right"), 320);
      if (band) L = { ...L, y: L.y + band, h: L.h - band };
      const { k } = bestSplit(photos, L, R, { gap: 220 });
      const lf = collageOn(photos.slice(0, k), L, { gap: 220, fill: 2, variant: ctx.variant });
      const rf = collageOn(photos.slice(k), R, { gap: 220, fill: 2, variant: ctx.variant + 1 });
      const seed = ctx.variant + 1;
      const move = (f, i) => ({ ...f, x: f.x + jitter(seed, i, 70), y: f.y + jitter(seed + 5, i, 70) });
      const elements = [
        ...photos.slice(0, k).map((p, i) => image(p, move(lf[i], i), { shadow: true })),
        ...photos.slice(k).map((p, i) => image(p, move(rf[i], i + 7), { shadow: true })),
      ];
      if (ctx.title) elements.push(titleElement(ctx.title, pageBox(spread, "left"), "tl", ctx, { dark: true }));
      return { elements, paper: "#ffffff" };
    },
  },

  // One photo across the whole spread - made for panoramas, but also the
  // fallback for a single leftover photo - with up to two prints.
  panorama: {
    label: "Full-spread photo",
    photos: { min: 1, max: 3, ideal: 1 },
    fit(photos, spread) {
      // Widest *and* not too low-res, weighted together - a low-res photo
      // otherwise wins this full-spread slot purely for having a panoramic
      // aspect ratio, then prints visibly soft blown up across two pages.
      const panoramaFit = (p) => photoAspect(p) * resolutionFitness(p);
      const widest = photos.reduce((a, p) => (panoramaFit(p) > panoramaFit(a) ? p : a), photos[0]);
      const r = coverRetention(photoAspect(widest), spread.w / spread.h);
      return (photoAspect(widest) >= 1.75 ? Math.min(1.2, r + 0.35) : r * 0.7) * resolutionFitness(widest);
    },
    build(photos, spread, ctx) {
      const panoramaFit = (p) => photoAspect(p) * resolutionFitness(p);
      const bgIdx = photos.reduce((a, p, i) => (panoramaFit(p) > panoramaFit(photos[a]) ? i : a), 0);
      const cards = photos.filter((_, i) => i !== bgIdx);
      const R = pageBox(spread, "right");
      const L = pageBox(spread, "left");
      const faces = facesInSpread(photos[bgIdx], fullBox(spread));
      const candidates = [];
      for (let a = 0; a < 4; a++) {
        for (let b = 0; b < 4; b++) {
          const lc = cardsOn(cards.slice(0, 1), L, 3 + a, 0.75);
          const rc = cardsOn(cards.slice(1), R, b, 0.75);
          candidates.push({ lc, rc, boxes: [...lc.frames, ...rc.frames] });
        }
      }
      const { lc, rc } = leastFaceCost(candidates, faces);
      const elements = [
        image(photos[bgIdx], fullBox(spread), { background: true }),
        ...cards.slice(0, 1).map((p, i) => image(p, lc.frames[i], { shadow: true })),
        ...cards.slice(1).map((p, i) => image(p, rc.frames[i], { shadow: true })),
      ];
      if (ctx.title) elements.push(titleElement(ctx.title, L, titleCorner(ctx.title, L, lc.freeCorners, ctx, faces), ctx));
      return { elements };
    },
  },

  // --- "Anne" family: dense photo grids, white paper, no shadows. Geometry
  // in anneLayouts.js; only the "anne" pack uses these. ---

  "anne-grid": {
    family: "anne",
    label: "Anne: photo grid",
    photos: { min: 1, max: 22, ideal: 9 },
    fit(photos, spread) {
      const plan = planAnneGrid(photos, spread);
      return plan ? Math.max(0.05, 1 - plan.cost) : 0;
    },
    build(photos, spread, ctx) {
      const capSize = anneCaptionSize(ctx);
      const capH = ctx.title ? captionHeight(capSize) : 0;
      const plan = planAnneGrid(photos, spread, { variant: ctx.variant, captionH: capH }) || planAnneGrid(photos, spread, { variant: ctx.variant });
      const elements = photos.map((p, i) => image(p, plan.frames[i]));
      if (ctx.title && plan.caption) elements.push(anneCaption(ctx.title, plan.caption, capSize, ctx));
      return { elements, paper: "#ffffff" };
    },
  },

  "anne-tall-grid": {
    family: "anne",
    label: "Anne: tall photo + grid",
    photos: { min: 5, max: 14, ideal: 8 },
    fit(photos, spread) {
      const plan = planAnneTallGrid(photos, spread);
      return plan ? Math.max(0.05, 1 - plan.cost) : 0;
    },
    build(photos, spread, ctx) {
      const capSize = anneCaptionSize(ctx);
      const capH = ctx.title ? captionHeight(capSize) : 0;
      const plan =
        (ctx.sideText && planAnneTallGrid(photos, spread, { variant: ctx.variant, captionH: capH, textBox: true })) ||
        planAnneTallGrid(photos, spread, { variant: ctx.variant, captionH: capH }) ||
        planAnneTallGrid(photos, spread, { variant: ctx.variant });
      // Pinned by hand on photos with no portrait among them: fall back to the
      // plain grid instead of failing the whole book.
      if (!plan) return SPREAD_LAYOUTS["anne-grid"].build(photos, spread, ctx);
      const elements = [
        image(photos[plan.tallIdx], plan.tallFrame),
        ...plan.stripPhotos.map((p, i) => image(p, plan.stripFrames[i])),
        ...plan.gridPhotos.map((p, i) => image(p, plan.gridFrames[i])),
      ];
      if (ctx.title && plan.caption) elements.push(anneCaption(ctx.title, plan.caption, capSize, ctx));
      if (ctx.sideText && plan.textFrame) elements.push(...tilesToText([{ frame: plan.textFrame, photo: tilePlaceholder(ctx.sideText) }], ctx));
      return { elements, paper: "#ffffff" };
    },
  },
};

const anneCaptionSize = (ctx) => 44 * ctx.typeScale * (ctx.textScale?.title || 1);

// A short centered caption (Anne's books carry one small handwritten line per
// spread), in the book's title font.
function anneCaption(title, frame, size, ctx) {
  return {
    kind: "text",
    frame,
    paragraphs: [
      { text: title, role: "title", font: ctx.fonts.title, size, color: ctx.accentColor || "#333333", align: "center" },
    ],
  };
}

// --- Sub-headings ---------------------------------------------------------
//
// A short heading line (e.g. "Day 2 - 14 April") on a photo spread: above the
// photos (placement "top"), at the foot of the spread ("bottom"), or between
// two rows of photos ("between", on a page where a row boundary exists - else
// it moves to the top). Each line takes a strip off the spread; the template
// is built into the remaining height (layoutWithLines) so photos never run
// under the text.

const subheadingSize = (ctx) => 26 * ctx.typeScale * (ctx.textScale?.title || 1);
const lineRowH = (ctx) => subheadingSize(ctx) * SAAL_LINE * 1.5;
// Space kept clear above/below a line at the paper edge, so it doesn't sit
// in the trim zone: about the page margin of the photo grids.
const edgePad = (spread) => spread.h * 0.035;

function lineElements(items, ctx, { x, w, y }) {
  const size = subheadingSize(ctx);
  const rowH = lineRowH(ctx);
  return items.map((h, i) => ({
    kind: "text",
    frame: { x, y: y + i * rowH, w, h: rowH * 0.95 },
    paragraphs: [
      {
        text: h.subtitle ? `${h.title} \u00b7 ${h.subtitle}` : h.title,
        role: "title",
        font: ctx.fonts.title,
        size,
        color: ctx.accentColor || "#333333",
        align: "left",
      },
    ],
  }));
}

// Row boundaries of one page: y where a new row of frames starts and no frame
// crosses, with how many photos (reading order: left page, then right) come
// before it.
function rowBoundaries(elements, page, spreadW) {
  const half = spreadW / 2;
  const onPage = (el, p) => (el.frame.x + el.frame.w / 2 < half) === (p === "left");
  const images = elements.filter((el) => el.kind === "image" && el.frame);
  const frames = images.filter((el) => onPage(el, page)).map((el) => el.frame);
  const before = page === "right" ? images.filter((el) => onPage(el, "left")).length : 0;
  const tops = [...new Set(frames.map((f) => Math.round(f.y)))].toSorted((a, b) => a - b).slice(1);
  return tops
    .filter((t) => !frames.some((f) => f.y < t - 2 && f.y + f.h > t + 2))
    .map((t) => ({ page, y: t, photosBefore: before + frames.filter((f) => f.y < t - 2).length }));
}

// Builds a template with sub-heading lines. `build(spreadSize)` -> { elements,
// paper }; `lines` = [{ title, subtitle, after }] where `after` is how many of
// the spread's `count` photos come before the line: 0 = above the photos,
// `count` = at the foot of the spread, otherwise between the two rows of
// photos nearest to that point (a spread with no free row boundary puts it at
// the top).
export function layoutWithLines(build, spread, ctx, lines, count = 0) {
  if (!lines.length) return build(spread);
  const rowH = lineRowH(ctx);
  const pad = edgePad(spread);
  let top = lines.filter((l) => !(l.after > 0) || count <= 0);
  const bottom = lines.filter((l) => l.after > 0 && l.after >= count && count > 0);
  const between = lines.filter((l) => l.after > 0 && l.after < count);
  const bandOf = (n, padded) => (n ? n * rowH + (padded ? pad : 0) : 0);

  const attempt = (topItems, betweenItems) => {
    const bandTop = bandOf(topItems.length, true);
    const bandBottom = bandOf(bottom.length, true);
    const bandBetween = bandOf(betweenItems.length, false);
    const built = build({ ...spread, h: spread.h - bandTop - bandBottom - bandBetween });
    let elements = built.elements.map((el) => (el.frame ? { ...el, frame: { ...el.frame, y: el.frame.y + bandTop } } : el));
    let boundary = null;
    if (betweenItems.length) {
      const want = betweenItems[0].after;
      const cands = ["left", "right"].flatMap((page) => rowBoundaries(built.elements, page, spread.w));
      if (!cands.length) return null;
      const best = cands.toSorted((a, b) => Math.abs(a.photosBefore - want) - Math.abs(b.photosBefore - want))[0];
      boundary = { page: best.page, y: best.y + bandTop };
      const half = spread.w / 2;
      elements = elements.map((el) => {
        if (!el.frame || el.frame.y < boundary.y - 2) return el;
        const onPage = (el.frame.x + el.frame.w / 2 < half) === (boundary.page === "left");
        return onPage ? { ...el, frame: { ...el.frame, y: el.frame.y + bandBetween } } : el;
      });
    }
    const x = spread.w * 0.022;
    const half = spread.w / 2;
    const extra = [
      ...lineElements(topItems, ctx, { x, w: spread.w - 2 * x, y: pad }),
      ...lineElements(bottom, ctx, { x, w: spread.w - 2 * x, y: spread.h - bandBottom }),
      ...(boundary
        ? lineElements(betweenItems, ctx, {
            x: boundary.page === "left" ? x : half + x,
            w: half - 2 * x,
            y: boundary.y,
          })
        : []),
    ];
    return { elements: [...elements, ...extra], paper: built.paper };
  };
  return attempt(top, between) || attempt([...top, ...between], []);
}

// Tile variant (Anne grids): the heading is a square cell inside the photo
// grid, the photos flow around it. It goes through the grid planner as a
// square pseudo-photo and is turned into a text element afterwards.
// `item.wide` makes it a rectangle (a wide text box) instead of a square.
export const tilePlaceholder = (item) => ({ __tile: item, width: item.wide ? 3.2 : 1, height: 1 });

export function tilesToText(elements, ctx) {
  return elements.map((el) => {
    const item = el.photo?.__tile;
    if (!item) return el;
    const { frame } = el;
    const pad = Math.min(frame.w, frame.h) * 0.08;
    const inner = { x: frame.x + pad, y: frame.y + pad, w: frame.w - 2 * pad, h: frame.h - 2 * pad };
    const ts = ctx.typeScale;
    const tt = ts * (ctx.textScale?.title || 1);
    const tb = ts * (ctx.textScale?.body || 1);
    const accent = ctx.accentColor || "#5c7a89";
    // Title and subtitle shrink together until both fit the square (the
    // subtitle follows the title size, not the body text size).
    const measure = (k) => {
      const tSize = 34 * tt * k;
      const sSize = Math.max(11 * tb, 17 * tt) * k;
      const tH = estimateLines(item.title, inner.w, tSize, ctx.fonts.title) * tSize * SAAL_LINE;
      const sH = item.subtitle ? estimateLines(item.subtitle, inner.w, sSize, ctx.fonts.body) * sSize * SAAL_LINE : 0;
      return { tSize, sSize, h: (tH + sH) * 1.1 + tSize * SAAL_LINE * 0.35 };
    };
    let k = 1.2;
    let m = measure(k);
    while (k > 0.3 && m.h > inner.h) {
      k -= 0.05;
      m = measure(k);
    }
    const block = {
      kind: "text",
      frame: { ...inner, y: inner.y + Math.max(0, (inner.h - m.h) / 2), h: Math.min(inner.h, m.h) },
      paragraphs: [
        { text: item.title, role: "title", font: ctx.fonts.title, size: m.tSize, color: accent, align: item.wide ? "left" : "center" },
        ...(item.subtitle
          ? [{ text: item.subtitle, role: "subtitle", font: ctx.fonts.body, size: m.sSize, color: "#2b2b2b", align: item.wide ? "left" : "center" }]
          : []),
      ],
    };
    return block;
  });
}

// --- Single pages ----------------------------------------------------------
//
// ctx.pageStyle (pageStyles.js) says how the book's style fills one page.

// `photos` arranged in `box`, with the style's print look.
function pagePhotos(photos, box, ctx, variant = ctx.variant) {
  if (!photos.length) return [];
  const frames = ctx.pageStyle.frames(photos, box, variant);
  return photos.map((p, i) => image(p, frames[i], ctx.pageStyle.shadow ? { shadow: true } : {}));
}

const pageTitleSize = (ctx) => ctx.pageStyle.titleSize * ctx.typeScale * (ctx.textScale?.title || 1);

// A page of photos with an optional heading caption at its foot, and optional
// sub-heading lines at its top.
function photoPage(spread, side, ctx, { photos, title = null, headings = [] }) {
  if (ctx.pageStyle.bleed && photos.length && photos.length <= 4) return bleedPage(spread, side, ctx, { photos, title, headings });
  const box = ctx.pageStyle.box(spread, side);
  const size = pageTitleSize(ctx);
  const capH = title ? captionHeight(size) : 0;
  const top = headings.length * lineRowH(ctx);
  const grid = { ...box, y: box.y + top, h: box.h - top - (capH ? capH + ctx.pageStyle.gap : 0) };
  return [
    ...lineElements(headings, ctx, { x: box.x, w: box.w, y: box.y }),
    ...pagePhotos(photos, grid, ctx),
    ...(title ? [pageTitle(title, { ...box, y: box.y + box.h - capH, h: capH }, size, ctx.pageStyle.titleAlign, ctx)] : []),
  ];
}

// One photo over the whole page, the others as prints on it. The title sits in
// a free corner; with sub-headings, title and sub-headings share a dark band
// along the top so they stay readable on any photo.
function bleedPage(spread, side, ctx, { photos, title, headings }) {
  const page = pageBox(spread, side);
  const bgIdx = chooseBackdrop(photos, page.w / page.h, 0.6);
  const bg = photos[bgIdx];
  const cards = photos.filter((_, i) => i !== bgIdx);
  const faces = facesInSpread(bg, page);
  const m = page.w * 0.07;
  const size = pageTitleSize(ctx);
  const titleH = title && headings.length ? estimateLines(title, page.w - 2 * m, size, ctx.fonts.title) * size * SAAL_LINE : 0;
  const bandH = headings.length ? titleH + headings.length * lineRowH(ctx) + m : 0;
  const area = { ...page, y: page.y + bandH, h: page.h - bandH };
  const pick = leastFaceCost(
    [0, 1, 2, 3].map((d) => {
      const c = cardsOn(cards, area, ctx.variant + d, 0.9);
      return { ...c, boxes: c.frames };
    }),
    faces
  );
  const elements = [
    image(bg, page, { background: true }),
    ...cards.map((p, i) => image(p, pick.frames[i], { shadow: true })),
  ];
  if (bandH) {
    elements.push({ kind: "panel", frame: { ...page, h: bandH }, color: "#101018", opacity: 0.5 });
    const x = page.x + m;
    const w = page.w - 2 * m;
    if (title) elements.push(pageTitle(title, { x, y: page.y + m / 2, w, h: titleH }, size, "left", ctx, "#ffffff"));
    elements.push(
      ...lineElements(headings, ctx, { x, w, y: page.y + m / 2 + titleH }).map((el) => ({
        ...el,
        paragraphs: el.paragraphs.map((p) => ({ ...p, color: "#ffffff" })),
      }))
    );
  } else if (title) {
    elements.push(titleElement(title, page, titleCorner(title, page, pick.freeCorners, ctx, faces), ctx));
  }
  return elements;
}

function pageTitle(title, frame, size, align, ctx, color = ctx.accentColor || "#333333") {
  return {
    kind: "text",
    frame,
    paragraphs: [{ text: title, role: "title", font: ctx.fonts.title, size, color, align }],
  };
}

// A double page with a sub-heading square among its photos, for the styles
// whose templates have no grid to put it in. `cells` = photos plus the square's
// placeholder (turned into text afterwards, see tilesToText). Full-page photo
// styles keep one photo over a whole page with the rest, square included, on
// the other; the others arrange both pages like their single pages.
export function headingSquareSpread(cells, spread, ctx) {
  const band = ctx.title ? spread.h * 0.14 : 0;
  const below = (box) => (band ? { ...box, y: box.y + band, h: box.h - band } : box);
  const title = (side) => (ctx.title ? [titleElement(ctx.title, pageBox(spread, side), "tl", ctx, { dark: true })] : []);

  if (ctx.pageStyle.bleed && cells.length <= 7) {
    const photos = cells.filter((c) => !c.__tile);
    const hero = photos[chooseBackdrop(photos, spread.w / 2 / spread.h, 0.62)];
    const heroSide = ctx.variant % 2 ? "right" : "left";
    const side = heroSide === "left" ? "right" : "left";
    const rest = cells.filter((c) => c !== hero);
    const frames = collageOn(rest, below(inset(pageBox(spread, side), 200)), { gap: 70, fill: 0.92, variant: ctx.variant });
    return {
      elements: [
        image(hero, pageBox(spread, heroSide), { background: true }),
        ...rest.map((p, i) => image(p, frames[i], { shadow: true })),
        ...title(side),
      ],
      paper: "#ffffff",
    };
  }
  const k = Math.ceil(cells.length / 2);
  return {
    elements: [
      ...pagePhotos(cells.slice(0, k), below(ctx.pageStyle.box(spread, "left")), ctx),
      ...pagePhotos(cells.slice(k), ctx.pageStyle.box(spread, "right"), ctx, ctx.variant + 1),
      ...title("left"),
    ],
    paper: "#ffffff",
  };
}

// A double page with a text box beside a tall photo, for the styles without
// Anne's tall-photo grid: the most upright photo shares a page with the box,
// the other photos fill the facing page the style's usual way. Needs a
// portrait photo among `photos`.
function tallPageGeometry(tall, spread, ctx) {
  const side = ctx.variant % 2 ? "right" : "left";
  const other = side === "left" ? "right" : "left";
  const page = pageBox(spread, side);
  const { bleed } = ctx.pageStyle;
  // Full-page styles run the tall photo off the page's outer edge; the others
  // keep it inside their margins, like their prints.
  const area = bleed ? page : ctx.pageStyle.box(spread, side);
  const photoW = area.w * (bleed ? 0.62 : 0.56);
  const photoH = bleed ? area.h : Math.min(area.h, photoW / Math.max(0.6, photoAspect(tall)));
  const photoFrame = {
    x: side === "left" ? area.x : area.x + area.w - photoW,
    y: area.y + (area.h - photoH) / 2,
    w: photoW,
    h: photoH,
  };
  const pad = page.w * 0.04;
  const textX = side === "left" ? photoFrame.x + photoW + pad : area.x + (bleed ? pad : 0);
  const textFrame = { x: textX, y: area.y + area.h * 0.2, w: area.w - photoW - (bleed ? 2 * pad : pad), h: area.h * 0.6 };
  return { side, other, area, photoFrame, pad, textFrame };
}

export function textBesideSpread(photos, spread, ctx) {
  const tallIdx = pickTallPhoto(photos);
  const tall = photos[tallIdx];
  const rest = photos.filter((_, i) => i !== tallIdx);
  const { other, area, photoFrame, pad, textFrame } = tallPageGeometry(tall, spread, ctx);
  const { bleed, shadow } = ctx.pageStyle;
  const elements = [
    image(tall, photoFrame, !bleed && shadow ? { shadow: true } : {}),
    ...tilesToText([{ frame: textFrame, photo: tilePlaceholder(ctx.sideText) }], ctx),
    ...photoPage(spread, other, ctx, { photos: rest }),
  ];
  if (ctx.title) {
    const frame = { x: textFrame.x, y: area.y + (bleed ? pad * 2 : 0), w: textFrame.w, h: area.h * 0.15 };
    elements.push(pageTitle(ctx.title, frame, pageTitleSize(ctx) * 0.9, "center", ctx));
  }
  return { elements, paper: "#ffffff" };
}

// --- Compact info card -----------------------------------------------------
//
// The full info card (infoCardSpread) takes a whole double page and leaves
// most of the text page white. The compact one is one page - a photo over
// two thirds of it, the place name and at most two sentences of the summary
// below - and sits next to a page of the stop's own photos (the spread that
// "hosts" it, see bookPlanner.js), so no double page is spent on it.

// The first one or two sentences of `text`, at most ~`max` characters.
export function summaryExcerpt(text, max = 240) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  // A period after a short number ("im 12. Jahrhundert") or a common
  // abbreviation doesn't end a sentence.
  const notAnEnd = /(?:^|[\s(])(?:\d{1,2}|\p{L}|ca|bzw|usw|etc|Nr|St|Dr|Mt|ff)\.\s*$/u;
  const sentences = [];
  for (const part of clean.match(/[^.!?…]+(?:[.!?…]+|$)/g) || [clean]) {
    if (sentences.length && notAnEnd.test(sentences.at(-1))) sentences[sentences.length - 1] += part;
    else sentences.push(part);
  }
  let out = sentences[0].trim();
  if (sentences[1] && (out + " " + sentences[1].trim()).length <= max) out += " " + sentences[1].trim();
  if (out.length > max) out = out.slice(0, out.lastIndexOf(" ", max) > 0 ? out.lastIndexOf(" ", max) : max).trim() + "…";
  return out;
}

// The compact card with a portrait photo beside its text (card.bookCardStyle
// 'tall-left' / 'tall-right' = which side of its page the photo is on), like
// the tall-photo chapter opener. null when the text does not fit the strip.
function tallPageElements(spread, side, ctx, { photoLeft, hero, title, narrative, pullQuote = null }) {
  const box = ctx.pageStyle.box(spread, side);
  const page = pageBox(spread, side);
  const { bleed, shadow } = ctx.pageStyle;
  if (ctx.pageStyle.edgeToEdge) {
    // Anne: the tall photo runs from the top edge to the bottom edge of the
    // page, flush with the page edge on its side, like the chapter opener's.
    const photoW = Math.min(page.w * 0.62, Math.max(page.w * 0.3, page.h * clampAspect(photoAspect(hero))));
    const photoFrame = { x: photoLeft ? page.x : page.x + page.w - photoW, y: page.y, w: photoW, h: page.h };
    const x0 = photoLeft ? photoFrame.x + photoW + ANNE_GAP : page.x + ANNE_MARGIN;
    const x1 = photoLeft ? page.x + page.w - ANNE_MARGIN : photoFrame.x - ANNE_GAP;
    const strip = { x: x0, y: page.y + ANNE_MARGIN, w: x1 - x0, h: page.h - 2 * ANNE_MARGIN };
    if (strip.w < page.w * 0.22) return null;
    const text = tallOpenerText(strip, ctx, { title, narrative, pullQuote }, 36);
    return text ? [image(hero, photoFrame), ...text] : null;
  }
  // Only the page's outer edge may bleed; towards the fold the photo keeps its margin.
  const edgeBleed = bleed && photoLeft === (side === "left");
  // A tall photo over the whole page height, like the tall-photo chapter opener
  // (its width follows the photo's shape, but never takes more than half the page).
  const photoH = edgeBleed ? page.h : box.h;
  const photoW = Math.min((edgeBleed ? page.w : box.w) * 0.5, photoH * Math.min(0.7, Math.max(0.5, photoAspect(hero))));
  const photoFrame = edgeBleed
    ? { x: photoLeft ? page.x : page.x + page.w - photoW, y: page.y, w: photoW, h: photoH }
    : { x: photoLeft ? box.x : box.x + box.w - photoW, y: box.y, w: photoW, h: photoH };
  const pad = page.w * 0.04;
  const x0 = photoLeft ? photoFrame.x + photoW + pad : box.x;
  const x1 = photoLeft ? box.x + box.w : photoFrame.x - pad;
  const strip = { x: x0, y: edgeBleed ? page.y + pad : box.y, w: x1 - x0, h: edgeBleed ? page.h - 2 * pad : photoH };
  const text = tallOpenerText(strip, ctx, { title, narrative, pullQuote }, 36);
  if (!text) return null;
  return [image(hero, photoFrame, edgeBleed ? {} : shadow ? { shadow: true } : {}), ...text];
}

function tallCardElements(spread, side, ctx, { card, hero }) {
  return tallPageElements(spread, side, ctx, {
    photoLeft: card.bookCardStyle === "tall-left",
    hero,
    title: card.placeName,
    narrative: summaryExcerpt(card.summary) || String(card.subtitle || ""),
  });
}

export function compactInfoCardElements(spread, side, ctx, { card, hero }) {
  if (hero && (card.bookCardStyle === "tall-left" || card.bookCardStyle === "tall-right")) {
    const tall = tallCardElements(spread, side, ctx, { card, hero });
    if (tall) return tall;
  }
  const box = ctx.pageStyle.box(spread, side);
  const ts = ctx.typeScale;
  const accent = ctx.accentColor || "#5c7a89";
  const ink = "#2b2b2b";
  const { bleed, gap, shadow } = ctx.pageStyle;
  const page = pageBox(spread, side);
  const photoFrame = bleed ? { ...page, h: page.h * 0.66 } : { x: box.x, y: box.y, w: box.w, h: box.h * 0.64 };
  const textTop = photoFrame.y + photoFrame.h + gap;
  const textH = box.y + box.h - textTop;
  const body = summaryExcerpt(card.summary) || String(card.subtitle || "");
  const height = (t, size, font) => estimateLines(t, box.w, size, font) * size * SAAL_LINE;

  const layout = (k) => {
    const tt = ts * (ctx.textScale?.title || 1) * k;
    const tb = ts * (ctx.textScale?.body || 1) * k;
    const titleSize = 30 * tt;
    const bodySize = 11 * tb;
    const slack = bodySize * SAAL_LINE * 0.5;
    const titleH = height(card.placeName, titleSize, ctx.fonts.title);
    const bodyH = body ? height(body, bodySize, ctx.fonts.body) : 0;
    const gap = bodySize * SAAL_LINE * 0.5;
    const els = [
      {
        kind: "text",
        frame: { x: box.x, y: textTop, w: box.w, h: titleH + slack },
        paragraphs: [{ text: card.placeName, role: "title", font: ctx.fonts.title, size: titleSize, color: accent, align: "left" }],
      },
    ];
    if (body) {
      els.push({
        kind: "text",
        frame: { x: box.x, y: textTop + titleH + gap, w: box.w, h: bodyH + slack },
        paragraphs: [{ text: body, role: "body", font: ctx.fonts.body, size: bodySize, color: ink, align: "left" }],
      });
    }
    return { els, height: titleH + (body ? gap + bodyH : 0) };
  };

  let k = 1.3;
  let result = layout(k);
  while (k > 0.55 && result.height > textH) {
    k -= 0.05;
    result = layout(k);
  }
  const elements = [];
  if (hero) elements.push(image(hero, photoFrame, bleed ? { background: true } : shadow ? { shadow: true } : {}));
  elements.push(...result.els);
  return elements;
}

// A spread: the compact card on `side`, `photos` on the other page.
// `title` (the stop heading, when this spread opens a stop without a chapter
// page) goes as a caption under the photos.
export function infoCardHostSpread(spread, ctx, { card, hero, photos, side, title = null }) {
  const other = side === "left" ? "right" : "left";
  return {
    elements: [...compactInfoCardElements(spread, side, ctx, { card, hero }), ...photoPage(spread, other, ctx, { photos, title })],
    paper: "#ffffff",
  };
}

export const COMPACT_CARD_MAX_PHOTOS = ANNE_MAX_PER_PAGE;

// --- A section starting on the right-hand page ----------------------------
//
// One spread shared by two sections: the last photos of the previous one on
// the left page, the opening of the next one on the right - its heading over
// its photos, or (with a story text) a photo over the heading and text.

// The text block of such an opening page, or null when the story is too long
// to fit one page (the section then gets its usual full chapter spread).
function openerText(spread, ctx, { title, narrative, pullQuote }) {
  const box = ctx.pageStyle.box(spread, "right");
  // Full-page photo styles put the text on a panel like the chapter spread's.
  const page = pageBox(spread, "right");
  const frame = ctx.pageStyle.bleed
    ? { x: page.x + page.w * 0.1 + PANEL_PAD, y: page.y, w: page.w * 0.8 - 2 * PANEL_PAD, h: page.h * 0.7 }
    : { ...box, h: box.h * 0.65 };
  const block = textBlock(
    frame,
    {
      title,
      body: splitParagraphs(narrative),
      quote: pullQuote,
      color: "#2b2b2b",
      accent: ctx.accentColor,
      typeScale: ctx.typeScale,
      fonts: ctx.fonts,
      textScale: ctx.textScale,
    }
  );
  return block.estimatedHeight <= block.frame.h ? block : null;
}

const PANEL_PAD = 130;

export const openerTextFits = (spread, ctx, text) => Boolean(openerText(spread, ctx, text));

// The opening page with a story text in a full-page photo style: the photo
// over the whole page, text (and sub-headings) on a translucent panel placed
// where it hides the fewest faces.
function bleedOpener(spread, ctx, right) {
  const page = pageBox(spread, "right");
  const block = openerText(spread, ctx, right);
  const textH = block.estimatedHeight;
  const panelH = textH + right.headings.length * lineRowH(ctx) + 2 * PANEL_PAD;
  const faces = right.hero ? facesInSpread(right.hero, page) : [];
  const candidates = [0.9, 0.5, 0.1].map((pos) => {
    const y = page.y + Math.max(page.h * 0.04, (page.h - panelH) * pos);
    const panel = { x: page.x + page.w * 0.1, y, w: page.w * 0.8, h: panelH };
    return { panel, boxes: [panel] };
  });
  const { panel } = leastFaceCost(candidates, faces);
  const textY = panel.y + PANEL_PAD;
  return [
    ...(right.hero ? [image(right.hero, page, { background: true })] : []),
    { kind: "panel", frame: panel, color: "#ffffff", opacity: right.hero ? 0.82 : 0 },
    { ...block, frame: { ...block.frame, y: textY, h: textH } },
    ...lineElements(right.headings, ctx, { x: block.frame.x, w: block.frame.w, y: textY + textH }),
  ];
}

// `left` = { photos, title, headings }, `right` = { photos, title, headings,
// narrative, pullQuote, hero }; `headings` = sub-headings [{ title, subtitle }].
// The right page of a section that opens on it: a story text (with one photo
// above it), or the title over a photo grid.
function rightPageOpener(spread, ctx, right) {
  const elements = [];
  const { gap, shadow } = ctx.pageStyle;
  const rowH = lineRowH(ctx);
  const box = ctx.pageStyle.box(spread, "right");
  const hasText = right.narrative || right.pullQuote;
  if (ctx.pageStyle.bleed && hasText) {
    elements.push(...bleedOpener(spread, ctx, right));
  } else if (ctx.pageStyle.bleed && right.photos.length) {
    elements.push(...photoPage(spread, "right", ctx, right));
  } else if (hasText) {
    const block = openerText(spread, ctx, right);
    const textH = block.estimatedHeight;
    const photoH = box.h - textH - right.headings.length * rowH - gap;
    if (right.hero) elements.push(image(right.hero, { ...box, h: photoH }, shadow ? { shadow: true } : {}));
    const textY = right.hero ? box.y + photoH + gap : box.y;
    elements.push({ ...block, frame: { ...box, y: textY, h: textH } });
    elements.push(...lineElements(right.headings, ctx, { x: box.x, w: box.w, y: textY + textH }));
  } else {
    const size = pageTitleSize(ctx);
    const titleH = estimateLines(right.title, box.w, size, ctx.fonts.title) * size * SAAL_LINE * 1.15;
    elements.push(pageTitle(right.title, { ...box, h: titleH }, size, "left", ctx));
    elements.push(...lineElements(right.headings, ctx, { x: box.x, w: box.w, y: box.y + titleH }));
    const top = titleH + right.headings.length * rowH + gap * 0.5;
    elements.push(...pagePhotos(right.photos, { ...box, y: box.y + top, h: box.h - top }, ctx, 0));
  }
  return elements;
}

export function sharedSpread(spread, ctx, { left, right }) {
  const elements = [...photoPage(spread, "left", ctx, left), ...rightPageOpener(spread, ctx, right)];
  return { elements: [...elements, ...elements.flatMap((el) => captionOverlaysFor(el, ctx))], paper: "#ffffff" };
}

function tallFirstPageElements(spread, ctx, right) {
  if (!right.narrative && !right.pullQuote) return null;
  return tallPageElements(spread, "right", ctx, {
    photoLeft: false,
    hero: right.hero,
    title: right.title,
    narrative: right.narrative,
    pullQuote: right.pullQuote,
  });
}

// Does the tall page 1 work for this photo and text? (Planner check.)
export function tallFirstPageFits(spread, ctx, right) {
  return !!right.hero && photoAspect(right.hero) < 0.9 && !!tallFirstPageElements(spread, ctx, right);
}

// Page 1 of a glued book (CEWE): a single right-hand page next to the inside
// of the cover, which cannot be designed. Same canvas as a spread with the
// left half empty, so it exports like one.
// With `tall` (story.bookFirstPageStyle === "tall"): one portrait photo along
// the outer edge and the title and text beside it, instead of the text under a
// photo. Falls back to the normal page when there is no portrait photo or the
// text does not fit beside it (`tallFirstPageFits` tells the planner first).
export function firstPageSpread(spread, ctx, { right }, { tall = false } = {}) {
  const beside = tall && right.hero && tallFirstPageElements(spread, ctx, right);
  const elements = beside || rightPageOpener(spread, ctx, right);
  return { elements: [...elements, ...elements.flatMap((el) => captionOverlaysFor(el, ctx))], paper: "#ffffff" };
}

// --- Template families ----------------------------------------------------

export const layoutFamilyOf = (id) => SPREAD_LAYOUTS[id]?.family || "default";

export const layoutIdsInFamily = (family = "default") =>
  Object.keys(SPREAD_LAYOUTS).filter((id) => layoutFamilyOf(id) === family);

// Template that always works as a fallback within a family.
export const FALLBACK_LAYOUT = { default: "panorama", anne: "anne-grid" };

// Most photos one spread of this family can take.
export const maxPhotosPerSpread = (family = "default") =>
  Math.max(...layoutIdsInFamily(family).map((id) => SPREAD_LAYOUTS[id].photos.max));

export const SPREAD_LAYOUT_IDS = Object.keys(SPREAD_LAYOUTS);

export const DEFAULT_SPREAD_WEIGHTS = {
  "backdrop-cards": 1.15,
  "hero-page": 1,
  "page-backdrops": 0.95,
  "page-mosaics": 0.95,
  panorama: 0.9,
  "white-scatter": 0.8,
};

// --- Text-led spreads (not part of the automatic photo rotation) ----------

// Line count of `text` in a box `widthUnits` wide: a word-by-word
// simulation of the line breaker with the font's real glyph widths.
function estimateLines(text, widthUnits, size, font, bold = false) {
  const space = textWidth(" ", size, font, bold);
  return String(text || "")
    .split(/\n+/)
    .reduce((n, para) => {
      let lines = 1;
      let used = 0;
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const w = textWidth(word, size, font, bold);
        if (used > 0 && used + space + w > widthUnits) {
          lines += 1 + Math.floor(w / widthUnits);
          used = w % widthUnits;
        } else {
          used += (used > 0 ? space : 0) + w;
          if (used > widthUnits) {
            lines += Math.floor(used / widthUnits);
            used %= widthUnits;
          }
        }
      }
      return n + lines;
    }, 0);
}

// A caption strip for one photo, if the user turned "show caption in book"
// on for it (IncludedPhotoGrid.jsx) and it actually has one - a small dark
// translucent panel along the bottom of the photo's own frame, caption text
// in white, so it works over any photo without needing to know what's
// underneath (same device chapterSpread's own text panel uses, just
// dark-on-photo instead of light-on-photo since a caption strip has no page
// background of its own to blend into). Skipped for a full-bleed backdrop
// (captioning "the scenery behind everything" isn't captioning a specific
// photo), for a frame too small to hold legible text without overflowing
// (a mosaic tile, say), and for a caption so long it would swallow most of
// the photo - left off rather than crowding it out.
const MIN_CAPTION_FRAME = 900; // page units - Saal's/CEWE's are 0.1 mm, so ~9 cm

export function captionOverlaysFor(el, ctx) {
  const photo = el.photo;
  if (el.kind !== "image" || el.background || !photo?.bookShowCaption || !photo?.caption?.trim()) return [];
  const { frame } = el;
  if (frame.w < MIN_CAPTION_FRAME || frame.h < MIN_CAPTION_FRAME) return [];
  // Sized off ctx.typeScale like every other text size in this file (title
  // 30, fact value 9.5, ...) - not off the frame's own dimensions, so a
  // caption reads at a consistent size across the book regardless of
  // whether the photo carrying it landed in a big single-photo spread or a
  // small mosaic tile.
  const size = 11 * (ctx.typeScale || 1) * (ctx.textScale?.body || 1);
  const pad = size * 0.7;
  const textW = frame.w - 2 * pad;
  const lines = estimateLines(photo.caption, textW, size, ctx.fonts.body);
  const panelH = lines * size * SAAL_LINE + 2 * pad;
  if (panelH > frame.h * 0.6) return [];
  const panelFrame = { x: frame.x, y: frame.y + frame.h - panelH, w: frame.w, h: panelH };
  return [
    { kind: "panel", frame: panelFrame, color: "#000000", opacity: 0.55 },
    {
      kind: "text",
      frame: { x: panelFrame.x + pad, y: panelFrame.y + pad * 0.5, w: textW, h: panelH - pad },
      paragraphs: [{ text: photo.caption, role: "body", font: ctx.fonts.body, size, color: "#ffffff", align: "left" }],
    },
  ];
}

// Fits title + body paragraphs into `frame`, shrinking the body size until
// the estimated height fits (down to a floor).
export function textBlock(frame, { title, subtitle, body = [], quote, color, accent, typeScale, fonts, textScale, titleSize = 30 }) {
  let size = 10.5 * typeScale * (textScale?.body || 1);
  const tSize = titleSize * typeScale * (textScale?.title || 1);
  const measure = (s) => {
    let h = 0;
    const lines = (text, sz, font = fonts.body) => estimateLines(text, frame.w, sz, font) * sz * SAAL_LINE;
    if (title) h += lines(title, tSize, fonts.title);
    if (subtitle) h += lines(subtitle, s * 1.1);
    // Half-line gap between paragraphs: Saal adds no paragraph spacing, so
    // small spacer paragraphs are inserted below.
    body.forEach((b, i) => (h += lines(b, s) + (i < body.length - 1 ? s * SAAL_LINE * 0.5 : 0)));
    if (quote) h += lines(quote, s * 1.7, fonts.title) + s * SAAL_LINE * 0.5;
    // Slack against estimate error: our own word-wrap width estimate
    // (estimateLines/textWidth) is a JS approximation of the target font's
    // real glyph widths, while Saal's own desktop software re-wraps this
    // same text independently at export time using its actual font engine
    // (`lineBreak="toFit"` in the TLF XML, saalSvg.js) - a per-line
    // underestimate that's invisible in the browser preview (which trusts
    // our own wrapping) can still make the real export wrap to one extra
    // line, overflowing the panel we sized to fit. A flat one-line buffer
    // wasn't enough for longer text, where small per-line errors compound;
    // scaling part of the buffer with content length (not just a fixed
    // extra line) catches that case too.
    return h * 1.08 + s * SAAL_LINE;
  };
  while (size > 6.5 * typeScale && measure(size) > frame.h) size -= 0.5 * typeScale;
  const paragraphs = [];
  const para = (p) => paragraphs.push({ ...p, font: roleFont(fonts, p.role) });
  if (title) para({ text: title, role: "title", size: tSize, color: accent || color, align: "left" });
  if (subtitle) para({ text: subtitle, role: "subtitle", size: size * 1.1, color: accent || color, align: "left" });
  const gap = () => para({ text: " ", role: "body", size: size * 0.5, color, align: "left" });
  body.forEach((b, i) => {
    if (i > 0) gap();
    para({ text: b, role: "body", size, color, align: "left" });
  });
  if (quote) {
    gap();
    para({ text: quote, role: "quote", size: size * 1.7, color: accent || color, align: "left" });
  }
  return { kind: "text", frame, paragraphs, estimatedHeight: measure(size) };
}

function splitParagraphs(text) {
  return String(text || "")
    .split(/\n\s*\n|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Chapter opener: a photo across the spread, the stop's story on a
// translucent paper panel on the right page, an optional print on the left.
export function chapterSpread(spread, ctx, { backdrop, title, narrative, pullQuote, card }) {
  const pad = 130;
  const sized = (page) => {
    const panelFrame = { x: page.x + page.w * 0.1, y: page.h * 0.1, w: page.w * 0.8, h: page.h * 0.8 };
    const block = textBlock(
      { x: panelFrame.x + pad, y: panelFrame.y + pad, w: panelFrame.w - 2 * pad, h: panelFrame.h - 2 * pad },
      {
        title,
        body: splitParagraphs(narrative),
        quote: pullQuote,
        color: "#2b2b2b",
        accent: ctx.accentColor,
        typeScale: ctx.typeScale,
        fonts: ctx.fonts,
        textScale: ctx.textScale,
      }
    );
    // Shrink the panel to the text so short stories don't sit in a big box.
    const used = Math.min(block.frame.h, block.estimatedHeight + 40);
    return { panelFrame, block, used, panelH: used + 2 * pad };
  };
  // Panel position: right page centered by default; moved to the other page
  // or up/down when that keeps it off the faces in the background photo.
  const faces = backdrop ? facesInSpread(backdrop, fullBox(spread)) : [];
  const candidates = [];
  for (const side of ["right", "left"]) {
    const page = pageBox(spread, side);
    const base = sized(page);
    const free = page.h - base.panelH;
    for (const pos of [0.5, 0.12, 0.88]) {
      const y = Math.max(page.h * 0.06, Math.min(page.h * 0.94 - base.panelH, free * pos));
      const panel = { ...base.panelFrame, y, h: base.panelH };
      candidates.push({ ...base, panel, side, boxes: [panel] });
    }
  }
  const pick = leastFaceCost(candidates, faces);
  pick.block.frame = { ...pick.block.frame, y: pick.panel.y + pad, h: pick.used + 60 };
  const elements = [];
  if (backdrop) elements.push(image(backdrop, fullBox(spread), { background: true }));
  if (card) {
    const other = pageBox(spread, pick.side === "right" ? "left" : "right");
    const { frames } = cardsOn([card], other, 1, 0.9);
    elements.push(image(card, frames[0], { shadow: true, rotation: -2 }));
  }
  elements.push({ kind: "panel", frame: pick.panel, color: "#ffffff", opacity: backdrop ? 0.82 : 0 });
  elements.push(pick.block);
  const captions = elements.flatMap((el) => captionOverlaysFor(el, ctx));
  return { elements: [...elements, ...captions], paper: "#ffffff" };
}

// Anne style chapter opener: one tall photo runs the full height of the left
// page, the section title (top) and its story (bottom) stand beside it, and a
// grid of the section's first photos fills the right page. `photos` are the
// photos for the whole spread (one of them portrait). Returns null when it
// cannot be done (no portrait photo, too few photos, or the text does not fit
// beside the photo) - the caller then uses the normal chapter opener.
export function anneChapterSpread(spread, ctx, { photos, title, narrative, pullQuote }) {
  const plan = planAnneTallGrid(photos, spread, { variant: 0, textBox: true });
  if (!plan || !plan.textFrame) return null;
  const text = tallOpenerText(plan.textFrame, ctx, { title, narrative, pullQuote });
  if (!text) return null;
  return {
    elements: [
      image(photos[plan.tallIdx], plan.tallFrame),
      ...plan.gridPhotos.map((p, i) => image(p, plan.gridFrames[i])),
      ...text,
    ],
    paper: "#ffffff",
  };
}

// The section title (top) and its story (foot) in the free strip `f` beside
// the tall photo of an opener. null when the story does not fit.
function tallOpenerText(f, ctx, { title, narrative, pullQuote }, baseSize = 44) {
  // A narrow strip: shrink the title until no word is cut off and it takes at most two lines.
  let tSize = baseSize * ctx.typeScale * (ctx.textScale?.title || 1);
  const words = String(title).split(/\s+/).filter(Boolean);
  const fits = (size) =>
    words.every((w) => estimateLines(w, f.w * 0.9, size, ctx.fonts.title) === 1) && estimateLines(title, f.w * 0.9, size, ctx.fonts.title) <= 2;
  while (tSize > 18 * ctx.typeScale && !fits(tSize)) tSize *= 0.92;
  const titleH = estimateLines(title, f.w, tSize, ctx.fonts.title) * tSize * SAAL_LINE;
  const gap = tSize * SAAL_LINE * 0.6;
  const room = f.h - titleH - gap;
  const block = textBlock(
    { x: f.x, y: f.y + titleH + gap, w: f.w, h: room },
    {
      body: splitParagraphs(narrative),
      quote: pullQuote,
      color: "#2b2b2b",
      accent: ctx.accentColor,
      typeScale: ctx.typeScale,
      fonts: ctx.fonts,
      textScale: { ...ctx.textScale, body: (ctx.textScale?.body || 1) * 1.3 },
    }
  );
  if (block.estimatedHeight > room) return null;
  // The story sits at the foot of the page, as in the hand-made books.
  block.frame = { ...block.frame, y: f.y + f.h - block.estimatedHeight, h: block.estimatedHeight };
  return [
    {
      kind: "text",
      frame: { x: f.x, y: f.y, w: f.w, h: titleH },
      paragraphs: [{ text: title, role: "title", font: ctx.fonts.title, size: tSize, color: ctx.accentColor || "#333333", align: "left" }],
    },
    block,
  ];
}

// The same opener for the styles without Anne's grids: one tall photo on the
// left page (bleeding or framed like the style's other pages), title and story
// beside it, the other photos on the facing page the style's usual way.
// Returns null without a portrait photo or when the story does not fit.
export function tallOpenerSpread(spread, ctx, { photos, title, narrative, pullQuote }) {
  const tallIdx = pickTallPhoto(photos);
  if (tallIdx < 0) return null;
  const g = tallPageGeometry(photos[tallIdx], spread, ctx);
  const strip = { x: g.textFrame.x, y: g.area.y + g.pad, w: g.textFrame.w, h: g.area.h - 2 * g.pad };
  const text = tallOpenerText(strip, ctx, { title, narrative, pullQuote });
  if (!text) return null;
  const { bleed, shadow } = ctx.pageStyle;
  return {
    elements: [
      image(photos[tallIdx], g.photoFrame, !bleed && shadow ? { shadow: true } : {}),
      ...text,
      ...photoPage(spread, g.other, ctx, { photos: photos.filter((_, i) => i !== tallIdx) }),
    ],
    paper: "#ffffff",
  };
}

// Info card: the place's photo as a full-bleed page, the facts on the other.
// Info card: the place's photo as a full-bleed page; the other page is a
// small fact sheet - name, subtitle, an accent rule, the summary, then the
// facts in two balanced columns (small uppercase label over a bold value)
// and the website. Everything is measured with Saal's metrics and shrunk
// together until it fits the page.
export function infoCardSpread(spread, ctx, { card, hero }) {
  const L = pageBox(spread, "left");
  const R = pageBox(spread, "right");
  const box = inset(R, R.w * 0.11);
  const ts = ctx.typeScale;
  const accent = ctx.accentColor || "#5c7a89";
  const ink = "#2b2b2b";
  const muted = "#6b6b6b";
  // No websiteUrl/domain here on purpose - a link is useless in a printed
  // book (nobody's typing in a URL from paper), unlike the web view, which
  // still shows it.
  const facts = (card.facts || []).filter((f) => f.label || f.value);
  const height = (text, size, font, width, bold = false) => estimateLines(text, width, size, font, bold) * size * SAAL_LINE;
  const text = (frame, paragraphs) => ({ kind: "text", frame, paragraphs });

  const layout = (k) => {
    const tt = ts * (ctx.textScale?.title || 1);
    const tb = ts * (ctx.textScale?.body || 1);
    const sz = { title: 30 * tt * k, sub: 11.5 * tb * k, body: 10.5 * tb * k, label: 7 * tb * k, value: 9.5 * tb * k };
    const gap = sz.body * SAAL_LINE * 0.9;
    const slack = sz.body * SAAL_LINE * 0.7;
    const els = [];
    let y = 0;
    const add = (h, el) => {
      // Headroom: tall ascenders/descenders (e.g. Architects Daughter) need
      // more than the bare line pitch.
      el.frame = { x: box.x, y: box.y + y, w: box.w, h: h + slack };
      els.push(el);
      y += h;
    };
    add(height(card.placeName, sz.title, ctx.fonts.title, box.w), text(null, [
      { text: card.placeName, role: "title", font: ctx.fonts.title, size: sz.title, color: accent, align: "left" },
    ]));
    if (card.subtitle) {
      y += sz.sub * SAAL_LINE * 0.15;
      add(height(card.subtitle, sz.sub, ctx.fonts.body, box.w), text(null, [
        { text: card.subtitle, role: "subtitle", font: ctx.fonts.body, italic: true, size: sz.sub, color: muted, align: "left" },
      ]));
    }
    // Accent rule
    y += gap * 0.8;
    els.push({ kind: "panel", frame: { x: box.x, y: box.y + y, w: Math.min(box.w * 0.25, 500), h: 12 }, color: accent, opacity: 1 });
    y += gap;
    if (card.summary) {
      add(height(card.summary, sz.body, ctx.fonts.body, box.w), text(null, [
        { text: card.summary, role: "body", font: ctx.fonts.body, size: sz.body, color: ink, align: "left" },
      ]));
      y += gap;
    }
    // Facts: two columns, each fact goes to the currently shorter column.
    const colGap = box.w * 0.06;
    const colW = (box.w - colGap) / 2;
    const cols = [0, 0];
    const factTop = y;
    for (const f of facts) {
      const label = String(f.label || "").toUpperCase();
      const value = String(f.value || "");
      const hL = label ? height(label, sz.label, ctx.fonts.body, colW) : 0;
      const hV = height(value, sz.value, ctx.fonts.body, colW, true);
      const col = cols[0] <= cols[1] ? 0 : 1;
      const frame = { x: box.x + col * (colW + colGap), y: box.y + factTop + cols[col], w: colW, h: hL + hV + slack };
      els.push(text(frame, [
        ...(label ? [{ text: label, role: "body", font: ctx.fonts.body, size: sz.label, color: accent, align: "left" }] : []),
        { text: value, role: "body", font: ctx.fonts.body, bold: true, size: sz.value, color: ink, align: "left" },
      ]));
      cols[col] += hL + hV + gap * 0.9;
    }
    y = factTop + Math.max(cols[0], cols[1]);
    return { els, height: y };
  };

  // Grow into free space (larger text and spacing, up to 140 %, filling
  // at most ~72 % of the page - a fact sheet, not a wall of text); shrink
  // only when the content doesn't fit the page at all.
  let k = 1.4;
  let result = layout(k);
  while (k > 0.55 && result.height > (k > 1 ? 0.72 : 1) * box.h) {
    k -= 0.05;
    result = layout(k);
  }
  // Center the sheet vertically on its page.
  const shift = Math.max(0, (box.h - result.height) / 2);
  result.els.forEach((el) => (el.frame = { ...el.frame, y: el.frame.y + shift }));

  const elements = [];
  if (hero) elements.push(image(hero, L, { background: true }));
  elements.push(...result.els);
  return { elements, paper: "#ffffff" };
}

// A route embed's map image (see embeds.js's komootImageUrl/stravaWidget.js),
// one page of a spread - contain-fit, not cropped, since it's a composite
// (title/track/elevation-profile for Komoot; a whole activity card for
// Strava) where a cover-crop could easily slice off the part that matters
// (see placePhotoContain). Deliberately not given the *whole* page: a couple
// of the stop's own small photos share it below the map (mapPagePhotos), and
// a few more take the opposite page as a small gallery (galleryPhotos,
// bookPlanner.js holds these back from its normal photo-grid chunking so
// they don't also repeat later) - a map spread with nothing else on it, or
// a map blown up to fill an entire page on its own, read as an oddly empty,
// text-book-ish spread; a few trail photos around it reads as part of the
// story instead.
export function routeMapSpread(spread, ctx, { hero, title, mapPagePhotos = [], galleryPhotos = [], variant = 0 }) {
  const mapSide = variant % 2 ? "right" : "left";
  const galSide = mapSide === "left" ? "right" : "left";
  const mapPage = pageBox(spread, mapSide);
  const margin = mapPage.w * 0.1;
  // titleElement sizes itself (it can wrap to 2-3 lines) and grows upward
  // from this strip's bottom edge rather than clipping to captionH - too
  // short a strip means the text creeps up into the map above it, not that
  // it gets cut off. Generous enough for a wrapped multi-line title.
  const captionH = title ? mapPage.h * 0.15 : 0;
  // Reserved at the bottom of the map's own page, below the map (and the
  // caption) - shrinks the map itself accordingly, rather than the map
  // filling the page and these overlapping it.
  const cardsH = mapPagePhotos.length ? mapPage.h * 0.22 : 0;
  const mapBox = {
    x: mapPage.x + margin,
    y: mapPage.y + margin,
    w: mapPage.w - 2 * margin,
    h: mapPage.h - 2 * margin - captionH - cardsH,
  };

  const elements = [];
  if (hero) elements.push(image(hero, mapBox, { fit: "contain" }));
  if (title) {
    // In its own reserved strip, not overlaid on the map - so it can't land
    // on top of the composite's own bottom edge, wherever that happens to
    // fall once the image is contain-fit (its exact proportions vary per
    // tour/provider).
    const capFrame = {
      x: mapPage.x + margin,
      y: mapPage.y + mapPage.h - cardsH - captionH,
      w: mapPage.w - 2 * margin,
      h: captionH,
    };
    elements.push(titleElement(title, capFrame, mapSide === "right" ? "br" : "bl", ctx, { dark: true }));
  }
  if (mapPagePhotos.length) {
    const cardsBox = {
      x: mapPage.x + margin,
      y: mapPage.y + mapPage.h - cardsH,
      w: mapPage.w - 2 * margin,
      h: cardsH - margin * 0.3,
    };
    const frames = collageOn(mapPagePhotos, cardsBox, { gap: 50, fill: 0.9, variant });
    elements.push(...mapPagePhotos.map((p, i) => image(p, frames[i], { shadow: true })));
  }
  if (galleryPhotos.length) {
    const gal = inset(pageBox(spread, galSide), mapPage.w * 0.06);
    const frames = collageOn(galleryPhotos, gal, { gap: 70, fill: 0.9, variant });
    elements.push(...galleryPhotos.map((p, i) => image(p, frames[i], { shadow: true })));
  }
  const captions = elements.flatMap((el) => captionOverlaysFor(el, ctx));
  return { elements: [...elements, ...captions], paper: "#ffffff" };
}

// Wrap-around cover: backdrop over back + spine + front, a translucent band
// with the title on the front, two slightly tilted prints above it.
export function coverSpread(cover, ctx, { backdrop, cards, title, subtitle }) {
  const frontX = cover.w / 2 + 120;
  const frontW = cover.w - frontX - 60;
  const elements = [];
  if (backdrop) elements.push(image(backdrop, { x: 0, y: 0, w: cover.w, h: cover.h }, { background: true }));
  const tSize = 40 * ctx.typeScale * (ctx.textScale?.title || 1);
  const sSize = 13 * ctx.typeScale * (ctx.textScale?.body || 1);
  const textW = frontW * 0.9;
  // Band and title box sized to the measured text (a long title or a large
  // text size wraps to more lines), centered on the band's usual position.
  const textH =
    estimateLines(title, textW, tSize, ctx.fonts.title) * tSize * SAAL_LINE +
    (subtitle ? estimateLines(subtitle, textW, sSize, ctx.fonts.body) * sSize * SAAL_LINE : 0);
  const padY = cover.h * 0.035;
  const bandH = Math.max(cover.h * 0.2, textH + 2 * padY + tSize * SAAL_LINE * 0.3);
  const bandY = Math.min(cover.h * 0.7 - bandH / 2, cover.h - 120 - bandH);
  // Dark band at 50 %: the calibration import showed 38 % disappears on
  // darker cover photos.
  elements.push({ kind: "panel", frame: { x: -4, y: bandY, w: cover.w + 8, h: bandH }, color: "#101018", opacity: 0.5 });
  elements.push({
    kind: "text",
    frame: { x: frontX + frontW * 0.05, y: bandY + (bandH - textH) / 2, w: textW, h: textH + tSize * SAAL_LINE * 0.3 },
    paragraphs: [
      { text: title, role: "title", font: ctx.fonts.title, size: tSize, color: "#ffffff", align: "center" },
      ...(subtitle
        ? [{ text: subtitle, role: "subtitle", font: ctx.fonts.body, size: sSize, color: "#ffffff", align: "center" }]
        : []),
    ],
  });
  const tilts = [-6, 5];
  (cards || []).slice(0, 2).forEach((p, i) => {
    const a = photoAspect(p);
    let w = frontW * (a >= 1 ? 0.4 : 0.3);
    let h = w / a;
    const maxH = cover.h * 0.38;
    if (h > maxH) {
      h = maxH;
      w = h * a;
    }
    const x = frontX + frontW * (i === 0 ? 0.06 : 0.52);
    const y = cover.h * (i === 0 ? 0.1 : 0.14);
    elements.push(image(p, { x, y, w, h }, { shadow: true, rotation: tilts[i] }));
  });
  return { elements };
}
