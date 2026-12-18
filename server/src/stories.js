import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import {
  listAlbums,
  getAlbumPhotos,
  getPhotosByDateRange,
  getPhotosInScope,
  getAlbum,
  getPhotosByLabel,
  getPhotosBySubject,
  getPhotosByQuery,
  thumbUrl,
} from "./photoprism.js";
import { buildItinerary } from "./itinerary.js";
import { DEFAULT_THEME } from "./themes.js";
import { isAllowedEmbedHost, extractEmbedUrl } from "./embeds.js";
import { suggestPlacesForStop, photosMatchingPlace } from "./places.js";
import { DEFAULT_LANGUAGE } from "./i18n.js";
import { BOOK_LAYOUT_PACKS, DEFAULT_BOOK_LAYOUT_PACK } from "./photobook/bookLayoutPacks.js";
import { BOOK_PRODUCTS, DEFAULT_BOOK_PRODUCT } from "./photobook/products.js";
import { SPREAD_LAYOUT_IDS, BOOK_FONTS, CEWE_FONTS } from "./photobook/spreadLayouts.js";
import { parseSpreadCounts, serializeSpreadCounts } from "./photobook/spreadCounts.js";
import { isKnownModelId, PROVIDERS } from "./ai/models.js";

// The AI always returns a full https:// URL when it includes one at all, but
// a human editing/adding this field by hand will often just type
// "example.com" - silently dropping that on save (a strict http(s):// check
// would) defeats the entire point of letting them fix or add a link. Add
// the protocol if it's missing rather than reject, but still refuse
// anything that isn't at least domain-shaped.
// The cover's two manual "print" photo picks - up to 2 slots, each either a
// photo hash (trusted as-is, same as heroPhotoHash/bookChapterBackdropHash -
// no cross-check against the story's actual photos) or null for "let that
// one slot auto-pick".
function parseCoverCards(json) {
  try {
    const v = JSON.parse(json || "[]");
    if (!Array.isArray(v)) return [];
    return v.slice(0, 2).map((h) => (typeof h === "string" && h ? h : null));
  } catch {
    return [];
  }
}

function serializeCoverCards(cards) {
  if (!Array.isArray(cards)) return null;
  const clean = cards.slice(0, 2).map((h) => (typeof h === "string" && h ? h : null));
  while (clean.length && clean.at(-1) == null) clean.pop();
  return clean.length ? JSON.stringify(clean) : null;
}

// Text size multiplier for the printed book (50 %-200 %).
function textScale(value, fallback) {
  const v = Number(value);
  if (Number.isFinite(v) && v >= 0.5 && v <= 2) return Math.round(v * 100) / 100;
  return fallback ?? 1;
}

function validFont(name, fallback) {
  if (name === null) return null;
  if (name && [...BOOK_FONTS, ...CEWE_FONTS].some((f) => f.name === name)) return name;
  return fallback || null;
}

function normalizeWebsiteUrl(url) {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(withProtocol) ? withProtocol : "";
}

const insertStory = db.prepare(`
  INSERT INTO stories (id, album_uid, album_title, title, intro, outro, theme, content_language, source_type, source_config, book_first_page, created_at, updated_at)
  VALUES (@id, @albumUid, @albumTitle, @title, '', '', @theme, @contentLanguage, @sourceType, @sourceConfig, @firstPage, @now, @now)
`);
const insertStop = db.prepare(`
  INSERT INTO stops (id, story_id, position, lat, lng, place_label, started_at, ended_at, heading, narrative, theme_id, book_start_right)
  VALUES (@id, @storyId, @position, @lat, @lng, @placeLabel, @startedAt, @endedAt, @heading, '', @themeId, @startRight)
`);
const insertPhoto = db.prepare(`
  INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included, title, place_label)
  VALUES (@id, @stopId, @photoUid, @hash, @width, @height, @position, '', @included, @title, @placeLabel)
`);

// Stops from a real trip can have 50-100+ photos; defaulting all of them to
// "included" would make the editor an unusable wall of caption boxes.
// Pre-select a spread across the stop's time range so it starts curated,
// and let the user add more. Shared with storyUpdate.js: a brand-new stop
// discovered by "check for new photos" is exactly the same situation a
// freshly-created story's own stop is in, and deserves the same treatment.
const CURATED_PER_STOP = 20;
export function curatedIncluded(photoCount, index) {
  const step = Math.max(1, Math.floor(photoCount / CURATED_PER_STOP));
  return index % step === 0;
}

function insertStops(storyId, stops) {
  stops.forEach((stop, i) => {
    const stopId = randomUUID();
    insertStop.run({
      id: stopId,
      storyId,
      position: i,
      lat: stop.lat,
      lng: stop.lng,
      placeLabel: stop.placeCity || stop.placeLabel || null,
      startedAt: stop.startedAt,
      endedAt: stop.endedAt,
      heading: stop.placeCity || stop.placeLabel || `Stop ${i + 1}`,
      themeId: stop.themeId || null,
      startRight: 1, // new books: sections start on the right page by default
    });

    stop.photos.forEach((p, j) => {
      insertPhoto.run({
        id: randomUUID(),
        stopId,
        photoUid: p.uid,
        hash: p.thumbHash,
        width: p.width || null,
        height: p.height || null,
        position: j,
        included: curatedIncluded(stop.photos.length, j) ? 1 : 0,
        title: p.title || "",
        placeLabel: p.placeLabel || "",
      });
    });
  });
}

// One or several source albums/moments merged into one itinerary - photos
// appearing in more than one selected album (not unusual for PhotoPrism's
// auto "moment" albums, which can overlap a manually-curated one covering
// the same trip) are deduplicated by photo UID before clustering, so a
// shared photo doesn't show up as two stops' worth of the same moment.
export async function createStoryFromAlbums(albumUids, title, contentLanguage = DEFAULT_LANGUAGE) {
  const albums = await listAlbums();
  const selected = albumUids.map((uid) => albums.find((a) => a.uid === uid)).filter(Boolean);
  if (selected.length === 0) throw new Error("Album not found");

  const photoLists = await Promise.all(selected.map((a) => getAlbumPhotos(a.uid)));
  const seen = new Set();
  const photos = [];
  for (const list of photoLists) {
    for (const p of list) {
      if (seen.has(p.uid)) continue;
      seen.add(p.uid);
      photos.push(p);
    }
  }
  const stops = buildItinerary(photos);

  const storyId = randomUUID();
  const now = new Date().toISOString();
  const defaultTitle = selected.map((a) => a.title).join(" + ");
  const storyTitle = (title || "").trim() || defaultTitle;

  const tx = db.transaction(() => {
    insertStory.run({
      firstPage: 1,
      id: storyId,
      // Only meaningful (and only ever used) as a "look the album back up"
      // reference, which stops making sense once a story merges more than
      // one - see createStoryFromDateRange's album_uid below for the same
      // "no single source album" sentinel.
      albumUid: selected.length === 1 ? selected[0].uid : "",
      albumTitle: storyTitle,
      title: storyTitle,
      theme: DEFAULT_THEME,
      contentLanguage,
      sourceType: "albums",
      sourceConfig: JSON.stringify({ albumUids }),
      now,
    });
    insertStops(storyId, stops);
  });
  tx();

  return getStory(storyId);
}

// For trips that don't fit a single album or PhotoPrism "moment" - crossing
// New Year's (splits across two yearly moments) or spanning several
// countries. Not backed by any one PhotoPrism album, so album_uid is left
// empty rather than added as a nullable column - the schema has no
// migration mechanism, and an empty string is a fine "no source album"
// sentinel given album_uid is only ever used to look the album back up,
// which a date-range story has no reason to do.
export async function createStoryFromDateRange(from, to, title, contentLanguage = DEFAULT_LANGUAGE) {
  const photos = await getPhotosByDateRange(from, to);
  const stops = buildItinerary(photos);

  const storyId = randomUUID();
  const now = new Date().toISOString();
  const storyTitle = (title || "").trim() || `Trip ${from} – ${to}`;

  const tx = db.transaction(() => {
    insertStory.run({
      firstPage: 1,
      id: storyId,
      albumUid: "",
      albumTitle: storyTitle,
      title: storyTitle,
      theme: DEFAULT_THEME,
      contentLanguage,
      sourceType: "date_range",
      sourceConfig: JSON.stringify({ from, to }),
      now,
    });
    insertStops(storyId, stops);
  });
  tx();

  return getStory(storyId);
}

// "Yearbook" mode: instead of one chronological itinerary, a date range's
// photos are split into theme sections cherry-picked one at a time in the
// editor's Add Section panel (see ThemeSectionPanel.jsx / addThemeToStory in
// storyUpdate.js) from suggested candidates (see photoThemes.js), hand-typed
// custom date sub-ranges - just a type: "trip" theme whose from/to came from
// the user instead of detection - or a free-text PhotoPrism search
// (type: "query", see getPhotosByQuery in photoprism.js). Themes are ordered
// trip -> content -> person -> query regardless of the order they were
// added in, and a "leftover" pseudo-theme (added via the panel's "Add
// remaining photos" button, not a real theme to fetch) appends one ordinary
// chronological tail, by month, for whatever no added theme claimed. A photo
// can belong to more than one selected theme (an "airport" beach-vacation
// shot can be both the trip and a "Beach" content theme) - intentional
// per-theme duplication, not deduped against other themes - but only ever
// appears once more, in the leftover tail, if no theme claimed it at all
// and the leftover pseudo-theme was added. This function is called fresh on
// every single "add section" click with the story's current theme list plus
// the one just added - reconcileThemePlan (storyUpdate.js) matches the
// result back against already-existing stops by theme_id so only the
// genuinely new stop/photos get written.
// A popular label (or a long vacation) can pull in far more photos than
// any one book section should reasonably hold - a "Camping" theme matched
// 405 photos across one real 9-month range, ballooning that one story to
// >1MB and tripping a reverse proxy's request-size limit on export. Rather
// than dropping the overflow, only the evenly-sampled highlights become
// this theme's own section; the rest are left unclaimed, so they still
// show up in whichever chronological stop they naturally belong to
// instead of vanishing - same "nothing is silently dropped" guarantee,
// just not all under this one heading.
export const MAX_THEME_STOP_PHOTOS = 120;

export function sampleEvenly(photos, max) {
  if (photos.length <= max) return photos;
  const step = photos.length / max;
  const sampled = [];
  for (let i = 0; i < max; i++) {
    sampled.push(photos[Math.floor(i * step)]);
  }
  return sampled;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// buildItinerary's per-stop clustering (a few hours/km apart = a new stop)
// is tuned for telling apart the distinct legs of *one* trip - across a
// whole yearbook range it does something different and much less useful:
// every separate errand/outing anywhere in a family's home city over 9
// months becomes its own stop, one real case going from a reasonable-
// sounding "31 stops" (only because photo fetching was silently truncated
// to April - see getPhotosByDateRange) to 100+ once that was fixed and the
// whole year was actually considered. That also matches what was actually
// asked for: "I'd put leftovers in *a* chronological section" - singular,
// not a rediscovered day-by-day itinerary. One section per calendar month
// is simple, predictable (at most 12 for a full year), and keeps a
// yearbook's non-thematic content readable as a monthly diary instead of
// a wall of tiny same-city stops.
function groupLeftoverByMonth(photos) {
  const sorted = photos.toSorted((a, b) => new Date(a.takenAt) - new Date(b.takenAt));
  const byMonth = new Map();
  for (const p of sorted) {
    const key = p.takenAt.slice(0, 7); // YYYY-MM
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(p);
  }
  return [...byMonth.entries()].map(([key, monthPhotos]) => {
    const [year, month] = key.split("-");
    return {
      photos: monthPhotos,
      lat: null,
      lng: null,
      placeLabel: `${MONTH_NAMES[Number(month) - 1]} ${year}`,
      placeCity: null,
      startedAt: monthPhotos[0].takenAt,
      endedAt: monthPhotos[monthPhotos.length - 1].takenAt,
      themeId: `leftover-${key}`,
    };
  });
}

// Which photos one theme section matches within the story's pool (`scope`),
// before the per-section cap/sorting. `rangePhotos` is the whole pool
// (getPhotosInScope) - trips and places are slices of it, the rest ask
// PhotoPrism directly. Returns null for a theme type it doesn't know.
// Shared by planThemeStops (what the book contains) and the add-section
// preview (what a section *would* add), so the two can never disagree.
export async function photosForTheme(theme, scope, rangePhotos) {
  if (theme.type === "trip") {
    const fromMs = new Date(`${theme.from}T00:00:00Z`).getTime();
    const toMs = new Date(`${theme.to}T23:59:59.999Z`).getTime();
    return rangePhotos.filter((p) => {
      const t = new Date(p.takenAt).getTime();
      return t >= fromMs && t <= toMs;
    });
  }
  if (theme.type === "content") return getPhotosByLabel(theme.slug, scope);
  if (theme.type === "person") return getPhotosBySubject(theme.subjectUid, scope);
  if (theme.type === "place") return rangePhotos.filter((p) => p.placeCity === theme.city);
  if (theme.type === "query") return getPhotosByQuery(theme.query, scope);
  return null;
}

// `scope` is the story's own source_config: { from, to } for a date-ranged
// yearbook, { albumUid } for an album-based one - either way plus `themes`.
export async function planThemeStops(scope) {
  const { themes } = scope;
  const rangePhotos = await getPhotosInScope(scope);
  const claimed = new Set();
  const themeStops = [];

  // "leftover" is a pseudo-theme, not a real one to fetch: it means "also
  // work out the by-month catch-all for whatever the *other* themes below
  // don't claim" (see below). Added explicitly by the editor's "Add
  // remaining photos" action - a yearbook built by cherry-picking sections
  // one at a time has no automatic catch-all otherwise, unlike the original
  // all-at-once design this replaced.
  const realThemes = themes.filter((t) => t.type !== "leftover");
  const wantsLeftover = themes.some((t) => t.type === "leftover");

  const typeOrder = { trip: 0, place: 1, content: 2, person: 3, query: 4 };
  const orderedThemes = realThemes.toSorted((a, b) => (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9));

  for (const theme of orderedThemes) {
    let photos = await photosForTheme(theme, scope, rangePhotos);
    if (!photos || photos.length === 0) continue;

    photos = photos.toSorted((a, b) => new Date(a.takenAt) - new Date(b.takenAt));
    photos = sampleEvenly(photos, MAX_THEME_STOP_PHOTOS);
    for (const p of photos) claimed.add(p.uid);
    themeStops.push({
      photos,
      lat: null,
      lng: null,
      placeLabel: theme.title,
      placeCity: null,
      startedAt: photos[0].takenAt,
      endedAt: photos[photos.length - 1].takenAt,
      themeId: theme.id,
    });
  }

  // Deliberately *not* capped like the theme stops above: there's no
  // further fallback tier left for a leftover photo to land in, so capping
  // it here would actually drop it from the story rather than just move it
  // - unlike the theme cap, where the overflow still shows up in whichever
  // month it belongs to. A busy month can still run large, but every one
  // of its photos is genuinely in the book somewhere.
  const leftoverStops = wantsLeftover ? groupLeftoverByMonth(rangePhotos.filter((p) => !claimed.has(p.uid))) : [];
  const allStops = [...themeStops, ...leftoverStops];

  // Same shape buildItinerary itself returns, so the New Story preview
  // (ItineraryMap/StopList) can render theme-plan stops with zero changes -
  // plus themeId, ignored by that preview, which is what lets a later
  // "check for new photos" match a freshly recomputed group back to the
  // existing stop that holds its narrative/heading edits (storyUpdate.js).
  return allStops.map((s, i) => ({
    index: i,
    lat: s.lat,
    lng: s.lng,
    placeLabel: s.placeLabel,
    placeCity: s.placeCity,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    photoCount: s.photos.length,
    photos: s.photos,
    themeId: s.themeId,
  }));
}

// Starts completely empty - just the date range remembered as the story's
// source. Sections are added one at a time afterward, in the editor's "Add
// section" panel (ThemeSectionPanel.jsx / addThemeToStory in
// storyUpdate.js), which reuses this same date range for every candidate it
// suggests. This replaced picking every theme upfront on the New Story
// page: cherry-picking sections while already looking at the book in
// progress (and being able to preview/undo one at a time) works better than
// committing to a whole plan before seeing any of it.
export async function createStoryFromThemePlan({ from, to, title, contentLanguage = DEFAULT_LANGUAGE }) {
  const storyId = randomUUID();
  const now = new Date().toISOString();
  const storyTitle = (title || "").trim() || `Yearbook ${from} – ${to}`;

  insertStory.run({
      firstPage: 1,
    id: storyId,
    albumUid: "",
    albumTitle: storyTitle,
    title: storyTitle,
    theme: DEFAULT_THEME,
    contentLanguage,
    sourceType: "theme_plan",
    sourceConfig: JSON.stringify({ from, to, themes: [] }),
    now,
  });

  return getStory(storyId);
}

// "Nach Album" yearbook: same empty-start, add-sections-one-at-a-time flow as
// createStoryFromThemePlan above, but the pool of photos is one PhotoPrism
// album instead of a date range - so sections (a city, a label, a person, a
// trip, a hand-typed search) are carved out of that album's current
// contents, and "check for new photos" re-reads the album.
export async function createStoryFromAlbumPlan({ albumUid, title, contentLanguage = DEFAULT_LANGUAGE }) {
  if (!albumUid) throw new Error("albumUid is required");
  const album = await getAlbum(albumUid);
  const storyId = randomUUID();
  const now = new Date().toISOString();
  const storyTitle = (title || "").trim() || album.title;

  insertStory.run({
      firstPage: 1,
    id: storyId,
    albumUid,
    albumTitle: album.title,
    title: storyTitle,
    theme: DEFAULT_THEME,
    contentLanguage,
    sourceType: "album_plan",
    sourceConfig: JSON.stringify({ albumUid, albumTitle: album.title, themes: [] }),
    now,
  });

  return getStory(storyId);
}

export function listStories() {
  return db
    .prepare(
      `SELECT s.id, s.album_uid as albumUid, s.album_title as albumTitle, s.title,
              s.updated_at as updatedAt,
              (SELECT COUNT(*) FROM stops WHERE story_id = s.id) as stopCount
       FROM stories s ORDER BY s.updated_at DESC`
    )
    .all();
}

export function getStory(id) {
  const story = db.prepare("SELECT * FROM stories WHERE id = ?").get(id);
  if (!story) return null;

  const stops = db
    .prepare("SELECT * FROM stops WHERE story_id = ? ORDER BY position")
    .all(id);

  const photoStmt = db.prepare(
    "SELECT * FROM stop_photos WHERE stop_id = ? ORDER BY position"
  );
  const embedStmt = db.prepare(
    "SELECT * FROM stop_embeds WHERE stop_id = ? ORDER BY position"
  );
  const subheadingStmt = db.prepare("SELECT * FROM stop_subheadings WHERE stop_id = ? ORDER BY position");
  const infoCardStmt = db.prepare(
    "SELECT * FROM stop_info_cards WHERE stop_id = ? ORDER BY position"
  );

  return {
    id: story.id,
    albumUid: story.album_uid,
    albumTitle: story.album_title,
    title: story.title,
    intro: story.intro,
    outro: story.outro,
    theme: story.theme,
    contentLanguage: story.content_language,
    // Non-empty only for a story created from a saved search (album(s), a
    // date range, or a theme plan) - what "check for new photos" needs to
    // exist at all (storyUpdate.js). Empty for anything older than that
    // feature, which just hides the button rather than guessing at a source.
    sourceType: story.source_type || "",
    // Parsed, not the raw JSON string - the editor's "Add section" panel
    // (theme_plan only) needs the story's own from/to to scope its
    // suggestions, and its already-added `themes` to filter them out of
    // that list, without callers having to know this is stringified JSON.
    sourceConfig: story.source_config ? JSON.parse(story.source_config) : null,
    bookProduct: story.book_product,
    bookLayoutPack: story.book_layout_pack,
    bookTitleFont: story.book_title_font || null,
    bookBodyFont: story.book_body_font || null,
    bookKeepBursts: !!story.book_keep_bursts,
    bookFirstPage: !!story.book_first_page,
    bookFirstPageStyle: story.book_first_page_style === "tall" ? "tall" : "",
    bookHideIntro: !!story.book_hide_intro,
    bookHideOutro: !!story.book_hide_outro,
    bookTitleScale: story.book_title_scale ?? 1,
    bookBodyScale: story.book_body_scale ?? 1,
    bookCoverBackdropHash: story.book_cover_backdrop_hash || null,
    bookCoverCards: parseCoverCards(story.book_cover_cards),
    introBackdropHash: story.intro_backdrop_hash || null,
    outroBackdropHash: story.outro_backdrop_hash || null,
    // NULL means "server default" (the balanced level, ai/models.js)
    // - not resolved to a concrete id here, so the editor's picker can show
    // its own "Automatic (<current default>)" option truthfully.
    aiTextModel: story.ai_text_model || null,
    // NULL = the server's default provider (see ai/index.js).
    aiProvider: story.ai_provider || null,
    aiStylePrompt: story.ai_style_prompt || null,
    createdAt: story.created_at,
    updatedAt: story.updated_at,
    stops: stops.map((s) => {
      const photoRows = photoStmt.all(s.id);
      const includedRows = photoRows.filter((p) => p.included);

      return {
        id: s.id,
        themeId: s.theme_id || null,
        position: s.position,
        lat: s.lat,
        lng: s.lng,
        placeLabel: s.place_label,
        startedAt: s.started_at,
        endedAt: s.ended_at,
        heading: s.heading,
        narrative: s.narrative,
        research: s.research,
        pullQuote: s.pull_quote,
        bookLayoutOverride: s.book_layout_override || null,
        bookSpreadCounts: parseSpreadCounts(s.book_spread_counts),
        bookHideText: !!s.book_hide_text,
        bookStartRight: !!s.book_start_right,
        bookChapterStyle: s.book_chapter_style === "tall" ? "tall" : null,
        bookStartLeftCount: s.book_start_left_count >= 1 ? s.book_start_left_count : null,
        bookStartRightCount: s.book_start_right_count >= 1 ? s.book_start_right_count : null,
        bookChapterCount: s.book_chapter_count >= 1 ? s.book_chapter_count : null,
        bookHidden: !!s.book_hidden,
        bookChapterBackdropHash: s.book_chapter_backdrop_hash || null,
        suggestedPlaces: suggestPlacesForStop(
          includedRows.map((p) => ({ title: p.title, placeLabel: p.place_label }))
        ),
        photos: photoRows.map((p) => ({
          id: p.id,
          photoUid: p.photo_uid,
          hash: p.hash || null,
          thumbUrl: p.hash ? thumbUrl(p.hash, "fit_720") : null,
          fullUrl: p.hash ? thumbUrl(p.hash, "fit_2048") : null,
          width: p.width,
          height: p.height,
          position: p.position,
          caption: p.caption,
          included: !!p.included,
          featured: !!p.featured,
          bookBig: !!p.book_big,
          bookShowCaption: !!p.book_show_caption,
        })),
        embeds: embedStmt.all(s.id).map((e) => ({
          id: e.id,
          provider: e.provider,
          url: e.url,
          title: e.title,
        })),
        subheadings: subheadingStmt.all(s.id).map((h) => ({
          id: h.id,
          title: h.title,
          subtitle: h.subtitle,
          style: ["tile", "side", "rect"].includes(h.style) ? h.style : "line",
          afterPhotoId: h.after_photo_id ?? null,
          photoPosition: h.photo_position,
        })),
        infoCards: infoCardStmt.all(s.id).map((c) => ({
          id: c.id,
          bookHidden: !!c.book_hidden,
          bookSize: c.book_size === "compact" ? "compact" : "full",
          bookHostCount: c.book_host_count >= 2 ? c.book_host_count : null,
          bookCardStyle: c.book_card_style === "tall-left" || c.book_card_style === "tall-right" ? c.book_card_style : null,
          placeName: c.place_name,
          subtitle: c.subtitle,
          summary: c.summary,
          facts: JSON.parse(c.facts || "[]"),
          placement: c.placement || "top",
          // Fraction of the way through the stop's own photo spreads (0-1);
          // null on a card from before free placement shipped, which
          // bookPlanner.js falls back to deriving from `placement` above
          // instead of silently relocating it.
          afterPhotoId: c.after_photo_id ?? null,
          photoPosition: c.photo_position ?? null,
          // Both the raw hash and its derived thumb URL: updateStory's save
          // path reads heroPhotoHash back from whatever the client sends, so
          // omitting it here would silently wipe every existing hero photo
          // on the next save of a stop the user never touched the hero
          // picker for at all - found by reproducing exactly that.
          heroPhotoHash: c.hero_photo_hash || null,
          heroPhotoUrl: c.hero_photo_hash ? thumbUrl(c.hero_photo_hash, "fit_1280") : null,
          websiteUrl: c.website_url || "",
        })),
      };
    }),
  };
}

const updateStoryStmt = db.prepare(
  "UPDATE stories SET title = @title, intro = @intro, outro = @outro, theme = @theme, content_language = @contentLanguage, book_product = @bookProduct, book_layout_pack = @bookLayoutPack, book_title_font = @bookTitleFont, book_body_font = @bookBodyFont, book_keep_bursts = @bookKeepBursts, book_first_page = @bookFirstPage, book_first_page_style = @bookFirstPageStyle, book_hide_intro = @bookHideIntro, book_hide_outro = @bookHideOutro, book_title_scale = @bookTitleScale, book_body_scale = @bookBodyScale, book_cover_backdrop_hash = @bookCoverBackdropHash, book_cover_cards = @bookCoverCards, intro_backdrop_hash = @introBackdropHash, outro_backdrop_hash = @outroBackdropHash, ai_text_model = @aiTextModel, ai_provider = @aiProvider, ai_style_prompt = @aiStylePrompt, updated_at = @now WHERE id = @id"
);
// Upsert, not a plain UPDATE: the editor can now create brand-new stops
// client-side (splitting one stop into two, or adding a blank section) and
// send them back with a client-generated id that doesn't exist in the
// database yet - a plain UPDATE would silently affect 0 rows for those.
// Position is included so inserting a stop in the middle (or reordering)
// is reflected, same as photos already work.
const upsertStopStmt = db.prepare(`
  INSERT INTO stops (id, story_id, position, lat, lng, place_label, started_at, ended_at, heading, narrative, research, pull_quote, book_layout_override, book_spread_counts, book_hide_text, book_chapter_backdrop_hash, book_start_right, book_chapter_style, book_start_left_count, book_start_right_count, book_chapter_count, book_hidden)
  VALUES (@id, @storyId, @position, @lat, @lng, @placeLabel, @startedAt, @endedAt, @heading, @narrative, @research, @pullQuote, @bookLayoutOverride, @bookSpreadCounts, @bookHideText, @bookChapterBackdropHash, @bookStartRight, @bookChapterStyle, @bookStartLeftCount, @bookStartRightCount, @bookChapterCount, @bookHidden)
  ON CONFLICT(id) DO UPDATE SET
    position = excluded.position,
    lat = excluded.lat,
    lng = excluded.lng,
    place_label = excluded.place_label,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    heading = excluded.heading,
    narrative = excluded.narrative,
    research = excluded.research,
    pull_quote = excluded.pull_quote,
    book_layout_override = excluded.book_layout_override,
    book_spread_counts = excluded.book_spread_counts,
    book_hide_text = excluded.book_hide_text,
    book_start_right = excluded.book_start_right,
    book_chapter_style = excluded.book_chapter_style,
    book_start_left_count = excluded.book_start_left_count,
    book_start_right_count = excluded.book_start_right_count,
    book_chapter_count = excluded.book_chapter_count,
    book_hidden = excluded.book_hidden,
    book_chapter_backdrop_hash = excluded.book_chapter_backdrop_hash
`);
// Matched by id alone (a photo's id is globally unique, not just within its
// stop) and stop_id is now part of the SET clause, not the WHERE - splitting
// a stop moves some of its photos to a newly-created stop, which means the
// row's stop_id itself needs to change. Matching by "id AND stop_id" (the
// old query) would silently no-op for exactly that move, since the row's
// *current* stop_id in the database is the old one.
const updatePhotoStmt = db.prepare(
  "UPDATE stop_photos SET stop_id = @stopId, caption = @caption, included = @included, featured = @featured, book_big = @bookBig, book_show_caption = @bookShowCaption, position = @position WHERE id = @id"
);
const clearFeaturedStmt = db.prepare(
  "UPDATE stop_photos SET featured = 0 WHERE stop_id = @stopId"
);
const deleteEmbedsStmt = db.prepare("DELETE FROM stop_embeds WHERE stop_id = @stopId");
const insertEmbedStmt = db.prepare(`
  INSERT INTO stop_embeds (id, stop_id, provider, url, title, position)
  VALUES (@id, @stopId, @provider, @url, @title, @position)
`);
const deleteInfoCardsStmt = db.prepare("DELETE FROM stop_info_cards WHERE stop_id = @stopId");
const deleteSubheadingsStmt = db.prepare("DELETE FROM stop_subheadings WHERE stop_id = @stopId");
const insertSubheadingStmt = db.prepare(`
  INSERT INTO stop_subheadings (id, stop_id, title, subtitle, position, photo_position, style, after_photo_id)
  VALUES (@id, @stopId, @title, @subtitle, @position, @photoPosition, @style, @afterPhotoId)
`);
const insertInfoCardStmt = db.prepare(`
  INSERT INTO stop_info_cards (id, stop_id, place_name, subtitle, summary, facts, position, placement, photo_position, hero_photo_hash, website_url, book_hidden, book_size, book_host_count, book_card_style, after_photo_id)
  VALUES (@id, @stopId, @placeName, @subtitle, @summary, @facts, @position, @placement, @photoPosition, @heroPhotoHash, @websiteUrl, @bookHidden, @bookSize, @bookHostCount, @bookCardStyle, @afterPhotoId)
`);
const touchStoryStmt = db.prepare("UPDATE stories SET updated_at = @now WHERE id = @id");

// `restore` (storyVersions.getVersion): the save brings back an older version.
// The editor sends the version as its draft; photos whose rows were deleted
// since are re-created from the version's raw rows, and each section holds
// exactly the photos the draft lists.
export function updateStory(id, data, { restore = null } = {}) {
  const existing = getStory(id);
  if (!existing) return null;
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    updateStoryStmt.run({
      id,
      title: data.title ?? existing.title,
      intro: data.intro ?? existing.intro,
      outro: data.outro ?? existing.outro,
      theme: data.theme ?? existing.theme,
      contentLanguage: data.contentLanguage ?? existing.contentLanguage,
      bookProduct:
        data.bookProduct in BOOK_PRODUCTS ? data.bookProduct : existing.bookProduct || DEFAULT_BOOK_PRODUCT,
      bookLayoutPack:
        data.bookLayoutPack in BOOK_LAYOUT_PACKS
          ? data.bookLayoutPack
          : existing.bookLayoutPack || DEFAULT_BOOK_LAYOUT_PACK,
      bookTitleFont: validFont(data.bookTitleFont, existing.bookTitleFont),
      bookBodyFont: validFont(data.bookBodyFont, existing.bookBodyFont),
      bookKeepBursts: (data.bookKeepBursts ?? existing.bookKeepBursts) ? 1 : 0,
      bookFirstPage: (data.bookFirstPage ?? existing.bookFirstPage) ? 1 : 0,
      bookFirstPageStyle: (data.bookFirstPageStyle ?? existing.bookFirstPageStyle) === "tall" ? "tall" : "",
      bookHideIntro: (data.bookHideIntro ?? existing.bookHideIntro) ? 1 : 0,
      bookHideOutro: (data.bookHideOutro ?? existing.bookHideOutro) ? 1 : 0,
      bookTitleScale: textScale(data.bookTitleScale, existing.bookTitleScale),
      bookBodyScale: textScale(data.bookBodyScale, existing.bookBodyScale),
      bookCoverBackdropHash:
        data.bookCoverBackdropHash !== undefined
          ? data.bookCoverBackdropHash || null
          : existing.bookCoverBackdropHash,
      bookCoverCards: serializeCoverCards(
        data.bookCoverCards !== undefined ? data.bookCoverCards : existing.bookCoverCards
      ),
      introBackdropHash:
        data.introBackdropHash !== undefined ? data.introBackdropHash || null : existing.introBackdropHash,
      outroBackdropHash:
        data.outroBackdropHash !== undefined ? data.outroBackdropHash || null : existing.outroBackdropHash,
      // NULL ("automatic") is itself a valid choice here, not just a
      // fallback - so an empty/unrecognized value clears to NULL rather
      // than being forced onto some specific hardcoded model id.
      aiTextModel:
        data.aiTextModel !== undefined
          ? data.aiTextModel && isKnownModelId(data.aiTextModel)
            ? data.aiTextModel
            : null
          : existing.aiTextModel,
      aiProvider:
        data.aiProvider !== undefined ? (PROVIDERS[data.aiProvider] ? data.aiProvider : null) : existing.aiProvider,
      // null = the built-in default prompt; cap the length of a custom one.
      aiStylePrompt:
        data.aiStylePrompt !== undefined
          ? typeof data.aiStylePrompt === "string" && data.aiStylePrompt.trim()
            ? data.aiStylePrompt.trim().slice(0, 4000)
            : null
          : existing.aiStylePrompt,
      now,
    });

    const stopsData = data.stops ?? [];
    stopsData.forEach((stop, stopIndex) => {
      upsertStopStmt.run({
        id: stop.id,
        storyId: id,
        position: stopIndex,
        lat: stop.lat ?? null,
        lng: stop.lng ?? null,
        placeLabel: stop.placeLabel ?? null,
        startedAt: stop.startedAt ?? null,
        endedAt: stop.endedAt ?? null,
        bookLayoutOverride: SPREAD_LAYOUT_IDS.includes(stop.bookLayoutOverride) ? stop.bookLayoutOverride : null,
        bookSpreadCounts: serializeSpreadCounts(stop.bookSpreadCounts),
        bookHideText: stop.bookHideText ? 1 : 0,
        bookStartRight: stop.bookStartRight ? 1 : 0,
        bookChapterStyle: stop.bookChapterStyle === "tall" ? "tall" : null,
        bookStartLeftCount: Number.isInteger(stop.bookStartLeftCount) && stop.bookStartLeftCount >= 1 ? Math.min(stop.bookStartLeftCount, 12) : null,
        bookStartRightCount: Number.isInteger(stop.bookStartRightCount) && stop.bookStartRightCount >= 1 ? Math.min(stop.bookStartRightCount, 12) : null,
        bookChapterCount: Number.isInteger(stop.bookChapterCount) && stop.bookChapterCount >= 1 ? Math.min(stop.bookChapterCount, 12) : null,
        bookHidden: stop.bookHidden ? 1 : 0,
        bookChapterBackdropHash: stop.bookChapterBackdropHash || null,
        heading: stop.heading ?? "",
        narrative: stop.narrative ?? "",
        research: stop.research ?? "",
        pullQuote: stop.pullQuote ?? "",
      });
      // Only one featured photo per stop: clear, then set the one the
      // client marked (if any), rather than trusting every row's flag.
      clearFeaturedStmt.run({ stopId: stop.id });
      // Position comes from array order, not a client-sent field: the
      // editor's drag-to-reorder just reorders this array client-side.
      if (!restore) (stop.photos ?? []).forEach((photo, index) => {
        updatePhotoStmt.run({
          id: photo.id,
          stopId: stop.id,
          caption: photo.caption ?? "",
          included: photo.included === false ? 0 : 1,
          featured: photo.featured ? 1 : 0,
          bookBig: photo.bookBig ? 1 : 0,
          bookShowCaption: photo.bookShowCaption ? 1 : 0,
          position: index,
        });
      });

      // Full-replace rather than diff/upsert: the list is short, and this
      // avoids needing to reconcile client-generated vs server-generated
      // ids for a field with no other references.
      deleteEmbedsStmt.run({ stopId: stop.id });
      (stop.embeds ?? [])
        // The editor already extracts a plain URL out of a pasted embed
        // snippet before this ever reaches the API - re-run it here too, so
        // a raw <iframe>/<a> snippet saved by any other client still ends
        // up as a clean url instead of being silently dropped below.
        .map((e) => ({ ...e, url: extractEmbedUrl(e.url) }))
        .filter((e) => e.url && isAllowedEmbedHost(e.url))
        .forEach((embed, index) => {
          insertEmbedStmt.run({
            id: randomUUID(),
            stopId: stop.id,
            provider: embed.provider || "Route",
            url: embed.url,
            title: embed.title || "",
            position: index,
          });
        });

      deleteSubheadingsStmt.run({ stopId: stop.id });
      (stop.subheadings ?? []).forEach((h, index) => {
        if (!String(h.title || "").trim()) return;
        insertSubheadingStmt.run({
          id: typeof h.id === "string" && /^[0-9a-f-]{36}$/i.test(h.id) ? h.id : randomUUID(),
          stopId: stop.id,
          title: String(h.title).trim(),
          subtitle: String(h.subtitle || "").trim(),
          style: ["tile", "side", "rect"].includes(h.style) ? h.style : "line",
          afterPhotoId: typeof h.afterPhotoId === "string" ? h.afterPhotoId : null,
          position: index,
          photoPosition:
            typeof h.photoPosition === "number" && Number.isFinite(h.photoPosition)
              ? Math.max(0, Math.min(1, h.photoPosition))
              : 0,
        });
      });

      deleteInfoCardsStmt.run({ stopId: stop.id });
      (stop.infoCards ?? []).forEach((card, index) => {
        insertInfoCardStmt.run({
          // Keep a card's id across saves (the book's per-card settings and
          // the editor refer to it); only new cards get a fresh one.
          id: typeof card.id === "string" && /^[0-9a-f-]{36}$/i.test(card.id) ? card.id : randomUUID(),
          bookHidden: card.bookHidden ? 1 : 0,
          bookSize: card.bookSize === "compact" ? "compact" : "full",
          bookHostCount: Number.isInteger(card.bookHostCount) && card.bookHostCount >= 2 ? Math.min(card.bookHostCount, 12) : null,
          bookCardStyle: card.bookCardStyle === "tall-left" || card.bookCardStyle === "tall-right" ? card.bookCardStyle : null,
          afterPhotoId: typeof card.afterPhotoId === "string" ? card.afterPhotoId : null,
          stopId: stop.id,
          placeName: card.placeName || "",
          subtitle: card.subtitle || "",
          summary: card.summary || "",
          facts: JSON.stringify(card.facts || []),
          position: index,
          placement: ["top", "middle", "end"].includes(card.placement) ? card.placement : "top",
          photoPosition:
            typeof card.photoPosition === "number" && Number.isFinite(card.photoPosition)
              ? Math.max(0, Math.min(1, card.photoPosition))
              : null,
          heroPhotoHash: card.heroPhotoHash || null,
          // Re-validated here too, not just at generation time - never trust
          // a client-supplied string as a safe link target without a check.
          websiteUrl: normalizeWebsiteUrl(card.websiteUrl),
        });
      });
    });

    if (restore) {
      const rawPhotos = new Map(restore.rows.photos.map((r) => [r.id, r]));
      const rawStops = new Map(restore.rows.stops.map((r) => [r.id, r]));
      const hasPhoto = db.prepare("SELECT 1 FROM stop_photos WHERE id = ?");
      const insertRaw = db.prepare(
        "INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included, title, place_label, manual) VALUES (@id, @stopId, @photoUid, @hash, @width, @height, 0, '', 1, @title, @placeLabel, @manual)"
      );
      for (const stop of stopsData) {
        const raw = rawStops.get(stop.id);
        if (raw) db.prepare("UPDATE stops SET theme_id = ? WHERE id = ?").run(raw.theme_id ?? null, stop.id);
        (stop.photos ?? []).forEach((photo, index) => {
          if (!hasPhoto.get(photo.id)) {
            const r = rawPhotos.get(photo.id);
            if (!r) return;
            insertRaw.run({ id: r.id, stopId: stop.id, photoUid: r.photo_uid, hash: r.hash, width: r.width, height: r.height, title: r.title || "", placeLabel: r.place_label || "", manual: r.manual ? 1 : 0 });
          }
          updatePhotoStmt.run({
            id: photo.id,
            stopId: stop.id,
            caption: photo.caption ?? "",
            included: photo.included === false ? 0 : 1,
            featured: photo.featured ? 1 : 0,
            bookBig: photo.bookBig ? 1 : 0,
            bookShowCaption: photo.bookShowCaption ? 1 : 0,
            position: index,
          });
        });
        const listed = (stop.photos ?? []).map((p) => p.id);
        db.prepare(`DELETE FROM stop_photos WHERE stop_id = ? AND id NOT IN (${listed.map(() => "?").join(",") || "NULL"})`).run(stop.id, ...listed);
      }
      db.prepare("UPDATE stories SET source_config = ? WHERE id = ?").run(restore.story.sourceConfig ? JSON.stringify(restore.story.sourceConfig) : null, id);
    }

    // Prune stops no longer present (e.g. a "remove section" the user
    // triggered client-side) - guarded on a non-empty array so a client
    // bug or bad payload that sends no stops at all can't wipe every stop
    // in the story.
    if (stopsData.length > 0) {
      const keepIds = stopsData.map((s) => s.id);
      db.prepare(
        `DELETE FROM stops WHERE story_id = ? AND id NOT IN (${keepIds.map(() => "?").join(",")})`
      ).run(id, ...keepIds);
    }

    touchStoryStmt.run({ id, now });
  });
  tx();

  return getStory(id);
}

// For the info card hero-image picker: which of this stop's photos are the
// ones that actually signaled this place name, so the user picks from a
// short relevant set instead of the whole stop. That name match only works
// for cards created from a suggestion chip (the name came from a photo's
// own PlaceLabel/title in the first place); a card added by typing an
// arbitrary name - "Eiffel Tower", a restaurant, ... - won't match any
// photo's metadata at all, so fall back to every photo in the section
// rather than leaving the picker empty.
export function getMatchingPhotosForPlace(stopId, placeName) {
  const rows = db
    .prepare("SELECT hash, title, place_label FROM stop_photos WHERE stop_id = ? AND hash IS NOT NULL")
    .all(stopId);
  const photos = rows.map((r) => ({ hash: r.hash, title: r.title, placeLabel: r.place_label }));
  const matched = photosMatchingPlace(photos, placeName);
  const exact = matched.length > 0;
  const result = exact ? matched : photos;
  return { exact, photos: result.map((p) => ({ hash: p.hash, thumbUrl: thumbUrl(p.hash, "fit_720") })) };
}

export function deleteStory(id) {
  return db.prepare("DELETE FROM stories WHERE id = ?").run(id).changes > 0;
}

// --- Backup / restore ---------------------------------------------------------
// A story as one JSON file: all its texts and settings plus references to the
// photos (PhotoPrism uid + hash), never the photo files and never a secret.
// Importing always creates a NEW story with fresh ids, so it doubles as
// "duplicate this story".
const EXPORT_FORMAT = "storyprism-story";
const EXPORT_VERSION = 1;
const IMPORT_LIMITS = { stops: 500, photosPerStop: 5000 };

export function exportStory(id, build = null) {
  const story = getStory(id);
  if (!story) return null;
  // Photo title / place label are not part of the editor's story, but place
  // suggestions and info-card photo matching need them after a restore.
  const meta = db.prepare("SELECT id, title, place_label FROM stop_photos WHERE stop_id IN (SELECT id FROM stops WHERE story_id = ?)").all(id);
  const byId = new Map(meta.map((m) => [m.id, m]));
  for (const stop of story.stops) {
    for (const p of stop.photos) {
      const m = byId.get(p.id);
      p.title = m?.title || "";
      p.placeLabel = m?.place_label || "";
      delete p.thumbUrl; // derived from the hash
      delete p.fullUrl;
    }
  }
  return { format: EXPORT_FORMAT, formatVersion: EXPORT_VERSION, exportedAt: new Date().toISOString(), app: build, story };
}

const isId = (v) => typeof v === "string" && /^[\w-]{1,64}$/.test(v);

// Returns the new story. Throws an Error with .status 400 for a file that is
// not a Storyprism backup.
export function importStory(file) {
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  if (!file || file.format !== EXPORT_FORMAT) throw bad("Not a Storyprism story file");
  if (!(file.formatVersion <= EXPORT_VERSION)) throw bad("This file is from a newer version of Storyprism");
  const src = file.story;
  if (!src || !Array.isArray(src.stops)) throw bad("The file has no story");
  if (src.stops.length > IMPORT_LIMITS.stops) throw bad("Too many sections");

  // Fresh ids everywhere; references between them (afterPhotoId) follow along.
  const photoIds = new Map();
  const stops = src.stops.map((stop) => {
    if (!Array.isArray(stop.photos ?? [])) throw bad("A section has no photo list");
    if ((stop.photos ?? []).length > IMPORT_LIMITS.photosPerStop) throw bad("Too many photos in a section");
    return {
      ...stop,
      id: randomUUID(),
      photos: (stop.photos ?? []).map((p) => {
        if (!isId(p.photoUid) || (p.hash != null && !isId(p.hash))) throw bad("A photo reference is invalid");
        const id = randomUUID();
        photoIds.set(p.id, id);
        return { ...p, id };
      }),
    };
  });
  const remapAfter = (item) => ({ ...item, id: randomUUID(), afterPhotoId: photoIds.get(item.afterPhotoId) ?? null });
  for (const stop of stops) {
    stop.subheadings = (stop.subheadings ?? []).map(remapAfter);
    stop.infoCards = (stop.infoCards ?? []).map(remapAfter);
  }

  const storyId = randomUUID();
  const now = new Date().toISOString();
  db.transaction(() => {
    insertStory.run({
      firstPage: 1,
      id: storyId,
      albumUid: typeof src.albumUid === "string" ? src.albumUid : "",
      albumTitle: typeof src.albumTitle === "string" ? src.albumTitle : "",
      title: String(src.title || "").slice(0, 300) || "Imported story",
      theme: typeof src.theme === "string" && src.theme ? src.theme : DEFAULT_THEME,
      contentLanguage: typeof src.contentLanguage === "string" && src.contentLanguage ? src.contentLanguage : DEFAULT_LANGUAGE,
      sourceType: typeof src.sourceType === "string" ? src.sourceType : "",
      sourceConfig: src.sourceConfig && typeof src.sourceConfig === "object" ? JSON.stringify(src.sourceConfig) : null,
      now,
    });
    stops.forEach((stop, i) => {
      insertStop.run({
        id: stop.id,
        storyId,
        position: i,
        lat: stop.lat ?? null,
        lng: stop.lng ?? null,
        placeLabel: stop.placeLabel ?? null,
        startedAt: stop.startedAt ?? null,
        endedAt: stop.endedAt ?? null,
        heading: String(stop.heading ?? ""),
        themeId: typeof stop.themeId === "string" ? stop.themeId : null,
        startRight: 0, // set from the backup right after
      });
      stop.photos.forEach((p, j) => {
        insertPhoto.run({
          id: p.id,
          stopId: stop.id,
          photoUid: p.photoUid,
          hash: p.hash ?? null,
          width: p.width ?? null,
          height: p.height ?? null,
          position: j,
          included: p.included === false ? 0 : 1,
          title: typeof p.title === "string" ? p.title : "",
          placeLabel: typeof p.placeLabel === "string" ? p.placeLabel : "",
        });
      });
    });
  })();
  // Everything else (texts, book settings, captions, cards...) goes through the
  // same validation as a normal save.
  return updateStory(storyId, { ...src, bookFirstPage: !!src.bookFirstPage, stops });
}
