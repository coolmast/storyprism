import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./paths.js";

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, "story-builder.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    album_uid TEXT NOT NULL,
    album_title TEXT NOT NULL,
    title TEXT NOT NULL,
    intro TEXT NOT NULL DEFAULT '',
    outro TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'coastal',
    content_language TEXT NOT NULL DEFAULT 'en',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS stops (
    id TEXT PRIMARY KEY,
    story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    lat REAL,
    lng REAL,
    place_label TEXT,
    started_at TEXT,
    ended_at TEXT,
    heading TEXT NOT NULL DEFAULT '',
    narrative TEXT NOT NULL DEFAULT '',
    research TEXT NOT NULL DEFAULT '',
    pull_quote TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS stop_photos (
    id TEXT PRIMARY KEY,
    stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
    photo_uid TEXT NOT NULL,
    hash TEXT,
    width INTEGER,
    height INTEGER,
    position INTEGER NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    included INTEGER NOT NULL DEFAULT 1,
    featured INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    place_label TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS stop_info_cards (
    id TEXT PRIMARY KEY,
    stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
    place_name TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    facts TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL,
    placement TEXT NOT NULL DEFAULT 'top',
    hero_photo_hash TEXT,
    website_url TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS stop_embeds (
    id TEXT PRIMARY KEY,
    stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_stops_story ON stops(story_id);
  CREATE INDEX IF NOT EXISTS idx_stop_photos_stop ON stop_photos(stop_id);
  CREATE INDEX IF NOT EXISTS idx_stop_embeds_stop ON stop_embeds(stop_id);
  CREATE INDEX IF NOT EXISTS idx_stop_info_cards_stop ON stop_info_cards(stop_id);

  -- Per-photo facts from PhotoPrism used for photobook layout (faces with
  -- positions, labels, capture time, quality); cached, keyed by photo UID.
  CREATE TABLE IF NOT EXISTS photo_insights (
    photo_uid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );

  -- Earlier states of a story (gzipped JSON), taken before it is overwritten;
  -- see storyVersions.js.
  CREATE TABLE IF NOT EXISTS story_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    stops INTEGER NOT NULL DEFAULT 0,
    photos INTEGER NOT NULL DEFAULT 0,
    data BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS story_versions_story ON story_versions(story_id, id);
`);

// "CREATE TABLE IF NOT EXISTS" above only helps on a brand-new database -
// once real stories exist (as they now do), adding a column to that
// statement is a no-op against the already-created table, and every insert
// referencing the new column would start failing with "no such column".
// This is the lightweight alternative to a real migration framework: add
// any new column that's missing from an existing table. Idempotent, so
// it's safe to call unconditionally on every startup.
function ensureColumn(table, column, definition) {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!existing.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn("stop_info_cards", "website_url", "TEXT NOT NULL DEFAULT ''");
ensureColumn("stories", "pdf_layout_pack", "TEXT NOT NULL DEFAULT 'classic'");
ensureColumn("stories", "pdf_paper_size", "TEXT NOT NULL DEFAULT 'a4-portrait'");
// NULL means "automatic" - the story's pack decides this stop's photo
// layout. Non-NULL pins every photo page for this stop to one template.
ensureColumn("stops", "pdf_template_override", "TEXT");
ensureColumn("stories", "book_product", "TEXT NOT NULL DEFAULT 'saal-square-28'");
ensureColumn("stories", "book_layout_pack", "TEXT NOT NULL DEFAULT 'photobook'");
ensureColumn("stops", "book_layout_override", "TEXT");
ensureColumn("stops", "book_spread_counts", "TEXT");
ensureColumn("stories", "book_title_font", "TEXT");
ensureColumn("stories", "book_body_font", "TEXT");
ensureColumn("stories", "book_keep_bursts", "INTEGER NOT NULL DEFAULT 0");
// Photobook: text parts left out of the book, and text size multipliers.
ensureColumn("stories", "book_hide_intro", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("stories", "book_hide_outro", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("stops", "book_hide_text", "INTEGER NOT NULL DEFAULT 0");
// Anne book style: this stop opens on a right-hand page.
ensureColumn("stops", "book_start_right", "INTEGER NOT NULL DEFAULT 0");
// Anne style: how this stop opens. NULL = the normal chapter opener; "tall" =
// one tall photo with the title and story beside it, a photo grid opposite.
ensureColumn("stops", "book_chapter_style", "TEXT");
// A section that starts on the right page: how many photos stand on the left page (the previous section's last ones) and on the right page (its own first ones). NULL = automatic.
ensureColumn("stops", "book_start_left_count", "INTEGER");
ensureColumn("stops", "book_start_right_count", "INTEGER");
// Page 1 of a glued book (CEWE) is used (the intro or the first section opens on it) and new sections start on the right page by default. NOT NULL DEFAULT 0 keeps every existing book exactly as it was; stories created from now on set it to 1.
ensureColumn("stories", "book_first_page", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("stories", "book_first_page_style", "TEXT NOT NULL DEFAULT ''");
// A section the user hid: left out of the book and the preview, everything in it kept.
ensureColumn("stops", "book_hidden", "INTEGER NOT NULL DEFAULT 0");
// Photos on the tall-photo section opener (NULL = automatic).
ensureColumn("stops", "book_chapter_count", "INTEGER");
// Short in-section headings (e.g. one per day of a trip): a line of text
// above the photo grid of the spread nearest to photo_position (0-1).
db.exec(`
  CREATE TABLE IF NOT EXISTS stop_subheadings (
    id TEXT PRIMARY KEY,
    stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    subtitle TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL,
    photo_position REAL NOT NULL DEFAULT 0
  );
`);
// Exact position of an info card / sub-heading: the id of the stop photo it
// follows ('' = before the first photo). NULL = saved before this existed
// (position then comes from photo_position / placement).
ensureColumn("stop_info_cards", "after_photo_id", "TEXT");
ensureColumn("stop_subheadings", "after_photo_id", "TEXT");
ensureColumn("stop_subheadings", "line_placement", "TEXT NOT NULL DEFAULT 'top'");
ensureColumn("stop_subheadings", "style", "TEXT NOT NULL DEFAULT 'line'");
ensureColumn("stop_info_cards", "book_hidden", "INTEGER NOT NULL DEFAULT 0");
// "full" = the info card is a whole double page; "compact" = one page (photo +
// short text) next to a page of the stop's photos - Anne's style only.
ensureColumn("stop_info_cards", "book_size", "TEXT NOT NULL DEFAULT 'full'");
// How many photos a compact card shares its spread with (NULL = automatic).
ensureColumn("stop_info_cards", "book_host_count", "INTEGER");
// Compact card layout: NULL = landscape photo above the text, else 'tall-left' / 'tall-right' (portrait photo on that side of its page, text beside it).
ensureColumn("stop_info_cards", "book_card_style", "TEXT");
ensureColumn("stories", "book_title_scale", "REAL NOT NULL DEFAULT 1");
ensureColumn("stories", "book_body_scale", "REAL NOT NULL DEFAULT 1");
// The query that created this story - re-run later by "check for new
// photos" (storyUpdate.js) to pull in anything imported to PhotoPrism
// since. Empty on stories from before this shipped, which just hides that
// button rather than guessing at a source. source_config is JSON: album
// UIDs, a date range, or a theme plan - whatever that source_type's create
// function originally took as its own arguments.
ensureColumn("stories", "source_type", "TEXT NOT NULL DEFAULT ''");
ensureColumn("stories", "source_config", "TEXT NOT NULL DEFAULT ''");
// Set only for a "Nach Themen" story's stops - the originating theme's own
// id (a label slug, subject UID, trip id, or "leftover-YYYY-MM" for a
// monthly bucket), stable across re-runs of the same theme plan. Lets an
// update match a freshly recomputed theme group back to the existing stop
// holding that theme's edits, the same way a chronological story's stops
// are matched by time range instead.
ensureColumn("stops", "theme_id", "TEXT");
// Per-photo: whether this photo's caption should be typeset into the
// printed photobook (Saal/CEWE) next to it - defaults off for every photo,
// toggled on individually (IncludedPhotoGrid.jsx). Unrelated to the web
// view/deck, which already show every caption unconditionally.
ensureColumn("stop_photos", "book_show_caption", "INTEGER NOT NULL DEFAULT 0");
// Where an info card's own spread lands among its stop's *photo* spreads in
// the photobook, as a fraction (0 = right after the chapter opener, 1 = at
// the very end) - free placement instead of the old fixed top/middle/end
// three-way choice. NULL means "never set" - an old card falls back to a
// placement-derived equivalent (bookPlanner.js) rather than silently
// jumping to a new spot.
ensureColumn("stop_info_cards", "photo_position", "REAL");
// A specific photo to use as the chapter opener's full-bleed backdrop for
// this stop, instead of the automatically best-scoring one - the same idea
// as an info card's own hero photo, just for the stop's chapter spread.
// NULL means "automatic" (the existing backdropScore-based pick).
ensureColumn("stops", "book_chapter_backdrop_hash", "TEXT");
// The photobook cover's own manual picks, story-wide (the cover is a single
// wraparound canvas spanning back/spine/front, built from photos across
// every stop, not just one). NULL/empty means "automatic" for that slot.
// book_cover_backdrop_hash: the one photo used as the full-bleed background
// across the whole wraparound cover. book_cover_cards: JSON array of up to
// 2 hashes (or null entries) for the two small tilted "print" photos on the
// front cover - a null entry there still lets that one slot auto-pick while
// the other is manually chosen.
ensureColumn("stories", "book_cover_backdrop_hash", "TEXT");
ensureColumn("stories", "book_cover_cards", "TEXT");
// Same idea for the intro/outro chapter-style spreads' own backdrop photo -
// automatically picked by default (a spot near the front/back of the trip's
// photos), overridable to a specific photo so the user isn't stuck with a
// pick that happens to duplicate a photo shown right next to it in the
// regular photo grid.
ensureColumn("stories", "intro_backdrop_hash", "TEXT");
ensureColumn("stories", "outro_backdrop_hash", "TEXT");
// Which AI model generates this story's prose (captions, interview replies,
// ghostwriter drafts, notes-import rewriting) - NULL means "use whatever
// the server's own default is" (the balanced level of the provider, ai/models.js),
// so a story never gets stuck on an older default after that changes.
ensureColumn("stories", "ai_text_model", "TEXT");
// Which AI provider (openai | anthropic); NULL = the server's default (ai/index.js).
ensureColumn("stories", "ai_provider", "TEXT");
ensureColumn("stories", "ai_style_prompt", "TEXT");
// A photo shown big on a spread of its own in the book (separate from the older "featured" flag).
ensureColumn("stop_photos", "book_big", "INTEGER NOT NULL DEFAULT 0");
// A photo the user put into a section by hand (from the "not in any section"
// list). Editing the section's filter later never removes such a photo.
ensureColumn("stop_photos", "manual", "INTEGER NOT NULL DEFAULT 0");
