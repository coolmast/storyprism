import { useCallback, useEffect, useState } from "react";
import { fetchUnassignedPhotos, addPhotosToStop } from "./api.js";
import { useI18n } from "./i18n.jsx";

const PAGE = 60;

// Photos inside the story's source that no section holds, with a way to put
// some of them into a section by hand (typically photos with missing
// metadata). Loads lazily when opened; writes straight to the story, so the
// editor saves its own edits first (beforeWrite).
export default function UnassignedPhotos({ storyId, stops, disabled, beforeWrite, refreshKey, onAdded }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null); // { total, undated, photos }
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [target, setTarget] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(
    async (offset) => {
      setLoading(true);
      setError(null);
      try {
        const page = await fetchUnassignedPhotos(storyId, offset, PAGE);
        setData((prev) => (offset === 0 || !prev ? page : { ...page, photos: [...prev.photos, ...page.photos] }));
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    },
    [storyId]
  );

  // Reload whenever the card opens or the story changed underneath it.
  useEffect(() => {
    if (open) {
      setSelected(new Set());
      void load(0);
    }
  }, [open, refreshKey, load]);

  useEffect(() => {
    if (!target && stops.length) setTarget(stops[0].id);
  }, [stops, target]);

  function toggle(uid) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }

  async function add() {
    setAdding(true);
    setError(null);
    try {
      if (beforeWrite && !(await beforeWrite())) throw new Error(t("saveBeforeFailed"));
      const result = await addPhotosToStop(storyId, target, [...selected]);
      setSelected(new Set());
      onAdded(result);
    } catch (e) {
      setError(e.message);
    } finally {
      setAdding(false);
    }
  }

  const fmt = (iso) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });

  return (
    <details className="add-section-card unassigned-card" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="add-section-title">{data ? t("unassignedTitle", data.total) : t("unassignedTitle", "…")}</span>
        <span className="add-section-sub">{t("unassignedSub")}</span>
      </summary>
      {error && <p className="error">{error}</p>}
      {loading && !data && <p className="hint">{t("previewLoading")}</p>}
      {data && data.total === 0 && <p className="hint">{t("unassignedEmpty")}</p>}
      {data && data.total > 0 && (
        <fieldset disabled={disabled} className="theme-section-fieldset">
          <p className="route-embed-hint">
            {t("unassignedSelectHint")}
            {data.undated > 0 && ` ${t("unassignedUndated", data.undated)}.`}
          </p>
          <div className="unassigned-grid">
            {data.photos.map((p) => (
              <div key={p.uid} className="unassigned-cell">
                <button
                  type="button"
                  className={`unassigned-tile ${selected.has(p.uid) ? "selected" : ""}`}
                  aria-pressed={selected.has(p.uid)}
                  onClick={() => toggle(p.uid)}
                  title={p.title || undefined}
                >
                  <img src={p.thumbUrl} alt="" loading="lazy" />
                  <span className="unassigned-date">{p.takenAt ? fmt(p.takenAt) : t("photoNoDate")}</span>
                </button>
                {p.photoprismUrl && (
                  <a
                    className="photo-act unassigned-open"
                    href={p.photoprismUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t("unassignedOpenInPhotoprism")}
                    aria-label={t("unassignedOpenInPhotoprism")}
                  >
                    ↗
                  </a>
                )}
              </div>
            ))}
          </div>
          {data.photos.length < data.total && (
            <button type="button" className="link-btn" onClick={() => load(data.photos.length)} disabled={loading}>
              {t("unassignedMore")}
            </button>
          )}
          {stops.length === 0 ? (
            <p className="route-embed-hint">{t("unassignedNoSections")}</p>
          ) : (
            <div className="unassigned-actions">
              <label>
                <span className="control-label">{t("unassignedPickTarget")}</span>{" "}
                <select className="settings-select" value={target} onChange={(e) => setTarget(e.target.value)}>
                  {stops.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      {i + 1}. {s.heading || s.placeLabel}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="ai-btn" onClick={add} disabled={adding || selected.size === 0 || !target}>
                {t("unassignedAdd", selected.size)}
              </button>
            </div>
          )}
        </fieldset>
      )}
    </details>
  );
}
