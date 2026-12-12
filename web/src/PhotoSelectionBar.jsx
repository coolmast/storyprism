import { useState } from "react";
import { useI18n } from "./i18n.jsx";

// Appears while photos are selected: move them together to the start or end
// of a section (any, including their own), or clear the selection.
export default function PhotoSelectionBar({ count, stops, onMove, onClear }) {
  const { t } = useI18n();
  const [target, setTarget] = useState("");
  const chosen = stops.some((s) => s.id === target) ? target : stops[0]?.id || "";
  return (
    <div className="selection-bar" role="region" aria-label={t("selectionCount", count)}>
      <span className="selection-count">{t("selectionCount", count)}</span>
      <label className="selection-target">
        <span className="control-label">{t("selectionMoveTo")}</span>
        <select className="settings-select" value={chosen} onChange={(e) => setTarget(e.target.value)}>
          {stops.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1}. {s.heading || s.placeLabel}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="ai-btn small selection-start" onClick={() => onMove(chosen, "start")}>
        {t("selectionToStart")}
      </button>
      <button type="button" className="ai-btn small selection-end" onClick={() => onMove(chosen, "end")}>
        {t("selectionToEnd")}
      </button>
      <button type="button" className="link-btn selection-clear" onClick={onClear}>
        {t("selectionClear")}
      </button>
    </div>
  );
}
