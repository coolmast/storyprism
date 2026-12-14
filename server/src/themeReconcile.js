// Which photos of a "Nach Themen" story count as already placed for one theme
// section when "check for new photos" / "add section" reconcile the story.
//
// A photo is placed if it sits in that section itself, or in a section without
// a theme of its own: those come from splitting a theme section (or were made
// by hand) and hold photos that were moved out of it. Looking at the section
// alone re-added every moved photo as "new", and each following split then
// produced another copy of the same section. Sections of *other* themes do not
// count: one photo may belong to several themes on purpose (see
// planThemeStops in stories.js).
export function placedPhotoUids(stopId, existingStops, existingRows) {
  const unthemed = new Set(existingStops.filter((s) => !s.themeId).map((s) => s.id));
  unthemed.add(stopId);
  return new Set(existingRows.filter((r) => unthemed.has(r.stopId)).map((r) => r.photoUid));
}
