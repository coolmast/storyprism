import { useEffect, useState } from "react";
import { previewThemeSection } from "./api.js";
import { useI18n } from "./i18n.jsx";

// "What's behind this?" card shown before a section is added: how many
// photos it matches, their time span, a few thumbnails, and the Add button.
// Loads whenever `theme` changes (after `delay` ms, so typing a search
// doesn't fire a PhotoPrism query per keystroke); a stale response for an
// earlier theme is ignored.
export default function ThemePreview({ storyId, theme, delay = 0, adding, disabled, onAdd, onClose }) {
  const { t, locale } = useI18n();
  const [state, setState] = useState({ status: "loading" });
  const key = JSON.stringify(theme);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    const timer = setTimeout(() => {
      previewThemeSection(storyId, JSON.parse(key))
        .then((data) => !cancelled && setState({ status: "ok", data }))
        .catch((e) => !cancelled && setState({ status: "error", message: e.message }));
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [storyId, key, delay]);

  const fmt = (iso) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
  const data = state.status === "ok" ? state.data : null;
  const invalid = data?.invalidQuery;
  const empty = data && !invalid && data.photoCount === 0;
  const canAdd = data && !invalid && !empty && !adding && !disabled;

  return (
    <div className="theme-preview" aria-live="polite">
      {state.status === "loading" && <p className="hint">{t("previewLoading")}</p>}
      {state.status === "error" && <p className="error">{state.message}</p>}
      {invalid && <p className="error">{t("previewInvalidQuery")}</p>}
      {empty && <p className="hint">{t("previewNoMatch")}</p>}
      {data && !invalid && !empty && (
        <>
          <p className="theme-preview-summary">
            <strong>{t("previewCount", data.photoCount)}</strong>
            {data.from && ` · ${fmt(data.from)}${fmt(data.from) === fmt(data.to) ? "" : ` – ${fmt(data.to)}`}`}
          </p>
          {data.thumbs.length > 0 && (
            <div className="theme-preview-thumbs">
              {data.thumbs.map((src, i) => (
                <img key={i} src={src} alt="" loading="lazy" />
              ))}
            </div>
          )}
          {data.photoCount > data.sectionCap && (
            <p className="route-embed-hint">{t("previewCapped", data.photoCount, data.sectionCap)}</p>
          )}
          {data.alreadyInBook > 0 && (
            <p className="route-embed-hint">{t("previewAlreadyInBook", data.alreadyInBook)}</p>
          )}
        </>
      )}
      <div className="theme-preview-actions">
        <button type="button" className="save-btn" onClick={onAdd} disabled={!canAdd}>
          {adding ? "…" : t("previewAddBtn")}
        </button>
        {onClose && (
          <button type="button" className="link-btn" onClick={onClose}>
            {t("previewCloseBtn")}
          </button>
        )}
      </div>
    </div>
  );
}
