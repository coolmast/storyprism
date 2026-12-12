// How each layout style fills a *single page*. Features that need one page
// next to something else - a section starting on the right-hand page, the
// compact info card - are the same in every style; only the look comes from
// here.
//
// Units are the planner's own: 0.1 mm on the spread canvas.
import { collage } from "../layoutEngine.js";
import { annePageContent, gridInBox, ANNE_GAP } from "./anneLayouts.js";

const inPage = (spread, side, margin) => ({
  x: (side === "left" ? 0 : spread.w / 2) + margin,
  y: margin,
  w: spread.w / 2 - 2 * margin,
  h: spread.h - 2 * margin,
});

// Prints in the standard styles: an arrangement that keeps the photos'
// shapes, with `fill` = how well it must match the box before it is stretched
// to fill it (> 1: never crop).
const prints = ({ margin, gap, fill, shadow, perPage }) => ({
  perPage,
  gap: Math.max(gap, 100), // between the photo block and a heading or text
  titleSize: 34,
  titleAlign: "left",
  shadow,
  box: (spread, side) => inPage(spread, side, margin),
  frames: (photos, box, variant) => collage(photos, box, { gap, fillTolerance: fill, variant }).boxes,
});

// Photobook and Classic fill a page like their double pages do: one photo
// running off all edges with up to three prints on it. The margins only
// matter for text.
const bleed = (options) => ({ ...prints(options), bleed: true });

const PAGE_STYLES = {
  photobook: bleed({ margin: 190, gap: 60, fill: 0.9, shadow: true, perPage: 3 }),
  classic: bleed({ margin: 230, gap: 90, fill: 0.9, shadow: true, perPage: 3 }),
  airy: prints({ margin: 320, gap: 200, fill: 2, shadow: true, perPage: 3 }),
  dense: prints({ margin: 130, gap: 25, fill: 0.8, shadow: false, perPage: 5 }),
  // Anne: a tidy grid edge to edge of the content area, centered captions.
  anne: {
    perPage: 5,
    // Tall photos run edge to edge, top to bottom (the tall-photo layouts).
    edgeToEdge: true,
    gap: ANNE_GAP,
    titleSize: 44,
    titleAlign: "center",
    shadow: false,
    box: annePageContent,
    frames: (photos, box, variant) => gridInBox(photos, box, { preferCols: variant % 2 === 1 }).frames,
  },
};

export const getPageStyle = (packId) => PAGE_STYLES[packId] || PAGE_STYLES.photobook;

// How many of a section's last photos move to one page when the next section
// starts beside them - chosen so no single photo is left over before it.
export function tailSize(style, count) {
  const n = style.perPage;
  if (count <= n + 1) return count;
  return count <= n + 3 ? n - 1 : n;
}
