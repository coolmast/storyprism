// "Yearbook" story creation: instead of the usual single chronological
// itinerary, group a date range's photos into theme-based sections a user
// picks from suggested candidates - content (PhotoPrism Labels: "Zoo",
// "Dining", ...), people (PhotoPrism named Subjects: works regardless of
// where/when a photo of that person was taken), and trips (a detected
// multi-day cluster away from home, using the same distance logic as the
// regular itinerary clustering, just applied across a whole date range
// instead of within one). See the "Content-aware Fotolayout" note for how
// PhotoPrism Labels are already used elsewhere in this app.
import { haversine } from "./itinerary.js";
import { listLabels, listPersonSubjects, countPhotosByLabel, countPhotosBySubject } from "./photoprism.js";

// Structural/generic PhotoPrism labels that describe *how* a photo looks
// (or that apply to nearly everything), not a distinct theme worth its own
// section.
const CONTENT_LABEL_BLOCKLIST = new Set([
  "people",
  "portrait",
  "architecture",
  "building",
  "moment",
  "indoor",
  "document",
  "sign",
  "photography",
  "screenshot",
  "text",
  "plate",
  "info",
  "store",
  "shop",
  "office",
  "computer",
  "electronics",
]);

const MIN_GLOBAL_LABEL_COUNT = 5; // skip near-empty labels before even probing
const MIN_CANDIDATE_PHOTOS = 5; // a candidate needs at least this many matches in-range to be worth suggesting
const DISPLAY_SAMPLE_SIZE = 200; // ranking/display pass for whichever candidates clear the line above
const MAX_CANDIDATES_PER_TYPE = 12;
const PROBE_CONCURRENCY = 8;

const HOME_GRID_DEGREES = 0.05; // ~5 km buckets, for finding the "home" location by simple majority
const AWAY_FROM_HOME_M = 60000; // farther than this from home counts as "away" (a trip), not a local errand
const TRIP_GAP_MS = 2 * 24 * 60 * 60 * 1000; // up to 2 days with no "away" photos still counts as the same trip
const MIN_TRIP_PHOTOS = 15;

async function mapWithConcurrency(items, limit, fn) {
  const results = Array.from({ length: items.length });
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function findContentThemeCandidates(scope) {
  const labels = await listLabels();
  const candidates = labels.filter(
    (l) => l.photoCount >= MIN_GLOBAL_LABEL_COUNT && !CONTENT_LABEL_BLOCKLIST.has(l.slug)
  );
  // Pass 1 (cheap, every candidate): does it clear the minimum at all?
  const passed = await mapWithConcurrency(candidates, PROBE_CONCURRENCY, async (l) => ({
    ...l,
    aboveMin: (await countPhotosByLabel(l.slug, scope, MIN_CANDIDATE_PHOTOS)) >= MIN_CANDIDATE_PHOTOS,
  }));
  const survivors = passed.filter((l) => l.aboveMin);
  // Pass 2 (only the survivors): a real number worth showing/ranking by.
  const ranked = await mapWithConcurrency(survivors, PROBE_CONCURRENCY, async (l) => ({
    ...l,
    scopedCount: await countPhotosByLabel(l.slug, scope, DISPLAY_SAMPLE_SIZE),
  }));
  return ranked
    .toSorted((a, b) => b.scopedCount - a.scopedCount)
    .slice(0, MAX_CANDIDATES_PER_TYPE)
    .map((l) => ({
      id: `label-${l.slug}`,
      type: "content",
      slug: l.slug,
      title: l.name,
      photoCount: l.scopedCount,
    }));
}

export async function findPersonThemeCandidates(scope) {
  const subjects = await listPersonSubjects();
  const candidates = subjects.filter((s) => s.photoCount >= MIN_GLOBAL_LABEL_COUNT);
  const passed = await mapWithConcurrency(candidates, PROBE_CONCURRENCY, async (s) => ({
    ...s,
    aboveMin: (await countPhotosBySubject(s.uid, scope, MIN_CANDIDATE_PHOTOS)) >= MIN_CANDIDATE_PHOTOS,
  }));
  const survivors = passed.filter((s) => s.aboveMin);
  const ranked = await mapWithConcurrency(survivors, PROBE_CONCURRENCY, async (s) => ({
    ...s,
    scopedCount: await countPhotosBySubject(s.uid, scope, DISPLAY_SAMPLE_SIZE),
  }));
  return ranked
    .toSorted((a, b) => b.scopedCount - a.scopedCount)
    .slice(0, MAX_CANDIDATES_PER_TYPE)
    .map((s) => ({
      id: `subject-${s.uid}`,
      type: "person",
      subjectUid: s.uid,
      title: s.name,
      photoCount: s.scopedCount,
    }));
}

function findHomeCoord(geotaggedPhotos) {
  const buckets = new Map();
  for (const p of geotaggedPhotos) {
    const key = `${Math.round(p.lat / HOME_GRID_DEGREES)}:${Math.round(p.lng / HOME_GRID_DEGREES)}`;
    const bucket = buckets.get(key) || { count: 0, latSum: 0, lngSum: 0 };
    bucket.count += 1;
    bucket.latSum += p.lat;
    bucket.lngSum += p.lng;
    buckets.set(key, bucket);
  }
  let best = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) best = bucket;
  }
  return best ? { lat: best.latSum / best.count, lng: best.lngSum / best.count } : null;
}

// A single city dominating the cluster (a concentrated destination) makes a
// better, more specific title than the country it's in - "Silkeborg", not
// "Denmark". But a real trip can be one continuous "away from home" stretch
// that passes through many different towns (a road trip, island-hopping) -
// no single city dominates even though one *country* clearly does, and
// picking by raw per-city photo count instead just crowns whichever single
// place got the most photos, which is easily a transit stop rather than the
// actual destination (a three-week Italy trip that also passed through one
// Danish ferry port got titled "Rødbyhavn" this way - the ferry port's own
// photos outnumbered any single Italian town's, even though nearly the
// whole trip was in Italy). Falling back to the dominant country once no
// city reaches a real majority fixes that without losing the more specific
// city name for the common case of one concentrated destination.
function tripTitle(photos) {
  const cityCounts = new Map();
  const countryCounts = new Map();
  for (const p of photos) {
    if (p.placeCity) cityCounts.set(p.placeCity, (cityCounts.get(p.placeCity) || 0) + 1);
    if (p.placeCountry && p.placeCountry !== "zz") {
      countryCounts.set(p.placeCountry, (countryCounts.get(p.placeCountry) || 0) + 1);
    }
  }

  let bestCity = null;
  for (const [name, count] of cityCounts) {
    if (!bestCity || count > bestCity.count) bestCity = { name, count };
  }
  const totalWithCity = [...cityCounts.values()].reduce((a, b) => a + b, 0);
  if (bestCity && bestCity.count / totalWithCity >= 0.5) {
    return bestCity.name;
  }

  let bestCountry = null;
  for (const [code, count] of countryCounts) {
    if (!bestCountry || count > bestCountry.count) bestCountry = { code, count };
  }
  if (bestCountry) {
    try {
      const name = new Intl.DisplayNames(["en"], { type: "region" }).of(bestCountry.code.toUpperCase());
      if (name) return name;
    } catch {
      // Unrecognized region code - fall through to whatever city name we have.
    }
  }

  return bestCity ? bestCity.name : "Trip";
}

// Operates on an already-fetched photo list (no extra PhotoPrism calls) -
// finds the most common rough location across the whole range ("home"),
// then groups the photos far enough from it into contiguous-in-time
// clusters. Each surviving cluster is one trip candidate.
export function detectTripClusters(photos) {
  const geotagged = photos.filter((p) => (p.lat !== 0 || p.lng !== 0) && p.takenAt);
  if (geotagged.length === 0) return [];
  const home = findHomeCoord(geotagged);
  if (!home) return [];

  const away = geotagged
    .filter((p) => haversine(home.lat, home.lng, p.lat, p.lng) > AWAY_FROM_HOME_M)
    .toSorted((a, b) => new Date(a.takenAt) - new Date(b.takenAt));

  const clusters = [];
  let current = null;
  for (const photo of away) {
    const t = new Date(photo.takenAt).getTime();
    if (current && t - current.lastTakenAtMs > TRIP_GAP_MS) current = null;
    if (!current) {
      current = { photos: [], lastTakenAtMs: t };
      clusters.push(current);
    }
    current.photos.push(photo);
    current.lastTakenAtMs = t;
  }

  return clusters
    .filter((c) => c.photos.length >= MIN_TRIP_PHOTOS)
    .map((c, i) => ({
      id: `trip-${i}`,
      type: "trip",
      title: tripTitle(c.photos),
      from: c.photos[0].takenAt.slice(0, 10),
      to: c.photos[c.photos.length - 1].takenAt.slice(0, 10),
      photoCount: c.photos.length,
    }));
}

// Cities (PhotoPrism's own reverse-geocoded place data) found in an
// already-fetched photo list - for "Nach Album" stories, where "all photos
// from Prenzlau" is the natural way to carve up a year's album. Counted
// from the list itself (no extra PhotoPrism calls), and only suggested
// when a city clears the same minimum as every other candidate type.
export function findPlaceThemeCandidates(photos) {
  const counts = new Map();
  for (const p of photos) {
    if (!p.placeCity) continue;
    counts.set(p.placeCity, (counts.get(p.placeCity) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= MIN_CANDIDATE_PHOTOS)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, MAX_CANDIDATES_PER_TYPE * 2)
    .map(([city, n]) => ({
      // URL-encoded, not slugified: a [^a-z0-9] slug collapses every non-Latin
      // city name (Arabic, Cyrillic, CJK...) to the same "place--" id.
      id: `place-${encodeURIComponent(city.toLowerCase())}`,
      type: "place",
      city,
      title: city,
      photoCount: n,
    }));
}
