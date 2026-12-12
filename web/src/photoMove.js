// Moving several selected photos at once, to the start or end of a section
// (the same one or another). Pure: draft in, new draft out.
//
// Photos keep their relative order (section order, then photo order).
// Sub-headings and info cards that were anchored after a photo that leaves
// are re-anchored to the nearest earlier photo that stays, so they keep
// their spot instead of jumping. A photo that changes section loses its
// "featured" flag (one per section), like a single drag does.
export function moveSelectedPhotos(draft, ids, toStopId, where) {
  const toIdx = draft.stops.findIndex((s) => s.id === toStopId);
  if (toIdx < 0 || !ids?.size) return draft;
  const moved = [];
  for (const s of draft.stops) for (const p of s.photos) if (p.included && ids.has(p.id)) moved.push({ photo: p, from: s.id });
  if (!moved.length) return draft;
  const movedIds = new Set(moved.map((m) => m.photo.id));

  const stops = draft.stops.map((s) => {
    if (!s.photos.some((p) => movedIds.has(p.id))) return s;
    const anchor = (id) => {
      for (let k = s.photos.findIndex((p) => p.id === id); k >= 0; k--) if (!movedIds.has(s.photos[k].id)) return s.photos[k].id;
      return "";
    };
    const fix = (list) => (list || []).map((m) => (movedIds.has(m.afterPhotoId) ? { ...m, afterPhotoId: anchor(m.afterPhotoId) } : m));
    return { ...s, photos: s.photos.filter((p) => !movedIds.has(p.id)), subheadings: fix(s.subheadings), infoCards: fix(s.infoCards) };
  });

  const target = stops[toIdx];
  const incoming = moved.map((m) => ({ ...m.photo, included: true, featured: m.from === toStopId ? m.photo.featured : false }));
  const included = target.photos.filter((p) => p.included);
  const excluded = target.photos.filter((p) => !p.included);
  stops[toIdx] = { ...target, photos: [...(where === "start" ? [...incoming, ...included] : [...included, ...incoming]), ...excluded] };
  return { ...draft, stops };
}
