import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { getPhotosByDateRange, thumbUrl, photoprismPhotoUrl } from "./photoprism.js";
import { getStory, photosForTheme, sampleEvenly, MAX_THEME_STOP_PHOTOS } from "./stories.js";
import { isThemePlan, cachedPool, mergeAlbumPhotos, DATE_RE } from "./storyUpdate.js";

// Two editor features that work on an existing story:
//  1. "Not in any section": the photos inside the story's scope (what its
//     source query matched) that no section holds yet - e.g. because their
//     metadata is missing - and a way to put them into a section by hand.
//  2. Editing the filter of a section that was created from one (a date
//     range or a search): the section is re-matched, keeping everything the
//     user did to photos that still match.

const POOL_MS = 30_000;
const pools = new Map();

function loadStory(storyId) {
  const raw = db.prepare("SELECT * FROM stories WHERE id = ?").get(storyId);
  if (!raw) throw new Error("Story not found");
  if (!raw.source_type) throw new Error("This story wasn't created from a saved search, so it has no scope.");
  return { raw, config: JSON.parse(raw.source_config || "{}") };
}

// Everything the story's source matches - the same pool "check for new
// photos" works from.
async function scopePool(raw, config) {
  if (isThemePlan(raw.source_type)) return cachedPool(config);
  const key = `${raw.id}:${raw.source_config}`;
  const hit = pools.get(key);
  if (hit && Date.now() - hit.at < POOL_MS) return hit.photos;
  const photos =
    raw.source_type === "albums" ? await mergeAlbumPhotos(config.albumUids) : await getPhotosByDateRange(config.from, config.to);
  pools.set(key, { at: Date.now(), photos });
  if (pools.size > 8) pools.delete(pools.keys().next().value);
  return photos;
}

// PhotoPrism reports a photo without a capture date as year 0001 (or not at all).
const timeOf = (p) => {
  const t = Date.parse(p.takenAt);
  return Number.isFinite(t) && t > Date.UTC(1900, 0, 1) ? t : null;
};

const inBookUids = (storyId) =>
  new Set(
    db
      .prepare("SELECT sp.photo_uid FROM stop_photos sp JOIN stops s ON s.id = sp.stop_id WHERE s.story_id = ?")
      .all(storyId)
      .map((r) => r.photo_uid)
  );

async function unassignedPool(storyId) {
  const { raw, config } = loadStory(storyId);
  const inBook = inBookUids(storyId);
  return (await scopePool(raw, config)).filter((p) => p.thumbHash && !inBook.has(p.uid));
}

// Photos in scope that no section holds. Undated ones come first (they are
// the ones that most need a hand), then the rest by date.
export async function listUnassignedPhotos(storyId, { offset = 0, limit = 60 } = {}) {
  const list = (await unassignedPool(storyId)).toSorted((a, b) => {
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta === null && tb === null) return 0;
    if (ta === null) return -1;
    if (tb === null) return 1;
    return ta - tb;
  });
  return {
    total: list.length,
    undated: list.filter((p) => timeOf(p) === null).length,
    photos: list.slice(offset, offset + limit).map((p) => ({
      uid: p.uid,
      photoprismUrl: photoprismPhotoUrl(p.uid),
      thumbUrl: thumbUrl(p.thumbHash, "tile_224"),
      takenAt: timeOf(p) === null ? null : p.takenAt,
      title: p.title || "",
      placeLabel: p.placeLabel || "",
    })),
  };
}

const insertManualPhoto = db.prepare(`
  INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included, title, place_label, manual)
  VALUES (@id, @stopId, @photoUid, @hash, @width, @height, @position, '', 1, @title, @placeLabel, 1)
`);

// Puts the chosen photos at the end of a section, as the user's own additions.
export async function addUnassignedPhotos(storyId, stopId, photoUids) {
  if (!Array.isArray(photoUids) || photoUids.length === 0) throw new Error("photoUids is required");
  const stop = db.prepare("SELECT * FROM stops WHERE id = ? AND story_id = ?").get(stopId, storyId);
  if (!stop) throw new Error("Section not found");
  const wanted = new Set(photoUids);
  const photos = (await unassignedPool(storyId)).filter((p) => wanted.has(p.uid));
  if (photos.length === 0) throw new Error("None of these photos is available any more.");

  const run = db.transaction(() => {
    let position = db.prepare("SELECT COUNT(*) AS n FROM stop_photos WHERE stop_id = ?").get(stopId).n;
    let from = stop.started_at ? Date.parse(stop.started_at) : null;
    let to = stop.ended_at ? Date.parse(stop.ended_at) : null;
    for (const p of photos) {
      insertManualPhoto.run({
        id: randomUUID(),
        stopId,
        photoUid: p.uid,
        hash: p.thumbHash,
        width: p.width || null,
        height: p.height || null,
        position: position++,
        title: p.title || "",
        placeLabel: p.placeLabel || "",
      });
      const t = timeOf(p);
      if (t !== null) {
        if (from === null || t < from) from = t;
        if (to === null || t > to) to = t;
      }
    }
    // The section's date span grows with a photo that lies outside it.
    db.prepare("UPDATE stops SET started_at = ?, ended_at = ? WHERE id = ?").run(
      from === null ? stop.started_at : new Date(from).toISOString(),
      to === null ? stop.ended_at : new Date(to).toISOString(),
      stopId
    );
    db.prepare("UPDATE stories SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), storyId);
  });
  run();
  return { added: photos.length, story: getStory(storyId) };
}

// ---- editing a section's filter ----------------------------------------

const EDITABLE = new Set(["trip", "query", "content", "person", "place"]);

function editedTheme(theme, patch) {
  if (!theme || !EDITABLE.has(theme.type)) throw new Error("This section has no filter that can be edited.");
  const next = { ...theme };
  if (typeof patch.title === "string") {
    if (!patch.title.trim()) throw new Error("title must not be empty");
    next.title = patch.title.trim();
  }
  if (theme.type === "trip") {
    if (patch.from !== undefined) next.from = patch.from;
    if (patch.to !== undefined) next.to = patch.to;
    if (!(DATE_RE.test(next.from) && DATE_RE.test(next.to))) throw new Error("from and to (YYYY-MM-DD) are required");
    if (next.from > next.to) throw new Error("The start date must not be after the end date.");
  }
  if (theme.type === "query" && patch.query !== undefined) {
    next.query = String(patch.query).trim();
    if (!next.query) throw new Error("query is required");
  }
  return next;
}

async function planEdit(storyId, themeId, patch) {
  const { raw, config } = loadStory(storyId);
  if (!isThemePlan(raw.source_type)) throw new Error("Only sections of a themed story have a filter.");
  const theme = (config.themes || []).find((t) => t.id === themeId);
  const stop = db.prepare("SELECT * FROM stops WHERE story_id = ? AND theme_id = ?").get(storyId, themeId);
  if (!theme || !stop) throw new Error("Section not found");
  const next = editedTheme(theme, patch || {});

  let found;
  try {
    const pool = next.type === "trip" || next.type === "place" ? await cachedPool(config) : null;
    found = await photosForTheme(next, config, pool);
  } catch (err) {
    if (next.type === "query" && /: 400 /.test(err.message)) return { invalidQuery: true };
    throw err;
  }
  found = found.toSorted((a, b) => new Date(a.takenAt) - new Date(b.takenAt));
  const rows = db.prepare("SELECT * FROM stop_photos WHERE stop_id = ? ORDER BY position").all(stop.id);
  const have = new Set(rows.map((r) => r.photo_uid));
  const matches = new Set(found.map((p) => p.uid));
  // Only a photo the filter no longer matches goes (never one the user added
  // by hand). A photo that still matches stays even when the section is full.
  const toRemove = rows.filter((r) => !r.manual && !matches.has(r.photo_uid));
  const kept = rows.length - toRemove.length;
  const candidates = found.filter((p) => !have.has(p.uid));
  const room = Math.max(0, MAX_THEME_STOP_PHOTOS - kept);
  const toAdd = sampleEvenly(candidates, room);
  const finalUids = new Set([...rows.filter((r) => !toRemove.includes(r)).map((r) => r.photo_uid), ...toAdd.map((p) => p.uid)]);
  return {
    raw,
    config,
    theme,
    next,
    stop,
    // The matched photos that end up in the section (for its date span).
    photos: found.filter((p) => finalUids.has(p.uid)),
    rows,
    toAdd,
    toRemove,
    capped: candidates.length > room,
    noMatch: found.length === 0,
    matchCount: found.length,
  };
}

// What the edit would do, without touching anything.
export async function previewSectionEdit(storyId, themeId, patch) {
  const plan = await planEdit(storyId, themeId, patch);
  if (plan.invalidQuery) return { invalidQuery: true };
  if (plan.noMatch) return { noMatch: true };
  return {
    photoCount: plan.rows.length - plan.toRemove.length + plan.toAdd.length,
    capped: plan.capped,
    matchCount: plan.matchCount,
    add: plan.toAdd.length,
    remove: plan.toRemove.length,
    keep: plan.rows.length - plan.toRemove.length,
    sectionCap: MAX_THEME_STOP_PHOTOS,
    thumbs: sampleEvenly(plan.toAdd, 8)
      .filter((p) => p.thumbHash)
      .map((p) => thumbUrl(p.thumbHash, "tile_224")),
  };
}

export async function applySectionEdit(storyId, themeId, patch) {
  const plan = await planEdit(storyId, themeId, patch);
  if (plan.invalidQuery) throw new Error("PhotoPrism can't parse this search.");
  if (plan.noMatch) throw new Error("No photos match this filter.");
  const { config, theme, next, stop, photos, rows, toAdd, toRemove } = plan;

  const run = db.transaction(() => {
    config.themes = config.themes.map((t) => (t.id === themeId ? next : t));
    db.prepare("UPDATE stories SET source_config = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(config),
      new Date().toISOString(),
      storyId
    );

    const removed = new Set(toRemove.map((r) => r.id));
    const takenAt = new Map(photos.map((p) => [p.uid, timeOf(p)]));
    // The photos that stay keep their order; each new one goes in front of
    // the first kept photo that was taken after it (else at the end).
    const order = rows.filter((r) => !removed.has(r.id)).map((r) => ({ id: r.id, t: takenAt.get(r.photo_uid) ?? null }));
    const fresh = toAdd.toSorted((a, b) => (timeOf(a) ?? 0) - (timeOf(b) ?? 0));
    for (const p of fresh) {
      const entry = { id: randomUUID(), t: timeOf(p), photo: p };
      const at = entry.t === null ? -1 : order.findIndex((o) => o.t !== null && o.t > entry.t);
      order.splice(at === -1 ? order.length : at, 0, entry);
    }

    // A sub-heading / info card placed "after photo X" must not point at a
    // photo that is gone: move it to the nearest earlier photo that stays.
    for (const r of toRemove) {
      let prevId = "";
      for (const o of rows) {
        if (o.id === r.id) break;
        if (!removed.has(o.id)) prevId = o.id;
      }
      for (const table of ["stop_subheadings", "stop_info_cards"]) {
        db.prepare(`UPDATE ${table} SET after_photo_id = ? WHERE stop_id = ? AND after_photo_id = ?`).run(prevId, stop.id, r.id);
      }
    }
    for (const r of toRemove) db.prepare("DELETE FROM stop_photos WHERE id = ?").run(r.id);

    order.forEach((o, position) => {
      if (o.photo) {
        db.prepare(
          `INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included, title, place_label)
           VALUES (?, ?, ?, ?, ?, ?, ?, '', 1, ?, ?)`
        ).run(o.id, stop.id, o.photo.uid, o.photo.thumbHash, o.photo.width || null, o.photo.height || null, position, o.photo.title || "", o.photo.placeLabel || "");
      } else {
        db.prepare("UPDATE stop_photos SET position = ? WHERE id = ?").run(position, o.id);
      }
    });

    // The section's span follows the filter; its heading follows a rename
    // unless the user already gave it a heading of their own.
    db.prepare("UPDATE stops SET place_label = ?, heading = ?, started_at = ?, ended_at = ? WHERE id = ?").run(
      next.title,
      stop.heading === theme.title ? next.title : stop.heading,
      photos.length ? photos[0].takenAt : stop.started_at,
      photos.length ? photos[photos.length - 1].takenAt : stop.ended_at,
      stop.id
    );
  });
  run();
  return { summary: { added: toAdd.length, removed: toRemove.length }, story: getStory(storyId) };
}
