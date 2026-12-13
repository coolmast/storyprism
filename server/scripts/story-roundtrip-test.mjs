// Backup / restore round trip: a story exported and imported again must come
// back identical (apart from ids and timestamps) - so nothing a user wrote or
// set is lost by a backup. Uses a throw-away database; no PhotoPrism needed.
//
//   npm run roundtrip-test --workspace server
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "roundtrip-"));
process.env.STORYPRISM_DATA_DIR = dir;
process.env.PHOTOPRISM_BASE_URL ??= "http://localhost:1"; // never contacted
process.env.LOG_LEVEL ??= "error";
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const { db } = await import("../src/db.js");
const { getStory, updateStory, exportStory, importStory } = await import("../src/stories.js");

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + detail}`);
  if (!ok) failures++;
};

// --- Build a rich story straight in the database ---------------------------------
const u = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
db.prepare("INSERT INTO stories (id, album_uid, album_title, title, intro, outro, theme, content_language, source_type, source_config, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
  u(1), "alb1", "Album", "Testbuch", "Einleitung", "Schluss", "classic", "de", "albums", JSON.stringify({ albumUids: ["alb1"] }), "2026-01-01", "2026-01-01"
);
const insStop = db.prepare("INSERT INTO stops (id, story_id, position, lat, lng, place_label, started_at, ended_at, heading, narrative, theme_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
const insPhoto = db.prepare("INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included, title, place_label) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
insStop.run(u(10), u(1), 0, 55.6, 13.0, "Malmö", "2026-05-01T10:00:00Z", "2026-05-01T18:00:00Z", "Malmö", "", "t1");
insStop.run(u(11), u(1), 1, null, null, null, null, null, "Zweiter", "", null);
for (let k = 0; k < 6; k++) insPhoto.run(u(100 + k), u(10), `puid${k}`, `hash${k}`, 4000, 3000, k, "", 1, `Titel ${k}`, `Ort ${k}`);
for (let k = 0; k < 3; k++) insPhoto.run(u(200 + k), u(11), `quid${k}`, `qhash${k}`, 3000, 4000, k, "", 1, "", "");

const original = getStory(u(1));
const edited = structuredClone(original);
Object.assign(edited, { bookLayoutPack: "anne", bookKeepBursts: true, bookTitleScale: 1.2, aiStylePrompt: "kurz", aiProvider: "anthropic", aiTextModel: "claude-sonnet-5-5" });
const s0 = edited.stops[0];
Object.assign(s0, { narrative: "Erzählung", pullQuote: "Zitat", research: "Recherche", bookSpreadCounts: [null, { count: 12 }], bookStartRight: false, bookChapterStyle: "tall", bookChapterCount: 6, bookHidden: true, bookHideText: false });
s0.photos[1].caption = "Bildunterschrift";
s0.photos[2].featured = true;
s0.photos[3].included = false;
s0.photos[4].bookBig = true;
s0.subheadings = [{ id: u(300), title: "Tag 2", subtitle: "Sonne", style: "tile", afterPhotoId: s0.photos[2].id, photoPosition: 0.4 }];
s0.infoCards = [{ id: u(310), placeName: "Schloss", subtitle: "alt", summary: "Eine Burg.", facts: [{ label: "Gebaut", value: "1180" }], afterPhotoId: s0.photos[1].id, bookSize: "compact", bookHostCount: 4, bookCardStyle: "tall-left", placement: "middle", heroPhotoHash: "hash2", websiteUrl: "https://example.org" }];
s0.embeds = [{ provider: "Komoot", url: "https://www.komoot.com/tour/123", title: "Route" }];
edited.stops[1].bookStartRight = true;
edited.stops[1].bookStartLeftCount = 3;
const stored = updateStory(u(1), edited);

// The test story really carries the interesting data (else the comparison below proves nothing).
const s0s = stored.stops[0];
check(
  "the test story holds pins, a card, a heading, an embed, a featured photo",
  s0s.bookSpreadCounts[1]?.count === 12 && s0s.infoCards[0]?.bookCardStyle === "tall-left" && s0s.subheadings[0]?.afterPhotoId === s0s.photos[2].id && s0s.embeds.length === 1 && s0s.photos[2].featured && s0s.photos[1].caption === "Bildunterschrift" && stored.aiStylePrompt === "kurz" && stored.aiProvider === "anthropic" && stored.aiTextModel === "claude-sonnet-5-5"
);

// --- Round trip ---------------------------------------------------------------------
const file = JSON.parse(JSON.stringify(exportStory(u(1), { version: "test" })));
check("the export has the format header", file.format === "storyprism-story" && file.formatVersion === 1);
check("the export holds no secrets or photo files", !/PHOTOPRISM_|password|token/i.test(JSON.stringify(file)) && !JSON.stringify(file).includes("thumbUrl"));

const copy = importStory(file);
check("importing creates a new story", copy.id !== u(1) && copy.stops.length === 2);
check("every id is new", copy.stops.every((s, i) => s.id !== stored.stops[i].id && s.photos.every((p, j) => p.id !== stored.stops[i].photos[j].id)));

// Compare without ids and timestamps; ids inside afterPhotoId are compared by photo index.
const norm = (story) => {
  const idx = new Map();
  story.stops.forEach((s) => s.photos.forEach((p, j) => idx.set(p.id, `photo${j}`)));
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (["id", "createdAt", "updatedAt", "thumbUrl", "fullUrl"].includes(k)) continue;
        out[k] = k === "afterPhotoId" ? idx.get(x) ?? null : strip(x);
      }
      return out;
    }
    return v;
  };
  return strip(story);
};
const a = JSON.stringify(norm(stored), null, 1).split("\n");
const b = JSON.stringify(norm(copy), null, 1).split("\n");
const diff = a.map((l, i) => (l === b[i] ? null : `  expected ${l.trim()} | got ${(b[i] || "").trim()}`)).filter(Boolean);
check("the copy equals the original (ids and timestamps aside)", a.length === b.length && diff.length === 0, "\n" + diff.slice(0, 8).join("\n"));

// photo metadata that is not in the editor's story survives too
const meta = db.prepare("SELECT title, place_label FROM stop_photos WHERE stop_id = ? ORDER BY position").all(copy.stops[0].id);
check("photo title and place label survive", meta[2].title === "Titel 2" && meta[2].place_label === "Ort 2");

// --- Bad files are refused ----------------------------------------------------------
const refuses = (f) => {
  try {
    importStory(f);
    return false;
  } catch (e) {
    return e.status === 400;
  }
};
check("a foreign JSON file is refused", refuses({ hello: 1 }));
check("a newer format version is refused", refuses({ ...file, formatVersion: 99 }));
check("a photo reference with a path in it is refused", refuses({ ...file, story: { ...file.story, stops: [{ ...file.story.stops[0], photos: [{ photoUid: "../x", hash: "a" }] }] } }));
check("nothing half-imported is left behind", db.prepare("SELECT COUNT(*) AS n FROM stories").get().n === 2);

console.log(failures ? `\n${failures} check(s) failed.` : "\nRound trip ok.");
process.exit(failures ? 1 : 0);
