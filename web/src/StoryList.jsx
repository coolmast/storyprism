import { useRef } from "react";
import { useI18n } from "./i18n.jsx";
import { EmptyState } from "./ui/index.js";

export default function StoryList({ stories, onOpen, onDelete, onCreateNew, onImport }) {
  const { t, locale } = useI18n();
  const fileRef = useRef(null);
  if (stories.length === 0) {
    return (
      <EmptyState
        icon="📚"
        title={t("noStoriesYet")}
        hint={t("noStoriesHint")}
        action={
          onCreateNew ? (
            <button type="button" className="save-btn" onClick={onCreateNew}>
              {t("tabNewStory")}
            </button>
          ) : null
        }
      />
    );
  }

  return (
    <>
    <div className="story-list-tools">
      <button type="button" className="link-btn" onClick={() => fileRef.current?.click()}>
        {t("importStory")}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onImport?.(f);
        }}
      />
    </div>
    <ul className="story-list">
      {stories.map((s) => (
        <li key={s.id} className="story-card">
          <button className="story-card-main" onClick={() => onOpen(s.id)}>
            <h3>{s.title}</h3>
            <span>
              {t("storyCardMeta", s.albumTitle, s.stopCount, new Date(s.updatedAt).toLocaleDateString(locale))}
            </span>
          </button>
          <a className="story-card-export" href={`/api/stories/${s.id}/export`} download title={t("exportStoryTitle")} aria-label={t("exportStoryTitle")}>
            ⤓
          </a>
          <button className="story-card-delete" onClick={() => onDelete(s.id)} title={t("deleteStoryTitle")}>
            ✕
          </button>
        </li>
      ))}
    </ul>
    </>
  );
}
