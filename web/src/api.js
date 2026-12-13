async function json(res) {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export const fetchAlbums = () => fetch("/api/albums").then(json);
export const fetchItinerary = (albumUids) =>
  fetch(`/api/albums/itinerary?uids=${albumUids.map(encodeURIComponent).join(",")}`).then(json);
export const fetchItineraryByDate = (from, to) =>
  fetch(`/api/itinerary/by-date?from=${from}&to=${to}`).then(json);

// scope: { from, to } (date-ranged yearbook) or { albumUid } (album-based one).
export const fetchThemeCandidates = (scope) =>
  fetch(
    scope.albumUid
      ? `/api/theme-candidates?albumUid=${encodeURIComponent(scope.albumUid)}`
      : `/api/theme-candidates?from=${scope.from}&to=${scope.to}`
  ).then(json);

export const fetchThemes = () => fetch("/api/themes").then(json);
export const fetchLanguages = () => fetch("/api/languages").then(json);
export const fetchAiTextModels = () => fetch("/api/ai-text-models").then(json);

// The book preview pages as a PDF file (cover + spreads) for the draft.
export const exportBookPdf = async (id, story) => {
  const res = await fetch(`/api/stories/${id}/book-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ story }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.blob();
};

export const fetchStories = () => fetch("/api/stories").then(json);
export const fetchStory = (id) => fetch(`/api/stories/${id}`).then(json);
export const fetchStoryUpdated = (id) => fetch(`/api/stories/${id}/updated`, { cache: "no-store" }).then(json);
export const fetchStoryVersions = (id) => fetch(`/api/stories/${id}/versions`).then(json);
export const fetchStoryVersion = (id, versionId) => fetch(`/api/stories/${id}/versions/${versionId}`).then(json);

export const createStory = (payload) =>
  fetch("/api/stories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then(json);

export const saveStory = (id, data) =>
  fetch(`/api/stories/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).then(json);

export const importStoryFile = (file) =>
  fetch("/api/stories/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(file),
  }).then(json);

export const deleteStory = (id) =>
  fetch(`/api/stories/${id}`, { method: "DELETE" }).then(json);

export const checkStoryUpdates = (id) =>
  fetch(`/api/stories/${id}/check-updates`, { method: "POST" }).then(json);

export const addThemeSection = (id, theme) =>
  fetch(`/api/stories/${id}/theme-sections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme }),
  }).then(json);

export const draftCaption = (storyId, stopId, photoId) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/photos/${photoId}/draft-caption`, {
    method: "POST",
  }).then(json);

export const researchPlace = (storyId, stopId) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/research`, {
    method: "POST",
  }).then(json);

export const interviewTurn = (storyId, stopId, history) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/interview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ history }),
  }).then(json);

export const draftFromInterview = (storyId, stopId, history) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/interview/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ history }),
  }).then(json);

// Same ghostwriter, generalized to the story's intro/outro - target is
// "intro" or "outro", text is the *current* (possibly unsaved) draft text.
export const tripInterviewTurn = (storyId, target, text, history) =>
  fetch(`/api/stories/${storyId}/interview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target, text, history }),
  }).then(json);

export const tripInterviewDraft = (storyId, target, text, history) =>
  fetch(`/api/stories/${storyId}/interview/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target, text, history }),
  }).then(json);

// Same ghostwriter again, to turn one info card's summary into a personal
// account - card is the current (possibly unsaved) card data.
export const infoCardInterviewTurn = (storyId, stopId, card, history) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/info-cards/interview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ card, history }),
  }).then(json);

export const infoCardInterviewDraft = (storyId, stopId, card, history) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/info-cards/interview/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ card, history }),
  }).then(json);

export const importNotes = (storyId, { text, url }) =>
  fetch(`/api/stories/${storyId}/import-notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, url }),
  }).then(json);

export const generateInfoCard = (storyId, stopId, placeName) =>
  fetch(`/api/stories/${storyId}/stops/${stopId}/info-cards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ placeName }),
  }).then(json);

export const fetchMatchingPhotos = (storyId, stopId, placeName) =>
  fetch(
    `/api/stories/${storyId}/stops/${stopId}/places/${encodeURIComponent(placeName)}/photos`
  ).then(json);

export const fetchBookProducts = () => fetch("/api/book-products").then(json);
export const fetchBookPreviewHtml = (id, story) =>
  fetch(`/api/stories/${id}/book-preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ story }),
  }).then(async (res) => {
    if (!res.ok) throw new Error((await res.text()) || `Request failed (${res.status})`);
    return res.text();
  });
export const startBookExport = (id, story) =>
  fetch(`/api/stories/${id}/book-export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ story }),
  }).then(json);
export const fetchBookExport = (jobId) => fetch(`/api/book-exports/${jobId}`).then(json);

// What adding `theme` to the story would match - count, span, thumbnails -
// without changing anything (POST /stories/:id/theme-preview).
export const previewThemeSection = (id, theme) =>
  fetch(`/api/stories/${id}/theme-preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme }),
  }).then(json);

// Sections that came from a filter: what an edit would change, and applying it.
export const previewSectionEdit = (id, themeId, patch) =>
  fetch(`/api/stories/${id}/theme-sections/${encodeURIComponent(themeId)}/preview-edit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patch }),
  }).then(json);

export const applySectionEdit = (id, themeId, patch) =>
  fetch(`/api/stories/${id}/theme-sections/${encodeURIComponent(themeId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patch }),
  }).then(json);

// Photos in the story's scope that no section holds, and adding some by hand.
export const fetchUnassignedPhotos = (id, offset = 0, limit = 60) =>
  fetch(`/api/stories/${id}/unassigned?offset=${offset}&limit=${limit}`).then(json);

export const addPhotosToStop = (id, stopId, photoUids) =>
  fetch(`/api/stories/${id}/stops/${stopId}/add-photos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ photoUids }),
  }).then(json);
