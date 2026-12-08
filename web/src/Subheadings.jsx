import { useI18n } from "./i18n.jsx";
import { uid } from "./uid.js";

// Short in-section headings for the printed book (e.g. one per day of a
// trip). Each sits as one line above the photo grid of the spread nearest
// to its position (0-100 % through the stop's photos); it never starts a new
// page or splits the photo block.
export default function Subheadings({ subheadings, onChange }) {
  const { t } = useI18n();
  const update = (id, patch) => onChange(subheadings.map((h) => (h.id === id ? { ...h, ...patch } : h)));
  const add = () => {
    const last = subheadings.at(-1);
    const next = last ? Math.min(1, (last.photoPosition ?? 0) + 0.2) : 0;
    onChange([...subheadings, { id: uid(), title: "", subtitle: "", style: "line", linePlacement: "top", photoPosition: next }]);
  };
  return (
    <div className="subheadings">
      <div className="subheadings-head">
        <span className="control-label">{t("subheadingsLabel")}</span>
        <button type="button" className="link-btn small" onClick={add}>
          {t("subheadingAdd")}
        </button>
      </div>
      {subheadings.length > 0 && <p className="route-embed-hint">{t("subheadingsHint")}</p>}
      {subheadings.map((h) => (
        <div className="subheading-row" key={h.id}>
          <input
            className="subheading-title"
            value={h.title}
            placeholder={t("subheadingTitlePlaceholder")}
            onChange={(e) => update(h.id, { title: e.target.value })}
          />
          <input
            className="subheading-subtitle"
            value={h.subtitle || ""}
            placeholder={t("subheadingSubtitlePlaceholder")}
            onChange={(e) => update(h.id, { subtitle: e.target.value })}
          />
          <select
            className="settings-select"
            value={h.style === "tile" ? "tile" : "line"}
            onChange={(e) => update(h.id, { style: e.target.value })}
          >
            <option value="line">{t("subheadingStyleLine")}</option>
            <option value="tile">{t("subheadingStyleTile")}</option>
          </select>
          {h.style !== "tile" && (
            <select
              className="settings-select"
              value={h.linePlacement || "top"}
              onChange={(e) => update(h.id, { linePlacement: e.target.value })}
            >
              <option value="top">{t("subheadingPlaceTop")}</option>
              <option value="between">{t("subheadingPlaceBetween")}</option>
              <option value="bottom">{t("subheadingPlaceBottom")}</option>
            </select>
          )}
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            value={Math.round((h.photoPosition ?? 0) * 100)}
            onChange={(e) => update(h.id, { photoPosition: Number(e.target.value) / 100 })}
          />
          <span className="info-card-placement-value">{t("placementPercent", Math.round((h.photoPosition ?? 0) * 100))}</span>
          <button type="button" className="link-btn small danger" onClick={() => onChange(subheadings.filter((x) => x.id !== h.id))}>
            {t("removeBtn")}
          </button>
        </div>
      ))}
    </div>
  );
}
