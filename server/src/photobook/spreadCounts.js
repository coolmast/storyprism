// Saving and loading the per-spread pins (kept free of database and network
// code so the count test can exercise it).
import { SPREAD_LAYOUT_IDS, maxPhotosPerSpread } from "./spreadLayouts.js";

// Per-stop photobook pacing: one entry per photo spread, in order (the rest
// of the stop is laid out automatically). An entry is either a plain
// integer (legacy: pins that spread's photo count only, automatic layout)
// or { count?, layoutId? } (either or both pinned - see chunkIntoSpreads in
// bookPlanner.js). Stored as a JSON array; anything malformed is dropped
// rather than rejecting the whole array, so one bad entry can't wipe out
// the rest of a stop's pacing.
// A pin may be as high as the fullest layout of any style allows (Anne holds
// more than the other styles): a lower cap here silently drops pins the
// preview itself offered, and they vanish on save.
export const MAX_SPREAD_PIN = Math.max(maxPhotosPerSpread("default"), maxPhotosPerSpread("anne"));

export function validSpreadCountEntry(entry) {
  if (Number.isInteger(entry) && entry >= 1 && entry <= MAX_SPREAD_PIN) return entry;
  if (entry && typeof entry === "object") {
    const count = Number.isInteger(entry.count) && entry.count >= 1 && entry.count <= MAX_SPREAD_PIN ? entry.count : undefined;
    const layoutId = SPREAD_LAYOUT_IDS.includes(entry.layoutId) ? entry.layoutId : undefined;
    if (count === undefined && layoutId === undefined) return null;
    return count !== undefined && layoutId !== undefined ? { count, layoutId } : count !== undefined ? { count } : { layoutId };
  }
  return null;
}

export function parseSpreadCounts(json) {
  try {
    const v = JSON.parse(json || "[]");
    if (!Array.isArray(v)) return [];
    // Keep positions: a later pinned entry needs its earlier siblings' slots
    // to line up with the actual spread index, even if some of those are
    // themselves fully automatic (null).
    return v.map((entry) => validSpreadCountEntry(entry));
  } catch {
    return [];
  }
}

export function serializeSpreadCounts(counts) {
  if (!Array.isArray(counts)) return null;
  const clean = counts.slice(0, 60).map((entry) => validSpreadCountEntry(entry));
  while (clean.length && clean.at(-1) == null) clean.pop();
  return clean.length ? JSON.stringify(clean) : null;
}

