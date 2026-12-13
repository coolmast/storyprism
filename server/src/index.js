import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import {
  listAlbums,
  getAlbumPhotos,
  getPhotosByDateRange,
  getPhotosInScope,
  thumbUrl,
  initPhotoPrism,
  fetchThumbBuffer,
  fetchOriginalBuffer,
  photoprismLinkPrefix,
} from "./photoprism.js";
import { buildItinerary } from "./itinerary.js";
import { findContentThemeCandidates, findPersonThemeCandidates, findPlaceThemeCandidates, detectTripClusters } from "./photoThemes.js";
import {
  createStoryFromAlbums,
  createStoryFromDateRange,
  createStoryFromThemePlan,
  createStoryFromAlbumPlan,
  listStories,
  getStory,
  updateStory,
  exportStory,
  importStory,
  deleteStory,
  getMatchingPhotosForPlace,
} from "./stories.js";
import { checkStoryUpdates, addThemeToStory, previewThemeForStory } from "./storyUpdate.js";
import { listUnassignedPhotos, addUnassignedPhotos, previewSectionEdit, applySectionEdit } from "./sectionEdit.js";
import { LANGUAGES, NATIVE_LANGUAGE_NAMES, languageName } from "./i18n.js";
import { getProvider, describeProviders } from "./ai/index.js";
import { DEFAULT_STYLE_PROMPT } from "./ai/aiTasks.js";
import { BOOK_PRODUCTS } from "./photobook/products.js";
import { BOOK_LAYOUT_PACKS, packFamilyOf } from "./photobook/bookLayoutPacks.js";
import { SPREAD_LAYOUTS, layoutFamilyOf, BOOK_FONTS, CEWE_FONTS, CEWE_FONT_FOR, DEFAULT_TITLE_FONT, DEFAULT_BODY_FONT } from "./photobook/spreadLayouts.js";
import { buildBookPreviewHtml } from "./photobook/bookPreview.js";
import { renderBookPdf } from "./photobook/bookPdf.js";
import { startBookExport, getBookJob } from "./photobook/bookExport.js";
import { attachInsights } from "./photoInsights.js";
import { THEMES } from "./themes.js";
import { fetchArticleText } from "./article.js";
import { stravaWidgetImage } from "./stravaWidget.js";
import { DATA_DIR } from "./paths.js";
import { db } from "./db.js";
import { snapshotStory, listVersions, getVersion } from "./storyVersions.js";
import { log, requestContext, shortId } from "./log.js";
import { VERSION } from "./version.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(cors());

// Every request gets a short id (all its log lines carry req=<id>) and one
// summary line when it finishes. Probes and thumbnails only at LOG_LEVEL=debug.
app.use((req, res, next) => {
  const id = Math.random().toString(36).slice(2, 8);
  const started = Date.now();
  res.on("finish", () => {
    const quiet = req.path === "/healthz" || req.path.startsWith("/api/photo/") || req.path.startsWith("/vendor/");
    const ms = Date.now() - started;
    const fields = {
      method: req.method,
      path: req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, (m) => m.slice(0, 8)),
      status: res.statusCode,
      ms,
      bytes: res.getHeader("content-length"),
      ip: (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim(),
    };
    if (res.statusCode >= 500) log.error("request", fields);
    else if (res.statusCode >= 400 || ms > 5000) log.warn("request", fields);
    else (quiet ? log.debug : log.info)("request", fields);
  });
  requestContext.run({ id }, next);
});

// Express 4 does not catch a rejected promise from an async handler: without
// this the request would hang. Anything a handler lets escape goes to the error
// handler at the end of this file (logged, answered with a 500).
const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function logError(req, err) {
  log.error("request-failed", { method: req.method, path: req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, (m) => m.slice(0, 8)), err });
}

// Liveness/readiness probe for Docker and Kubernetes: cheap, touches the DB
// (so a wedged or unmounted data volume fails it) but never PhotoPrism.
app.get("/healthz", (req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});
// Default 100kb is nowhere near enough: a story with 100+ photos per stop
// serializes to several hundred KB (each photo carries thumb/full URLs,
// dimensions, caption, flags). Saving silently 413'd before this fix.
app.use(express.json({ limit: "20mb" }));
app.use(
  "/vendor/leaflet",
  express.static(path.join(__dirname, "../../node_modules/leaflet/dist"))
);
app.use(
  "/vendor/photoswipe",
  express.static(path.join(__dirname, "../../node_modules/photoswipe/dist"))
);

// Every photo URL this app ever sends to a browser points here, never at
// PhotoPrism directly (see the comment at the top of photoprism.js) - the
// client only needs to reach this server, which is the thing that's
// actually exposed publicly; PhotoPrism itself can stay LAN-only. Long,
// immutable cache lifetime: a given hash+size (or hash, for the original)
// never changes content.
function sendPhotoError(res, err) {
  // "Invalid photo hash/size" is our own input validation (a malformed
  // request); anything else is PhotoPrism/network failing.
  res.status(err.message.startsWith("Invalid photo") ? 400 : 502).json({ error: err.message });
}

app.get("/api/photo/t/:hash/:size", asyncRoute(async (req, res) => {
  try {
    const { buffer, contentType } = await fetchThumbBuffer(req.params.hash, req.params.size);
    res.set("Content-Type", contentType).set("Cache-Control", "public, max-age=31536000, immutable").send(buffer);
  } catch (err) {
    sendPhotoError(res, err);
  }
}));

app.get("/api/photo/dl/:hash", asyncRoute(async (req, res) => {
  try {
    const { buffer, contentType } = await fetchOriginalBuffer(req.params.hash);
    res.set("Content-Type", contentType).set("Cache-Control", "public, max-age=31536000, immutable").send(buffer);
  } catch (err) {
    sendPhotoError(res, err);
  }
}));

// A printable snapshot of a Strava activity embed (see stravaWidget.js) -
// Strava's own placeholder-div+script mechanism only renders in a real
// browser, so this headlessly renders and screenshots it server-side. Used
// both by the photobook (as an "external" image, see exportShared.js) and
// by its own live preview (a plain <img src> pointing straight here, see
// bookPlanner.js's routeMapPhoto) - one code path either way, cached in
// memory since the same activity gets requested often (every preview
// reload) but rarely changes.
app.get("/api/embeds/strava-map", asyncRoute(async (req, res) => {
  const { activityId, token, style } = req.query;
  if (!activityId || !token) return res.status(400).json({ error: "activityId and token are required" });
  try {
    const buffer = await stravaWidgetImage({ activityId, token, style: style || "standard" });
    res.set("Cache-Control", "public, max-age=3600").type("image/jpeg").send(buffer);
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

// The running build (shown in the sidebar footer; handy in bug reports).
app.get("/api/version", (req, res) => {
  res.json(VERSION);
});

// Where a photo's PhotoPrism page is: prefix + the photo's uid.
app.get("/api/photoprism-link", (req, res) => {
  res.json({ prefix: photoprismLinkPrefix() });
});

app.get("/api/themes", (req, res) => {
  res.json(
    Object.entries(THEMES).map(([id, t]) => ({ id, label: t.label, swatch: t.swatch }))
  );
});

app.get("/api/languages", (req, res) => {
  res.json(LANGUAGES.map((code) => ({ code, label: NATIVE_LANGUAGE_NAMES[code] })));
});

app.get("/api/ai-text-models", (req, res) => {
  const info = describeProviders();
  // `models` / `defaultModel` (the default provider's) keep older editors working.
  const main = info.providers.find((p) => p.id === info.defaultProvider);
  res.json({
    ...info,
    models: main ? main.models.map((m) => ({ id: m.id, label: m.label })) : [],
    defaultModel: main?.models.find((m) => m.tier === info.defaultTier)?.id ?? "",
    defaultStylePrompt: DEFAULT_STYLE_PROMPT,
  });
});

// Saal's own fonts, if extracted locally (tools/extract_saal_fonts.py) -
// used by the book preview to render with the exact glyphs Saal prints.
app.use(
  "/api/saal-fonts",
  express.static(path.join(DATA_DIR, "saal-fonts"), {
    index: false,
    maxAge: "7d",
    setHeaders: (res) => res.set("Access-Control-Allow-Origin", "*"),
  })
);

// CEWE's own fonts, if copied into the data directory (see bookPreview.js).
app.use(
  "/api/cewe-fonts",
  express.static(path.join(DATA_DIR, "cewe-fonts"), {
    index: false,
    maxAge: "7d",
    setHeaders: (res) => res.set("Access-Control-Allow-Origin", "*"),
  })
);

app.get("/api/book-products", (req, res) => {
  res.json({
    products: Object.entries(BOOK_PRODUCTS).map(([id, p]) => ({ id, label: p.label, vendor: p.vendor || "saal" })),
    packs: Object.entries(BOOK_LAYOUT_PACKS).map(([id, p]) => ({ id, label: p.label, family: packFamilyOf(p) })),
    layouts: Object.entries(SPREAD_LAYOUTS).map(([id, l]) => ({ id, label: l.label, family: layoutFamilyOf(id) })),
    fonts: BOOK_FONTS.map((f) => ({ name: f.name, kind: f.kind, google: f.google })),
    ceweFonts: CEWE_FONTS.map((f) => ({ name: f.name, kind: f.kind })),
    ceweFontFor: CEWE_FONT_FOR,
    defaultFonts: { title: DEFAULT_TITLE_FONT, body: DEFAULT_BODY_FONT },
  });
});

app.get("/api/albums", asyncRoute(async (req, res) => {
  try {
    res.json(await listAlbums());
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

// A live preview's map pin and stop-list card only ever show a handful of
// thumbnails per stop (ItineraryMap: the first photo; StopList: the first
// four) - `photoCount` already carries the true total separately, so
// sending literally every photo in every stop over the network here is
// pure waste. Harmless for a small album, but getPhotosByDateRange no
// longer silently truncates a busy range (see fetchAllPages) - so a wide
// "Eigener Zeitraum"/"Nach Themen" range can now correctly gather
// thousands of real photos, and without this trim a preview response can
// balloon to multiple megabytes of photo metadata never actually rendered,
// slow enough on a real mobile connection to look like the preview simply
// never showed up.
const PREVIEW_PHOTO_SAMPLE = 4;
function trimForPreview(stops) {
  return stops.map((s) => ({ ...s, photos: s.photos.slice(0, PREVIEW_PHOTO_SAMPLE) }));
}

// One or several albums/moments, merged - the New Story picker's live
// preview (map + stop list) for the current selection, before a story is
// actually created. Dedupes by photo UID so a photo present in more than
// one selected album isn't clustered twice.
app.get("/api/albums/itinerary", asyncRoute(async (req, res) => {
  try {
    const uids = String(req.query.uids || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (uids.length === 0) return res.json([]);

    const photoLists = await Promise.all(uids.map((uid) => getAlbumPhotos(uid)));
    const seen = new Set();
    const photos = [];
    for (const list of photoLists) {
      for (const p of list) {
        if (seen.has(p.uid)) continue;
        seen.add(p.uid);
        photos.push(p);
      }
    }
    const withThumbs = photos.map((p) => ({
      ...p,
      thumbUrl: p.thumbHash ? thumbUrl(p.thumbHash) : null,
    }));
    res.json(trimForPreview(buildItinerary(withThumbs)));
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.get("/api/itinerary/by-date", asyncRoute(async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) {
      return res.status(400).json({ error: "from and to are required (YYYY-MM-DD)" });
    }
    const photos = await getPhotosByDateRange(from, to);
    const withThumbs = photos.map((p) => ({
      ...p,
      thumbUrl: p.thumbHash ? thumbUrl(p.thumbHash) : null,
    }));
    res.json(trimForPreview(buildItinerary(withThumbs)));
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

// "Yearbook" mode's suggestion step - see photoThemes.js. Trip detection
// reuses the same photo list the regular date-range preview already
// fetches, so this is one extra full fetch plus a bounded set of cheap
// (count=1) label/subject probes, not per-photo work.
app.get("/api/theme-candidates", asyncRoute(async (req, res) => {
  try {
    const { from, to, albumUid } = req.query;
    if (!albumUid && (!from || !to)) {
      return res.status(400).json({ error: "albumUid, or from and to (YYYY-MM-DD), are required" });
    }
    const scope = albumUid ? { albumUid } : { from, to };
    const [contentThemes, peopleThemes, rangePhotos] = await Promise.all([
      findContentThemeCandidates(scope),
      findPersonThemeCandidates(scope),
      getPhotosInScope(scope),
    ]);
    res.json({
      contentThemes,
      peopleThemes,
      tripThemes: detectTripClusters(rangePhotos),
      // Only meaningful inside one album - across a whole date range a
      // "by city" list is just the user's home town and a few others.
      placeThemes: albumUid ? findPlaceThemeCandidates(rangePhotos) : [],
    });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.get("/api/stories", (req, res) => {
  res.json(listStories());
});

app.post("/api/stories", asyncRoute(async (req, res) => {
  try {
    const { albumUids, dateFrom, dateTo, title, contentLanguage, themePlan, albumPlan } = req.body;
    if (Array.isArray(albumUids) && albumUids.length > 0) {
      return res.status(201).json(await createStoryFromAlbums(albumUids, title, contentLanguage));
    }
    if (albumPlan) {
      return res.status(201).json(await createStoryFromAlbumPlan({ ...albumPlan, title, contentLanguage }));
    }
    if (themePlan) {
      return res
        .status(201)
        .json(await createStoryFromThemePlan({ ...themePlan, title, contentLanguage }));
    }
    if (dateFrom && dateTo) {
      return res
        .status(201)
        .json(await createStoryFromDateRange(dateFrom, dateTo, title, contentLanguage));
    }
    return res.status(400).json({ error: "albumUids, albumPlan, themePlan, or dateFrom/dateTo is required" });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.get("/api/stories/:id", (req, res) => {
  const story = getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });
  res.json(story);
});

// Backup: the story as a JSON file download (no photo files, no secrets).
app.get("/api/stories/:id/export", (req, res) => {
  const file = exportStory(req.params.id);
  if (!file) return res.status(404).json({ error: "Not found" });
  const slug = String(file.story.title || "story").normalize("NFKD").replace(/[^\w]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "story";
  res
    .set("Content-Type", "application/json; charset=utf-8")
    .set("Content-Disposition", `attachment; filename="storyprism-${slug}-${file.exportedAt.slice(0, 10)}.json"`)
    .send(JSON.stringify(file, null, 1));
});

// Restore: creates a new story from a backup file (also works as "duplicate").
app.post("/api/stories/import", (req, res) => {
  try {
    res.status(201).json(importStory(req.body));
  } catch (err) {
    if (err.status !== 400) throw err;
    res.status(400).json({ error: err.message });
  }
});

// A save carries `baseUpdatedAt`: the version the editor started from. If the
// story has been saved from elsewhere since (a second tab or device), the save
// is refused with 409 and the current story, so nothing is overwritten
// silently. `force: true` overwrites on purpose ("keep my version"). A save
// without `baseUpdatedAt` is refused (428): an editor page from before this
// existed would overwrite with whatever it loaded hours ago.
// `restoredFrom` (a version id) saves an older version as the new current one.
// Before anything is overwritten the current state goes on the version stack.
app.put("/api/stories/:id", (req, res) => {
  const current = getStory(req.params.id);
  if (!current) return res.status(404).json({ error: "Not found" });
  const { baseUpdatedAt, force, restoredFrom } = req.body || {};
  if (!baseUpdatedAt) {
    return res.status(428).json({ error: "This editor page is out of date. Reload the page; the changes in this tab have not been saved.", code: "version-required" });
  }
  if (!force && baseUpdatedAt !== current.updatedAt) {
    return res.status(409).json({ error: "This story was changed elsewhere since you opened it.", conflict: true, story: current });
  }
  let restore = null;
  if (restoredFrom != null) {
    restore = getVersion(req.params.id, Number(restoredFrom));
    if (!restore) return res.status(404).json({ error: "Unknown version" });
  }
  const ids = new Set((req.body.stops || []).map((s) => s.id));
  const removesSections = ids.size > 0 && current.stops.some((s) => !ids.has(s.id));
  snapshotStory(req.params.id, restore ? "restore" : force ? "overwrite" : removesSections ? "sections-removed" : "auto", {
    always: !!restore || !!force || removesSections,
  });
  res.json(updateStory(req.params.id, req.body, { restore }));
});

// The version stack of a story: summaries, and one version to look at (the
// story as it was; the editor loads it as a draft, nothing changes until it is saved).
// Just the version of a story (cheap): open editors poll it to notice changes
// made in another tab or on another device.
app.get("/api/stories/:id/updated", (req, res) => {
  const row = db.prepare("SELECT updated_at AS updatedAt FROM stories WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Not found" });
  res.set("Cache-Control", "no-store");
  res.json(row);
});

app.get("/api/stories/:id/versions", (req, res) => {
  if (!getStory(req.params.id)) return res.status(404).json({ error: "Not found" });
  res.json({ versions: listVersions(req.params.id) });
});
app.get("/api/stories/:id/versions/:versionId", (req, res) => {
  const v = getVersion(req.params.id, Number(req.params.versionId));
  if (!v) return res.status(404).json({ error: "Unknown version" });
  res.json({ id: v.id, createdAt: v.createdAt, reason: v.reason, story: v.story });
});

app.delete("/api/stories/:id", (req, res) => {
  const ok = deleteStory(req.params.id);
  if (!ok) return res.status(404).json({ error: "Not found" });
  res.status(204).end();
});

// Re-runs the query that created this story (see storyUpdate.js) and merges
// in whatever now matches but didn't before - photos imported to PhotoPrism
// after the story was started. Additive only, and only ever touches a stop
// that actually gained something.
app.post("/api/stories/:id/check-updates", asyncRoute(async (req, res) => {
  try {
    const result = await checkStoryUpdates(req.params.id);
    res.json(result);
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

// Cherry-picking one section into a "Nach Themen" story that started out
// empty (just its date range - see createStoryFromThemePlan). `theme` is one
// of the same shapes /api/theme-candidates suggests (trip/content/person),
// or a hand-typed { type: "query", query, title } free-text search, or the
// { type: "leftover" } marker for "add whatever nothing else has claimed" -
// planThemeStops (stories.js) is what actually understands each shape.
app.post("/api/stories/:id/theme-preview", asyncRoute(async (req, res) => {
  try {
    res.json(await previewThemeForStory(req.params.id, req.body.theme));
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/theme-sections", asyncRoute(async (req, res) => {
  try {
    const { theme } = req.body;
    if (!theme || !theme.id || !theme.type) {
      return res.status(400).json({ error: "theme (with id and type) is required" });
    }
    const result = await addThemeToStory(req.params.id, theme);
    res.json(result);
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

// Photos inside the story's scope that no section holds yet (see sectionEdit.js).
app.get("/api/stories/:id/unassigned", asyncRoute(async (req, res) => {
  try {
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 60));
    res.json(await listUnassignedPhotos(req.params.id, { offset, limit }));
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/add-photos", asyncRoute(async (req, res) => {
  try {
    res.json(await addUnassignedPhotos(req.params.id, req.params.stopId, req.body.photoUids));
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

// Edit the filter of a section that came from one (date range / search).
app.post("/api/stories/:id/theme-sections/:themeId/preview-edit", asyncRoute(async (req, res) => {
  try {
    res.json(await previewSectionEdit(req.params.id, req.params.themeId, req.body.patch));
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

app.patch("/api/stories/:id/theme-sections/:themeId", asyncRoute(async (req, res) => {
  try {
    res.json(await applySectionEdit(req.params.id, req.params.themeId, req.body.patch));
  } catch (err) {
    logError(req, err);
    res.status(400).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/photos/:photoId/draft-caption", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  const photo = stop?.photos.find((p) => p.id === req.params.photoId);
  if (!photo) return res.status(404).json({ error: "Not found" });
  if (!photo.hash) return res.status(400).json({ error: "Photo has no image to look at" });

  try {
    const caption = await getProvider(story.aiProvider).draftCaption({
      photoHash: photo.hash,
      place: stop.heading || stop.placeLabel,
      date: stop.startedAt,
      storyTitle: story.title,
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json({ caption });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/research", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });

  try {
    const research = await getProvider(story.aiProvider).researchPlace({
      place: stop.heading || stop.placeLabel || "this place",
      storyTitle: story.title,
      dateRange: new Date(stop.startedAt).toLocaleDateString(),
      language: languageName(story.contentLanguage),
    });
    res.json({ research });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/interview", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });

  try {
    const reply = await getProvider(story.aiProvider).interviewTurn({
      heading: stop.heading || stop.placeLabel || "this stop",
      dateRange: new Date(stop.startedAt).toLocaleDateString(),
      narrative: stop.narrative,
      captions: stop.photos.filter((p) => p.included && p.caption).map((p) => p.caption),
      research: stop.research,
      history: Array.isArray(req.body.history) ? req.body.history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json({ reply });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/interview/draft", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });

  try {
    const result = await getProvider(story.aiProvider).draftFromInterview({
      heading: stop.heading || stop.placeLabel || "this stop",
      narrative: stop.narrative,
      captions: stop.photos.filter((p) => p.included && p.caption).map((p) => p.caption),
      research: stop.research,
      history: Array.isArray(req.body.history) ? req.body.history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json(result);
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

// Same ghostwriter as the per-stop one above, generalized to the story's
// intro/outro (see ai/aiTasks.js's ghostwriterTurn/ghostwriterDraft).
// `target` distinguishes intro from outro; `text` is the *current* draft
// text from the browser, not a fresh DB read - unlike the stop version,
// this can't just re-fetch it from the saved story, since the whole point
// is to ghostwrite whatever the user is looking at right now, saved or not.
app.post("/api/stories/:id/interview", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });
  const { target, text, history } = req.body;
  if (target !== "intro" && target !== "outro") return res.status(400).json({ error: "target must be intro or outro" });

  try {
    const context = getProvider(story.aiProvider).describeTripContext({
      title: story.title,
      stops: story.stops,
      text,
      textLabel: target === "intro" ? "introduction" : "closing text",
    });
    const reply = await getProvider(story.aiProvider).ghostwriterTurn({
      kind: target,
      context,
      history: Array.isArray(history) ? history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json({ reply });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/interview/draft", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });
  const { target, text, history } = req.body;
  if (target !== "intro" && target !== "outro") return res.status(400).json({ error: "target must be intro or outro" });

  try {
    const context = getProvider(story.aiProvider).describeTripContext({
      title: story.title,
      stops: story.stops,
      text,
      textLabel: target === "intro" ? "introduction" : "closing text",
    });
    const result = await getProvider(story.aiProvider).ghostwriterDraft({
      kind: target,
      context,
      history: Array.isArray(history) ? history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json(result);
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

// Same ghostwriter again, this time to turn one info card's still-generic
// research summary into a personal account (see InfoCards.jsx's toggle).
// `card` is the current (possibly not-yet-saved - the card may have just
// been AI-generated and not saved yet) card data from the browser, same
// reasoning as intro/outro above; the stop is only looked up for a bit of
// extra context (its own narrative, if any), not for the card itself.
app.post("/api/stories/:id/stops/:stopId/info-cards/interview", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });
  const { card, history } = req.body;
  if (!card || !card.placeName) return res.status(400).json({ error: "card (with placeName) is required" });

  try {
    const context = getProvider(story.aiProvider).describeInfoCardContext({ card, stopHeading: stop.heading, stopNarrative: stop.narrative });
    const reply = await getProvider(story.aiProvider).ghostwriterTurn({
      kind: "infoCard",
      context,
      history: Array.isArray(history) ? history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json({ reply });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/info-cards/interview/draft", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });
  const { card, history } = req.body;
  if (!card || !card.placeName) return res.status(400).json({ error: "card (with placeName) is required" });

  try {
    const context = getProvider(story.aiProvider).describeInfoCardContext({ card, stopHeading: stop.heading, stopNarrative: stop.narrative });
    const result = await getProvider(story.aiProvider).ghostwriterDraft({
      kind: "infoCard",
      context,
      history: Array.isArray(history) ? history : [],
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
    });
    res.json(result);
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/import-notes", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });

  try {
    let notesText = (req.body.text || "").trim();
    if (!notesText && req.body.url) {
      const article = await fetchArticleText(req.body.url);
      notesText = article.text;
    }
    if (!notesText) {
      return res.status(400).json({ error: "Paste some notes or provide a URL" });
    }

    const suggestions = await getProvider(story.aiProvider).organizeNotesIntoStory({
      storyTitle: story.title,
      notesText,
      language: languageName(story.contentLanguage),
      model: story.aiTextModel,
      style: story.aiStylePrompt,
      stops: story.stops.map((s) => ({
        id: s.id,
        heading: s.heading || s.placeLabel || "Stop",
        dateRange: new Date(s.startedAt).toLocaleDateString(),
        narrative: s.narrative,
        captions: s.photos.filter((p) => p.included && p.caption).map((p) => p.caption),
        // The stop's heading alone can miss a specific named place the
        // notes mention - e.g. a stop headed "Lerkil" whose actual photos
        // are of the "Särö Västerskog" nature reserve nearby. Info-card
        // place names and place-suggestion chips both come from real photo
        // place labels, so they're a much better signal than the heading
        // for "does this stop actually cover the place this paragraph is
        // about" - found via a real mismatch during testing.
        placeNames: [...new Set([...(s.suggestedPlaces || []), ...(s.infoCards || []).map((c) => c.placeName)])],
      })),
    });
    res.json({ suggestions });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.post("/api/stories/:id/stops/:stopId/info-cards", asyncRoute(async (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });

  const placeName = (req.body.placeName || "").trim();
  if (!placeName) return res.status(400).json({ error: "placeName is required" });

  try {
    const card = await getProvider(story.aiProvider).generateInfoCard({
      placeName,
      context: stop.heading !== placeName ? `near ${stop.heading}` : "",
      language: languageName(story.contentLanguage),
    });
    res.json({ placeName, ...card });
  } catch (err) {
    logError(req, err);
    res.status(502).json({ error: err.message });
  }
}));

app.get("/api/stories/:id/stops/:stopId/places/:placeName/photos", (req, res) => {
  const story = getStory(req.params.id);
  const stop = story?.stops.find((s) => s.id === req.params.stopId);
  if (!stop) return res.status(404).json({ error: "Not found" });
  res.json(getMatchingPhotosForPlace(stop.id, req.params.placeName));
});

// The editor posts its (possibly unsaved) draft for both the book preview
// and the Saal export, so what gets exported is exactly what was previewed.
function draftFromBody(body) {
  const draft = body?.story;
  if (!draft || !Array.isArray(draft.stops)) return null;
  return {
    ...draft,
    stops: draft.stops.map((s) => ({
      ...s,
      photos: (Array.isArray(s.photos) ? s.photos : []).map((p) => ({
        ...p,
        // Drafts loaded before photo hashes were exposed only carry URLs.
        hash: p.hash || (p.thumbUrl || "").match(/\/t\/([0-9a-f]+)\//)?.[1] || null,
      })),
      infoCards: Array.isArray(s.infoCards) ? s.infoCards : [],
      subheadings: Array.isArray(s.subheadings) ? s.subheadings : [],
      embeds: Array.isArray(s.embeds) ? s.embeds : [],
    })),
  };
}

app.post("/api/stories/:id/book-preview", asyncRoute(async (req, res) => {
  const story = draftFromBody(req.body);
  if (!story) return res.status(400).send("Missing story draft");
  try {
    // Faces, labels and capture times from PhotoPrism (cached after the
    // first preview) drive the content-aware layout decisions.
    await attachInsights(story);
    res.type("html").send(buildBookPreviewHtml(story));
  } catch (err) {
    logError(req, err);
    res.status(500).send(String(err.message || err));
  }
}));

app.post("/api/stories/:id/book-export", asyncRoute(async (req, res) => {
  const story = draftFromBody(req.body) || getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });
  await attachInsights(story);
  const job = startBookExport(story);
  res.json({ jobId: job.id });
}));

// The preview pages as a PDF (cover + spreads), from the editor's draft.
app.post("/api/stories/:id/book-pdf", asyncRoute(async (req, res) => {
  const story = draftFromBody(req.body) || getStory(req.params.id);
  if (!story) return res.status(404).json({ error: "Not found" });
  try {
    await attachInsights(story);
    const pdf = await renderBookPdf(story);
    res
      .type("application/pdf")
      .set("Content-Disposition", `attachment; filename="${(story.title || "book").replace(/[^\w -]/g, "")}.pdf"`)
      .send(pdf);
  } catch (err) {
    logError(req, err);
    res.status(500).json({ error: err.message });
  }
}));

app.get("/api/book-exports/:jobId", (req, res) => {
  const job = getBookJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Unknown export" });
  const { id, status, stage, done, total, error, size, numPages, fileName } = job;
  res.json({ id, status, stage, done, total, error, size, numPages, fileName });
});

app.get("/api/book-exports/:jobId/download", (req, res) => {
  const job = getBookJob(req.params.jobId);
  if (!job || job.status !== "done") return res.status(404).json({ error: "Export not ready" });
  res.download(job.path, job.fileName);
});

// Logs into PhotoPrism (if PHOTOPRISM_USERNAME/PHOTOPRISM_APP_PASSWORD are
// set) and fetches its preview/download tokens before accepting requests -
// see photoprism.js. Never rejects; a broken PhotoPrism connection is
// logged there and shouldn't stop this server from starting.
await initPhotoPrism();

// In a container (and any production setup) there is no Vite dev server, so
// this server also serves the built editor UI (web/dist, or STORYPRISM_WEB_DIST)
// when it exists. Registered last so every API/story/vendor route wins; the
// fallback hands unknown GETs to the SPA's index.html for client-side routes.
const webDist = process.env.STORYPRISM_WEB_DIST || path.join(__dirname, "../../web/dist");
if (fs.existsSync(path.join(webDist, "index.html"))) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api\/|vendor\/|healthz).*/, (req, res) => {
    res.sendFile(path.join(webDist, "index.html"));
  });
}

const port = process.env.PORT || 3001;
// HOST limits the listening address (e.g. 127.0.0.1 behind a reverse proxy);
// unset, the server listens on every interface as before.
const host = process.env.HOST || undefined;
// Events from the browser that help to reproduce a user's problem (a +/- click
// that did nothing, a script error). Whitelisted and size-capped; no story text.
const CLIENT_EVENTS = new Set(["pacing", "preview-error", "script-error"]);
app.post("/api/client-log", (req, res) => {
  const { event, story, data } = req.body || {};
  if (CLIENT_EVENTS.has(event)) {
    log.info("client", { event, story: shortId(story), data: JSON.stringify(data ?? null).slice(0, 400), ua: String(req.headers["user-agent"] || "").slice(0, 80) });
  }
  res.status(204).end();
});

// Last in the chain: a route that threw (or an async one that rejected).
app.use((err, req, res, _next) => {
  logError(req, err);
  if (res.headersSent) return res.destroy();
  res.status(err.status || 500).json({ error: err.status && err.status < 500 ? err.message : "Internal server error" });
});

process.on("unhandledRejection", (err) => log.error("unhandled-rejection", { err }));
process.on("uncaughtException", (err) => {
  log.error("uncaught-exception", { err });
  process.exit(1);
});

app.listen(port, host, () => log.info("server-start", { version: VERSION.version, commit: VERSION.commit ?? "-", host: host ?? "*", port, logLevel: process.env.LOG_LEVEL || "info", dataDir: DATA_DIR }));
