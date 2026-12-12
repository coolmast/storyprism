import { photoAspect } from "../layoutEngine.js";

// Geometry for the "Anne" book style: dense, tidy photo grids on a white
// page, as in Anne's own hand-made CEWE yearbooks (measured from one of
// them: ~9 photos per double page - 6 to 21 -, 10 mm gutters, ~13 mm outer
// margin, photos mostly square/portrait/landscape at their own aspect,
// nothing across the fold, now and then one tall photo running the full page
// height beside a short caption).
//
// This file is deliberately self-contained and imports nothing from
// spreadLayouts.js: it only turns photo aspect ratios into frames. The
// templates that wrap these functions (and are the only ones the "anne" pack
// may use - see the `family` field in spreadLayouts.js) live there.
//
// Units are the planner's own: 0.1 mm on the spread canvas.

export const ANNE_GAP = 100; // 10 mm between photos
export const ANNE_MARGIN = 130; // 13 mm from the trimmed page edge
export const ANNE_MAX_PER_PAGE = 12;

const round = (n) => Math.round(n * 100) / 100;
export const clampAspect = (a) => Math.min(2.4, Math.max(0.42, a));

// All ways to cut n items into r consecutive groups (as arrays of sizes).
function compositions(n, r) {
  if (r === 1) return [[n]];
  const out = [];
  for (let first = 1; first <= n - r + 1; first++) {
    for (const rest of compositions(n - first, r - 1)) out.push([first, ...rest]);
  }
  return out;
}

const rowsCache = new Map();

// Justified rows that tile `box` exactly: photos keep their order, each row is
// as wide as the box and its height follows from the photos' aspect ratios.
// The row heights are then scaled so all rows plus gaps fill the box height;
// that scaling is the only cropping (cost = share of picture lost).
// Returns { frames, cost } or null when `aspects` is empty.
function justifiedRows(aspects, box, gap) {
  const n = aspects.length;
  if (n === 0) return null;
  // The arrangement only depends on the box's size, so it is cached relative
  // to the box's own origin and shifted into place on the way out (two pages
  // of the same size must not share *positions*).
  const key = `${aspects.map((a) => a.toFixed(2)).join(",")}|${Math.round(box.w)}x${Math.round(box.h)}|${gap}`;
  const shifted = (r) => ({ cost: r.cost, frames: r.frames.map((f) => ({ ...f, x: round(f.x + box.x), y: round(f.y + box.y) })) });
  const hit = rowsCache.get(key);
  if (hit) return shifted(hit);

  let best = null;
  for (let rows = 1; rows <= Math.min(n, 5); rows++) {
    for (const sizes of compositions(n, rows)) {
      let at = 0;
      const rowInfo = sizes.map((cnt) => {
        const sum = aspects.slice(at, at + cnt).reduce((s, a) => s + a, 0);
        const info = { from: at, cnt, h: (box.w - gap * (cnt - 1)) / sum };
        at += cnt;
        return info;
      });
      const natural = rowInfo.reduce((s, r) => s + r.h, 0);
      const f = (box.h - gap * (rows - 1)) / natural; // vertical scale to fill the box
      if (f <= 0) continue;
      const retention = Math.min(f, 1 / f);
      // A very short or very tall row looks wrong whatever the crop says.
      const worstRow = Math.max(...rowInfo.map((r) => r.h * f));
      const bestRow = Math.min(...rowInfo.map((r) => r.h * f));
      const shape = (worstRow > box.h * 0.8 ? 0.15 : 0) + (bestRow < box.h * 0.1 ? 0.15 : 0);
      const cost = 1 - retention + shape;
      if (!best || cost < best.cost) best = { cost, f, rowInfo };
    }
  }
  if (!best) return null;
  const frames = [];
  let y = 0;
  for (const row of best.rowInfo) {
    const h = row.h * best.f;
    let x = 0;
    const sum = aspects.slice(row.from, row.from + row.cnt).reduce((s, a) => s + a, 0);
    const usable = box.w - gap * (row.cnt - 1);
    for (let i = row.from; i < row.from + row.cnt; i++) {
      const w = (usable * aspects[i]) / sum;
      frames.push({ x: round(x), y: round(y), w: round(w), h: round(h) });
      x += w + gap;
    }
    y += h + gap;
  }
  const result = { frames, cost: best.cost };
  if (rowsCache.size > 500) rowsCache.clear();
  rowsCache.set(key, result);
  return shifted(result);
}

// Same idea turned 90 degrees: justified columns instead of rows.
function justifiedCols(aspects, box, gap) {
  const t = justifiedRows(
    aspects.map((a) => 1 / a),
    { x: box.y, y: box.x, w: box.h, h: box.w },
    gap
  );
  if (!t) return null;
  return { cost: t.cost, frames: t.frames.map((f) => ({ x: f.y, y: f.x, w: f.h, h: f.w })) };
}

// Best arrangement of `photos` in `box`; rows or columns, whichever crops
// less (`preferCols` only breaks near-ties, so successive spreads vary).
export function gridInBox(photos, box, { gap = ANNE_GAP, preferCols = false } = {}) {
  // A text box among the photos may be much wider than any photo (a "rectangle"
  // sub-heading); real photos keep the usual clamp.
  const aspects = photos.map((p) => (p.__tile ? Math.min(4, Math.max(0.42, photoAspect(p))) : clampAspect(photoAspect(p))));
  const rows = justifiedRows(aspects, box, gap);
  const cols = justifiedCols(aspects, box, gap);
  if (!rows || !cols) return rows || cols;
  const tie = 0.04;
  if (Math.abs(rows.cost - cols.cost) < tie) return preferCols ? cols : rows;
  return rows.cost < cols.cost ? rows : cols;
}

const pageBox = (spread, side) => {
  const P = spread.w / 2;
  return { x: side === "left" ? 0 : P, y: 0, w: P, h: spread.h };
};

// A page's content area: the page minus the outer margin (and the same
// margin towards the fold - Anne keeps photos off the fold on both sides).
function content(page, extra = {}) {
  const m = ANNE_MARGIN;
  const top = extra.top || 0;
  const bottom = extra.bottom || 0;
  return { x: page.x + m, y: page.y + m + top, w: page.w - 2 * m, h: page.h - 2 * m - top - bottom };
}

// A caption cell sized for one or two lines of `size`-sized text.
export function captionHeight(size, lineUnit = 4.15 * 1.2) {
  return Math.round(size * lineUnit * 2.2);
}

// Split `photos` over the two pages, best joint fit wins. `leftBox`/`rightBox`
// are the content areas. Returns { k, left, right, cost }.
function bestPageSplit(photos, leftBox, rightBox, opts) {
  const n = photos.length;
  let best = null;
  const lo = Math.max(1, n - ANNE_MAX_PER_PAGE);
  const hi = Math.min(n - 1, ANNE_MAX_PER_PAGE);
  for (let k = lo; k <= hi; k++) {
    const left = gridInBox(photos.slice(0, k), leftBox, opts);
    const right = gridInBox(photos.slice(k), rightBox, opts);
    if (!left || !right) continue;
    // Pages should carry a similar number of photos.
    const balance = Math.abs(k - n / 2) / n;
    const cost = (left.cost + right.cost) / 2 + balance * 0.25;
    if (!best || cost < best.cost) best = { k, left, right, cost };
  }
  return best;
}

// Plan for "anne-grid": a tidy grid on each page; with a caption, one cell
// of the left page is given to it.
export function planAnneGrid(photos, spread, { variant = 0, captionH = 0 } = {}) {
  const preferCols = variant % 2 === 1;
  const L = pageBox(spread, "left");
  const R = pageBox(spread, "right");
  const captionGap = captionH ? ANNE_GAP : 0;
  const leftBox = content(L, { bottom: captionH + captionGap });
  const rightBox = content(R);
  // A single photo (the tail of a stop) takes one page, alternating sides.
  if (photos.length === 1) {
    const onLeft = variant % 2 === 1;
    const grid = gridInBox(photos, onLeft ? leftBox : rightBox, { preferCols });
    return {
      cost: grid.cost + 0.3,
      frames: grid.frames,
      caption: captionH && onLeft ? { x: L.x + ANNE_MARGIN, y: round(L.y + L.h - ANNE_MARGIN - captionH), w: L.w - 2 * ANNE_MARGIN, h: captionH } : null,
    };
  }
  const split = bestPageSplit(photos, leftBox, rightBox, { preferCols });
  if (!split) return null;
  const caption = captionH
    ? {
        x: L.x + ANNE_MARGIN,
        y: round(L.y + L.h - ANNE_MARGIN - captionH),
        w: L.w - 2 * ANNE_MARGIN,
        h: captionH,
      }
    : null;
  return {
    cost: split.cost,
    frames: [...split.left.frames, ...split.right.frames],
    caption,
  };
}

// A grid of `photos` filling just one page's content area - the other page of
// the spread is used by something else (a compact info card).
export function planAnnePageGrid(photos, spread, side, { variant = 0, captionH = 0 } = {}) {
  if (!photos.length) return { frames: [] };
  const page = pageBox(spread, side);
  const grid = gridInBox(photos, content(page, { bottom: captionH ? captionH + ANNE_GAP : 0 }), { preferCols: variant % 2 === 1 });
  const caption = captionH
    ? { x: page.x + ANNE_MARGIN, y: round(page.y + page.h - ANNE_MARGIN - captionH), w: page.w - 2 * ANNE_MARGIN, h: captionH }
    : null;
  return { frames: grid.frames, cost: grid.cost, caption };
}

// Content area (page minus margins) of one page, for callers that lay out
// something other than photos there.
export const annePageContent = (spread, side) => content(pageBox(spread, side));

// The most portrait photo of the set, if it is portrait enough to run the
// whole page height.
export function pickTallPhoto(photos) {
  let best = -1;
  let bestA = Infinity;
  photos.forEach((p, i) => {
    const a = photoAspect(p);
    if (a < 0.9 && a < bestA) {
      best = i;
      bestA = a;
    }
  });
  return best;
}

// Plan for "anne-tall-grid": one portrait photo the full page height (it
// bleeds off the top, bottom and - when it hugs the outer edge - the side),
// a caption / a few small photos in the rest of its page, a grid on the
// other page. `photos` keeps its order; the tall one is lifted out of it.
// With `textBox` the free strip holds a sub-heading box (`textFrame`, under
// the caption if there is one); small photos only stay in the strip when the
// grid page couldn't take them all.
export function planAnneTallGrid(photos, spread, { variant = 0, captionH = 0, textBox = false } = {}) {
  const tallIdx = pickTallPhoto(photos);
  if (tallIdx < 0) return null;
  const tall = photos[tallIdx];
  const rest = photos.filter((_, i) => i !== tallIdx);

  const side = variant % 4 < 2 ? "left" : "right"; // which page holds the tall photo
  const hugFold = variant % 2 === 0; // tall photo against the fold, else against the outer edge
  const P = spread.w / 2;
  const pageX = side === "left" ? 0 : P;
  const aspect = clampAspect(photoAspect(tall));
  const tallW = Math.min(P * 0.62, Math.max(P * 0.3, spread.h * aspect));
  const tallFrame = {
    x: round(hugFold ? (side === "left" ? P - tallW : P) : side === "left" ? 0 : spread.w - tallW),
    y: 0,
    w: round(tallW),
    h: spread.h,
  };

  // The strip of the tall photo's own page that stays free (left of the tall
  // photo when it sits on the right half of its page, else right of it).
  const freeLeftOfTall = hugFold ? side === "left" : side === "right";
  const stripBox = freeLeftOfTall
    ? { x: pageX + ANNE_MARGIN, y: ANNE_MARGIN, w: tallFrame.x - pageX - ANNE_MARGIN - ANNE_GAP, h: spread.h - 2 * ANNE_MARGIN }
    : { x: tallFrame.x + tallFrame.w + ANNE_GAP, y: ANNE_MARGIN, w: pageX + P - ANNE_MARGIN - (tallFrame.x + tallFrame.w) - ANNE_GAP, h: spread.h - 2 * ANNE_MARGIN };
  const stripUsable = stripBox.w >= P * 0.22;

  // A short column of small photos in the strip when there are enough photos;
  // otherwise the strip holds the caption (or stays white).
  if (textBox && !stripUsable) return null;
  const wanted = stripUsable && rest.length >= 6 ? Math.min(3, Math.floor(rest.length / 3)) : 0;
  const inStrip = textBox && rest.length <= ANNE_MAX_PER_PAGE - 2 ? 0 : wanted;
  const stripPhotos = rest.slice(0, inStrip);
  const gridPhotos = rest.slice(inStrip);
  if (gridPhotos.length < 2) return null;

  const otherSide = side === "left" ? "right" : "left";
  const gridBox = content(pageBox(spread, otherSide));
  const grid = gridInBox(gridPhotos, gridBox, { preferCols: variant % 3 === 1 });
  if (!grid) return null;

  const captionBoxFor = (box) => ({ x: box.x, y: box.y, w: box.w, h: Math.min(captionH, box.h) });
  let strip = null;
  let caption = null;
  let stripCost = 0;
  if (textBox) {
    const capH = captionH ? captionH + ANNE_GAP : 0;
    const free = { ...stripBox, y: stripBox.y + capH, h: stripBox.h - capH };
    const textFrame = inStrip ? { ...free, h: free.h * 0.45 } : free;
    if (inStrip) {
      const below = { ...free, y: free.y + textFrame.h + ANNE_GAP, h: free.h - textFrame.h - ANNE_GAP };
      strip = gridInBox(stripPhotos, below, { preferCols: false });
      if (!strip) return null;
      stripCost = strip.cost;
    }
    if (captionH) caption = captionBoxFor(stripBox);
    return { ...finish(tallIdx, tallFrame, grid, strip, caption, stripCost, stripPhotos, gridPhotos), textFrame };
  }
  if (inStrip) {
    const capH = captionH && stripUsable ? captionH + ANNE_GAP : 0;
    const box = { ...stripBox, y: stripBox.y + capH, h: stripBox.h - capH };
    strip = gridInBox(stripPhotos, box, { preferCols: false });
    if (!strip) return null;
    stripCost = strip.cost;
    if (captionH) caption = captionBoxFor(stripBox);
  } else if (captionH && stripUsable) {
    caption = captionBoxFor(stripBox);
  } else if (captionH) {
    // No free strip: the caption goes under the grid instead.
    const capBox = { x: gridBox.x, y: gridBox.y + gridBox.h - captionH, w: gridBox.w, h: captionH };
    const smaller = { ...gridBox, h: gridBox.h - captionH - ANNE_GAP };
    const regrid = gridInBox(gridPhotos, smaller, { preferCols: variant % 3 === 1 });
    if (!regrid) return null;
    return finish(tallIdx, tallFrame, regrid, null, capBox, 0, stripPhotos, gridPhotos);
  }
  return finish(tallIdx, tallFrame, grid, strip, caption, stripCost, stripPhotos, gridPhotos);
}

function finish(tallIdx, tallFrame, grid, strip, caption, stripCost, stripPhotos, gridPhotos) {
  return {
    tallIdx,
    tallFrame,
    stripPhotos,
    stripFrames: strip ? strip.frames : [],
    gridPhotos,
    gridFrames: grid.frames,
    caption,
    cost: grid.cost + stripCost,
  };
}
