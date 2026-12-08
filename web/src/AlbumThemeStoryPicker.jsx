import { useState } from "react";
import { createStory } from "./api.js";
import { useI18n } from "./i18n.jsx";
import { Card } from "./ui/index.js";
import AlbumList from "./AlbumList.jsx";

// "Album nach Themen" source: pick ONE album as the book's pool of photos.
// Like the date-range yearbook (ThemeStoryPicker.jsx) the story starts out
// completely empty; every section (a city, a trip, a label, a person, a
// hand-typed PhotoPrism search, or "everything else, by month") is carved
// out of that album afterward in the editor's "Add section" panel, and
// "check for new photos" re-reads the album.
export default function AlbumThemeStoryPicker({ albums, lang, onCreated }) {
  const { t } = useI18n();
  const [albumUid, setAlbumUid] = useState(null);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);

  const selected = albums.find((a) => a.uid === albumUid);

  async function handleCreate() {
    setCreating(true);
    setError(null);
    try {
      const story = await createStory({ albumPlan: { albumUid }, title, contentLanguage: lang });
      onCreated(story);
    } catch (e) {
      setError(e.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="theme-picker-flow">
      <Card className="theme-source-picker">
        <p className="route-embed-hint">{t("albumThemeModeHint")}</p>
        <AlbumList
          albums={albums}
          selectedUids={new Set(albumUid ? [albumUid] : [])}
          onToggle={(uid) => setAlbumUid((cur) => (cur === uid ? null : uid))}
        />
        {!selected && <p className="hint">{t("pickAlbumThemeHint")}</p>}
        {selected && (
          <>
            <input
              className="date-range-title-input"
              placeholder={selected.title}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            {error && <p className="error">{error}</p>}
            <button className="save-btn" onClick={handleCreate} disabled={creating}>
              {creating ? t("creating") : t("createAlbumThemeStoryBtn")}
            </button>
          </>
        )}
        {!selected && error && <p className="error">{error}</p>}
      </Card>
    </div>
  );
}
