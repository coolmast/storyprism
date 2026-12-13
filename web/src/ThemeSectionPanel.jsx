import { useEffect, useState } from "react";
import { fetchThemeCandidates, addThemeSection } from "./api.js";
import { useI18n } from "./i18n.jsx";
import { uid } from "./uid.js";
import ThemePreview from "./ThemePreview.jsx";

// A click on a suggested chip - or filling in the custom-range/query form -
// first shows a preview of what that section would hold (ThemePreview.jsx,
// POST /stories/:id/theme-preview); only its "Add" button writes it to the
// story via POST /stories/:id/theme-sections (storyUpdate.js's
// addThemeToStory), which hands the freshly reconciled story back up.
// Nothing here builds a plan client-side; every candidate is exactly what
// /api/theme-candidates already suggests, scoped to the story's own pool.
function GroupChips({ label, items, onSelect, selectedId, disabled, renderPreview }) {
  if (items.length === 0) return null;
  return (
    <div className="theme-candidate-group">
      <span className="control-label">{label}</span>
      <div className="theme-chip-list" role="group" aria-label={label}>
        {items.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`theme-chip ${selectedId === c.id ? "active" : ""}`}
            onClick={() => onSelect(selectedId === c.id ? null : c)}
            aria-pressed={selectedId === c.id}
            disabled={disabled}
          >
            {c.title}
            <span className="theme-chip-count">{c.photoCount}</span>
          </button>
        ))}
      </div>
      {/* The preview opens right under the group of the chip that was clicked. */}
      {items.some((c) => c.id === selectedId) && renderPreview()}
    </div>
  );
}

export default function ThemeSectionPanel({ storyId, scope, existingThemeIds, disabled, beforeWrite, onAdded }) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [addingId, setAddingId] = useState(null);
  const [selected, setSelected] = useState(null);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [query, setQuery] = useState("");
  const [queryTitle, setQueryTitle] = useState("");

  useEffect(() => {
    if (!scope.albumUid && !(scope.from && scope.to)) return;
    let cancelled = false;
    setLoading(true);
    fetchThemeCandidates(scope)
      .then((data) => {
        if (!cancelled) setCandidates(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // scope is rebuilt every render by the caller - key the effect on its values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope.albumUid, scope.from, scope.to]);

  async function addTheme(theme) {
    setAddingId(theme.id);
    setError(null);
    try {
      if (beforeWrite && !(await beforeWrite())) throw new Error(t("saveBeforeFailed"));
      const result = await addThemeSection(storyId, theme);
      setSelected(null);
      onAdded(result);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setAddingId(null);
    }
  }

  const rangeTheme = customFrom && customTo ? { type: "trip", from: customFrom, to: customTo } : null;
  const queryTheme = query.trim() ? { type: "query", query: query.trim() } : null;

  async function addCustomRange() {
    if (!rangeTheme) return;
    const ok = await addTheme({
      id: `custom-${uid()}`,
      type: "trip",
      title: customTitle.trim() || `${customFrom} – ${customTo}`,
      from: customFrom,
      to: customTo,
    });
    if (!ok) return;
    setCustomFrom("");
    setCustomTo("");
    setCustomTitle("");
  }

  async function addQuery() {
    if (!query.trim()) return;
    const ok = await addTheme({
      id: `query-${uid()}`,
      type: "query",
      query: query.trim(),
      title: queryTitle.trim() || query.trim(),
    });
    if (!ok) return;
    setQuery("");
    setQueryTitle("");
  }

  function addLeftover() {
    void addTheme({ id: "leftover", type: "leftover" });
  }

  const visible = candidates && {
    tripThemes: candidates.tripThemes.filter((c) => !existingThemeIds.has(c.id)),
    contentThemes: candidates.contentThemes.filter((c) => !existingThemeIds.has(c.id)),
    peopleThemes: candidates.peopleThemes.filter((c) => !existingThemeIds.has(c.id)),
    placeThemes: (candidates.placeThemes || []).filter((c) => !existingThemeIds.has(c.id)),
  };
  const busy = !!addingId;
  const renderSelectedPreview = () => (
    <ThemePreview
      storyId={storyId}
      theme={selected}
      adding={busy}
      disabled={disabled}
      onAdd={() => addTheme(selected)}
      onClose={() => setSelected(null)}
    />
  );
  const anyDisabled = busy || disabled;

  return (
    <div className="theme-section-panel">
      <p className="route-embed-hint">{t("addSectionHint")}</p>
      {error && <p className="error">{error}</p>}
      {loading && <p className="hint">{t("discoveringThemes")}</p>}

      <fieldset disabled={disabled} className="theme-section-fieldset">
        {visible && (
          <>
            <GroupChips label={t("themeGroupTrips")} items={visible.tripThemes} onSelect={setSelected} selectedId={selected?.id} disabled={busy} renderPreview={renderSelectedPreview} />
            <GroupChips label={t("themeGroupPlaces")} items={visible.placeThemes} onSelect={setSelected} selectedId={selected?.id} disabled={busy} renderPreview={renderSelectedPreview} />
            <GroupChips label={t("themeGroupContent")} items={visible.contentThemes} onSelect={setSelected} selectedId={selected?.id} disabled={busy} renderPreview={renderSelectedPreview} />
            <GroupChips label={t("themeGroupPeople")} items={visible.peopleThemes} onSelect={setSelected} selectedId={selected?.id} disabled={busy} renderPreview={renderSelectedPreview} />
          </>
        )}

        <div className="theme-candidate-group">
          <span className="control-label">{t("themeGroupCustom")}</span>
          <div className="theme-custom-form">
            <input
              type="date"
              aria-label={t("dateFromLabel")}
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
            />
            <input
              type="date"
              aria-label={t("dateToLabel")}
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
            />
            <input
              type="text"
              placeholder={t("customTitlePlaceholder")}
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
            />
          </div>
          {rangeTheme && (
            <ThemePreview
              storyId={storyId}
              theme={rangeTheme}
              delay={300}
              adding={busy}
              disabled={disabled}
              onAdd={addCustomRange}
            />
          )}
        </div>

        <div className="theme-candidate-group">
          <span className="control-label">{t("themeGroupQuery")}</span>
          <p className="route-embed-hint">{t("themeQueryHint")}</p>
          <div className="theme-custom-form theme-query-form">
            <input
              type="text"
              placeholder={t("themeQueryPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <input
              type="text"
              placeholder={t("customTitlePlaceholder")}
              value={queryTitle}
              onChange={(e) => setQueryTitle(e.target.value)}
            />
          </div>
          {queryTheme && (
            <ThemePreview
              storyId={storyId}
              theme={queryTheme}
              delay={600}
              adding={busy}
              disabled={disabled}
              onAdd={addQuery}
            />
          )}
        </div>

        <button
          type="button"
          className="ai-btn"
          onClick={addLeftover}
          disabled={anyDisabled || existingThemeIds.has("leftover")}
        >
          {existingThemeIds.has("leftover") ? t("leftoverAlreadyAdded") : t("addLeftoverBtn")}
        </button>
      </fieldset>
    </div>
  );
}
