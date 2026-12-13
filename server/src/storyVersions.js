import zlib from "node:zlib";
import { db } from "./db.js";
import { getStory } from "./stories.js";

// Version history of a story. Before a save overwrites the stored story, its
// current state is kept (gzipped JSON): at most one every MIN_INTERVAL_MS while
// the user is just editing, but always when a save removes sections, overwrites
// another tab's version on purpose, or restores an older version - the cases
// where something real can be lost. The newest MAX_VERSIONS are kept.
// A version holds the story as the editor sees it plus the raw photo and
// section rows (title, place, theme id: things the editor does not get), so
// it can bring back photos whose rows have been deleted since.

const num = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const MIN_INTERVAL_MS = num("STORYPRISM_VERSION_MIN_INTERVAL_MS", 3 * 60 * 1000);
const MAX_VERSIONS = num("STORYPRISM_MAX_VERSIONS", 150) || 150;

const lastStmt = db.prepare("SELECT created_at FROM story_versions WHERE story_id = ? ORDER BY id DESC LIMIT 1");
const insertStmt = db.prepare(
  "INSERT INTO story_versions (story_id, created_at, reason, title, stops, photos, data) VALUES (@storyId, @createdAt, @reason, @title, @stops, @photos, @data)"
);
const pruneStmt = db.prepare(
  "DELETE FROM story_versions WHERE story_id = @storyId AND id NOT IN (SELECT id FROM story_versions WHERE story_id = @storyId ORDER BY id DESC LIMIT @keep)"
);

export function snapshotStory(storyId, reason, { always = false } = {}) {
  if (!always) {
    const last = lastStmt.get(storyId);
    if (last && Date.now() - Date.parse(last.created_at) < MIN_INTERVAL_MS) return null;
  }
  const story = getStory(storyId);
  if (!story) return null;
  const rows = {
    stops: db.prepare("SELECT * FROM stops WHERE story_id = ?").all(storyId),
    photos: db.prepare("SELECT p.* FROM stop_photos p JOIN stops s ON s.id = p.stop_id WHERE s.story_id = ?").all(storyId),
  };
  const info = insertStmt.run({
    storyId,
    createdAt: new Date().toISOString(),
    reason,
    title: story.title || "",
    stops: story.stops.length,
    photos: story.stops.reduce((n, s) => n + s.photos.filter((p) => p.included).length, 0),
    data: zlib.gzipSync(JSON.stringify({ story, rows })),
  });
  pruneStmt.run({ storyId, keep: MAX_VERSIONS });
  return Number(info.lastInsertRowid);
}

export function listVersions(storyId) {
  return db
    .prepare("SELECT id, created_at AS createdAt, reason, title, stops, photos FROM story_versions WHERE story_id = ? ORDER BY id DESC")
    .all(storyId);
}

// { id, createdAt, reason, story, rows } or null.
export function getVersion(storyId, versionId) {
  const row = db.prepare("SELECT * FROM story_versions WHERE story_id = ? AND id = ?").get(storyId, versionId);
  if (!row) return null;
  const { story, rows } = JSON.parse(zlib.gunzipSync(row.data).toString("utf8"));
  return { id: row.id, createdAt: row.created_at, reason: row.reason, story, rows };
}
