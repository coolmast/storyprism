import { useEffect, useState } from "react";
import { previewSectionEdit, applySectionEdit } from "./api.js";
import { useI18n } from "./i18n.jsx";
import { Modal } from "./ui/index.js";

// Edit the filter a section was created from (a date range or a search):
// shows what the change would do before applying it. Photos that still match
// keep everything the user did to them (server: sectionEdit.js).
export default function SectionFilterEdit({ open, onClose, storyId, theme, beforeWrite, onApplied }) {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");
  const [state, setState] = useState({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  // Start from the section's current filter each time the dialog opens.
  useEffect(() => {
    if (!open || !theme) return;
    setTitle(theme.title || "");
    setFrom(theme.from || "");
    setTo(theme.to || "");
    setQuery(theme.query || "");
    setState({ status: "idle" });
    setError(null);
  }, [open, theme]);

  const patch = {
    title,
    ...(theme?.type === "trip" ? { from, to } : {}),
    ...(theme?.type === "query" ? { query } : {}),
  };
  const patchKey = JSON.stringify(patch);
  const complete = !!theme && title.trim() && (theme.type !== "trip" || (from && to && from <= to)) && (theme.type !== "query" || query.trim());

  useEffect(() => {
    if (!open || !theme || !complete) return undefined;
    let cancelled = false;
    setState({ status: "loading" });
    const timer = setTimeout(() => {
      previewSectionEdit(storyId, theme.id, JSON.parse(patchKey))
        .then((data) => !cancelled && setState({ status: "ok", data }))
        .catch((e) => !cancelled && setState({ status: "error", message: e.message }));
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, storyId, theme, patchKey, complete]);

  const data = state.status === "ok" ? state.data : null;
  const unusable = !data || data.invalidQuery || data.noMatch;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      if (beforeWrite && !(await beforeWrite())) throw new Error(t("saveBeforeFailed"));
      const result = await applySectionEdit(storyId, theme.id, patch);
      onApplied(result);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("editFilterTitle")}
      footer={
        <>
          <button type="button" className="link-btn" onClick={onClose}>
            {t("cancel")}
          </button>
          <button type="button" className="save-btn" onClick={save} disabled={saving || unusable || !complete}>
            {t("editFilterSave")}
          </button>
        </>
      }
    >
      {theme && (
        <div className="filter-edit">
          <p className="route-embed-hint">{t("editFilterHint")}</p>
          <label className="filter-edit-field">
            <span className="control-label">{t("editFilterTitleLabel")}</span>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          {theme.type === "trip" && (
            <div className="filter-edit-dates">
              <input type="date" aria-label={t("dateFromLabel")} value={from} onChange={(e) => setFrom(e.target.value)} />
              <input type="date" aria-label={t("dateToLabel")} value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
          )}
          {theme.type === "query" && (
            <label className="filter-edit-field">
              <span className="control-label">{t("editFilterQueryLabel")}</span>
              <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          )}

          <div className="theme-preview" aria-live="polite">
            {state.status === "loading" && <p className="hint">{t("previewLoading")}</p>}
            {state.status === "error" && <p className="error">{state.message}</p>}
            {data?.invalidQuery && <p className="error">{t("previewInvalidQuery")}</p>}
            {data?.noMatch && <p className="hint">{t("editFilterNoMatch")}</p>}
            {data && !data.invalidQuery && !data.noMatch && (
              <>
                <p className="theme-preview-summary">
                  <strong>{t("previewCount", data.photoCount)}</strong> · {t("editFilterSummary", data.add, data.remove, data.keep)}
                </p>
                {data.thumbs.length > 0 && (
                  <div className="theme-preview-thumbs">
                    {data.thumbs.map((src, i) => (
                      <img key={i} src={src} alt="" loading="lazy" />
                    ))}
                  </div>
                )}
                {data.capped && <p className="route-embed-hint">{t("editFilterCapped", data.matchCount, data.sectionCap)}</p>}
              </>
            )}
          </div>
          {error && <p className="error">{error}</p>}
        </div>
      )}
    </Modal>
  );
}
