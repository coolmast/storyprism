import { useEffect, useRef, useState } from "react";
import Sortable from "sortablejs";
import { useI18n } from "./i18n.jsx";

// Drag handle keeps the checkbox/textarea/buttons inside each card
// clickable - Sortable only starts a drag from ".drag-handle".
export default function IncludedPhotoGrid({
  stopId,
  photos,
  onReorder,
  onMove,
  onUpdatePhoto,
  onToggleFeatured,
  onPhotoClick,
  onDraftCaption,
  onSplitHere,
  busy,
  allPhotos = photos,
  markers = [],
  onMoveMarker,
  selected,
  onSelect,
  photoLink,
}) {
  const { t } = useI18n();
  const gridRef = useRef(null);
  const [openCaptions, setOpenCaptions] = useState({});
  const onMoveRef = useRef(onMoveMarker);
  // Shift-click selects the range from the last clicked photo of this section.
  const lastSelected = useRef(null);
  const photosRef = useRef(photos);
  // Keep the refs current after every render (never write a ref while rendering).
  useEffect(() => {
    onMoveRef.current = onMoveMarker;
    photosRef.current = photos;
  });

  // Info cards and sub-headings appear as markers between the photos, at the
  // spot the book will put them. A marker follows photo `afterPhotoId` ("" =
  // before the first photo); one whose photo is no longer in the list (taken
  // out of the book) stays after the nearest earlier photo that is. Markers
  // saved before exact positions only have a 0-1 fraction.
  const entries = [];
  {
    const at = (m) => {
      if (typeof m.afterPhotoId === "string") {
        if (m.afterPhotoId === "") return 0;
        const k = allPhotos.findIndex((p) => p.id === m.afterPhotoId);
        if (k >= 0) {
          for (let j = k; j >= 0; j--) {
            const idx = photos.findIndex((p) => p.id === allPhotos[j].id);
            if (idx >= 0) return idx + 1;
          }
          return 0;
        }
      }
      return Math.round((m.fraction ?? 0) * photos.length);
    };
    const slots = markers.map((m, order) => ({ m, pos: at(m), order })).sort((a, b) => a.pos - b.pos || a.order - b.order);
    let q = 0;
    for (let i = 0; i <= photos.length; i++) {
      while (q < slots.length && slots[q].pos <= i) entries.push({ marker: slots[q++].m });
      if (i < photos.length) entries.push({ photo: photos[i], index: i });
    }
  }

  useEffect(() => {
    if (!gridRef.current) return;
    // Shared group name across every stop's grid, so a photo can be dragged
    // out of one section and dropped straight into another - the rare fix
    // for a photo whose EXIF timestamp put it in the wrong stop to begin
    // with. Same handle as a same-stop reorder; sortablejs tells the two
    // apart itself via evt.from/evt.to.
    const sortable = Sortable.create(gridRef.current, {
      animation: 150,
      handle: ".drag-handle",
      forceFallback: true,
      // Markers only move within their own section.
      group: { name: "included-photos", put: (to, from, dragEl) => !dragEl.dataset.markerId || to === from },
      onEnd: (evt) => {
        const fromStopId = evt.from.dataset.stopId;
        const toStopId = evt.to.dataset.stopId;
        const kids = [...evt.to.children];
        if (evt.item.dataset.markerId) {
          // New spot = right after the nearest photo above the marker.
          if (fromStopId !== toStopId) return;
          let afterPhotoId = "";
          for (let k = kids.indexOf(evt.item) - 1; k >= 0; k--) {
            if (kids[k].dataset.photoId) {
              afterPhotoId = kids[k].dataset.photoId;
              break;
            }
          }
          if (evt.oldIndex !== evt.newIndex) onMoveRef.current?.(evt.item.dataset.markerType, evt.item.dataset.markerId, afterPhotoId);
          return;
        }
        // Photo indices ignore the markers interleaved in the grid.
        const photoIndexIn = (list, el) => list.slice(0, list.indexOf(el)).filter((c) => c.dataset.photoId).length;
        const newPhotoIndex = photoIndexIn(kids, evt.item);
        if (fromStopId !== toStopId) {
          // sortablejs physically relocated evt.item into the other grid's
          // DOM subtree - React still thinks it owns that node under the
          // *old* parent, and its next reconcile (triggered by the state
          // update below) crashes trying to remove a child that's no
          // longer there ("Failed to execute 'removeChild'..."). Put the
          // node back where React last rendered it before handing the
          // actual move to React via state, the standard fix for
          // sortablejs across more than one React-owned list.
          evt.from.insertBefore(evt.item, evt.from.children[evt.oldIndex] || null);
          onMove(evt.item.dataset.photoId, fromStopId, toStopId, newPhotoIndex);
        } else if (evt.oldIndex !== evt.newIndex) {
          const oldPhotoIndex = photosRef.current.findIndex((p) => p.id === evt.item.dataset.photoId);
          if (oldPhotoIndex !== newPhotoIndex) onReorder(stopId, oldPhotoIndex, newPhotoIndex);
        }
      },
    });
    return () => sortable.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopId]);

  return (
    <div className="photo-grid" ref={gridRef} data-stop-id={stopId}>
      {entries.map((entry) =>
        entry.marker ? (
          <div
            className={`photo-card marker-card marker-${entry.marker.type}`}
            key={`m-${entry.marker.type}-${entry.marker.id}`}
            data-marker-id={entry.marker.id}
            data-marker-type={entry.marker.type}
          >
            <span className="drag-handle" title={t("dragHandleTitle")}>
              &#10021;
            </span>
            <span className="marker-icon" aria-hidden="true">
              {entry.marker.icon}
            </span>
            <span className="marker-label">{entry.marker.label || t("markerUntitled")}</span>
          </div>
        ) : (
          renderPhoto(entry.photo, entry.index)
        )
      )}
    </div>
  );

  function renderPhoto(photo, i) {
    // A caption stays visible when it has text; otherwise it opens on demand.
    const captionOpen = openCaptions[photo.id] ?? !!photo.caption?.trim();
    return (
        <div className={`photo-card ${photo.included ? "" : "excluded"} ${selected?.has(photo.id) ? "selected" : ""}`} key={photo.id} data-photo-id={photo.id}>
          <span className="drag-handle" title={t("dragHandleTitle")}>
            &#10021;
          </span>
          {onSelect && (
            <button
              type="button"
              className={`photo-act photo-select ${selected?.has(photo.id) ? "on" : ""}`}
              title={t("selectPhotoTitle")}
              aria-label={t("selectPhotoTitle")}
              aria-pressed={!!selected?.has(photo.id)}
              onClick={(e) => {
                const on = !selected?.has(photo.id);
                const from = e.shiftKey && lastSelected.current != null ? lastSelected.current : i;
                const [a, b] = from < i ? [from, i] : [i, from];
                onSelect(photos.slice(a, b + 1).map((p) => p.id), on);
                lastSelected.current = i;
              }}
            >
              {selected?.has(photo.id) ? "✓" : ""}
            </button>
          )}
          {photoLink?.(photo) && (
            <a
              className="photo-act photo-open"
              href={photoLink(photo)}
              target="_blank"
              rel="noopener noreferrer"
              title={t("openInPhotoprism")}
              aria-label={t("openInPhotoprism")}
            >
              ↗
            </a>
          )}
          {photo.thumbUrl && (
            <div
              className={`photo-frame ${photo.included && onPhotoClick ? "clickable" : ""}`}
              title={photo.included && onPhotoClick ? t("showInBookTitle") : undefined}
              onClick={() => photo.included && onPhotoClick?.(photo.id)}
              role={photo.included && onPhotoClick ? "button" : undefined}
              tabIndex={photo.included && onPhotoClick ? 0 : undefined}
              onKeyDown={(e) => {
                if (e.key === "Enter" && photo.included) onPhotoClick?.(photo.id);
              }}
            >
              <img src={photo.thumbUrl} alt="" />
            </div>
          )}
          <div className="photo-actions">
            <label className="photo-act photo-include" title={t("include")}>
              <input
                type="checkbox"
                checked={photo.included}
                aria-label={t("include")}
                onChange={(e) => onUpdatePhoto(stopId, photo.id, { included: e.target.checked })}
              />
            </label>
            <button
              type="button"
              className={`photo-act ${captionOpen ? "on" : ""} ${photo.caption?.trim() ? "has" : ""}`}
              title={t("captionToggleTitle")}
              aria-expanded={captionOpen}
              onClick={() => setOpenCaptions((o) => ({ ...o, [photo.id]: !captionOpen }))}
            >
              💬
            </button>
            <button
              type="button"
              className={`photo-act ${photo.featured ? "on" : ""}`}
              title={photo.featured ? t("featuredTitle") : t("makeFeaturedTitle")}
              aria-pressed={!!photo.featured}
              onClick={() => onToggleFeatured(stopId, photo.id)}
            >
              {photo.featured ? "★" : "☆"}
            </button>
            <button
              type="button"
              className={`photo-act ${photo.bookBig ? "on" : ""}`}
              title={photo.bookBig ? t("bigTitle") : t("makeBigTitle")}
              aria-pressed={!!photo.bookBig}
              onClick={() => onUpdatePhoto(stopId, photo.id, { bookBig: !photo.bookBig })}
            >
              ⤢
            </button>
            {onSplitHere && i > 0 && (
              <button
                type="button"
                className="photo-act photo-split"
                title={t("splitSectionHere")}
                aria-label={t("splitSectionHere")}
                onClick={() => onSplitHere(photo.id)}
              >
                {t("splitSectionShort")}
              </button>
            )}
          </div>
          {captionOpen && (
            <div className="photo-caption-box">
              <textarea
                placeholder={t("captionPlaceholder")}
                value={photo.caption}
                onChange={(e) => onUpdatePhoto(stopId, photo.id, { caption: e.target.value })}
              />
              <button
                className="ai-btn small"
                onClick={() => onDraftCaption(stopId, photo.id)}
                disabled={busy === photo.id}
              >
                {busy === photo.id ? "…" : t("draftCaptionBtn")}
              </button>
              {photo.caption?.trim() && (
                <label className="photo-book-caption-toggle">
                  <input
                    type="checkbox"
                    checked={!!photo.bookShowCaption}
                    onChange={(e) => onUpdatePhoto(stopId, photo.id, { bookShowCaption: e.target.checked })}
                  />
                  {t("showCaptionInBook")}
                </label>
              )}
            </div>
          )}
        </div>
    );
  }
}
