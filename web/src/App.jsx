import { useEffect, useRef, useState } from "react";
import {
  fetchAlbums,
  fetchItinerary,
  fetchItineraryByDate,
  fetchStories,
  fetchStory,
  createStory,
  deleteStory,
  importStoryFile,
} from "./api.js";
import AlbumList from "./AlbumList.jsx";
import ThemeStoryPicker from "./ThemeStoryPicker.jsx";
import AlbumThemeStoryPicker from "./AlbumThemeStoryPicker.jsx";
import ItineraryMap from "./ItineraryMap.jsx";

const SOURCE_URL = "https://github.com/coolmast/storyprism";
import StopList from "./StopList.jsx";
import StoryList from "./StoryList.jsx";
import StoryEditor from "./StoryEditor.jsx";
import ThemeToggle from "./ThemeToggle.jsx";
import { useVersion, useNewVersionAvailable } from "./useVersion.js";
import { useI18n, UI_LANGUAGES } from "./i18n.jsx";
import { Card, Modal, useToast } from "./ui/index.js";
import "./App.css";

const LANG_FLAG = { en: "🇬🇧", de: "🇩🇪", da: "🇩🇰" };

function NewStoryIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="10" cy="10" r="7.2" />
      <path d="M10 6.8v6.4M6.8 10h6.4" />
    </svg>
  );
}

function LibraryIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 4.5c1.6-.7 3.6-.7 5.5.3v10.7c-1.9-1-3.9-1-5.5-.3z" />
      <path d="M16.5 4.5c-1.6-.7-3.6-.7-5.5.3v10.7c1.9-1 3.9-1 5.5-.3z" />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12.5 4.5 6.5 10l6 5.5" />
    </svg>
  );
}

function CollapseIcon({ collapsed }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={collapsed ? "M8 4.5 13.5 10 8 15.5" : "M12 4.5 6.5 10l5.5 5.5"} />
    </svg>
  );
}

// Desktop-only (irrelevant on mobile, where the sidebar is a bottom tab bar
// instead) - remembered across reloads the same way the theme toggle is.
const SIDEBAR_STORAGE_KEY = "storyprism-sidebar-collapsed";

function readInitialSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export default function App() {
  // The top bar's height, for things that stick right below it (--topbar-h).
  const version = useVersion();
  const newVersionAvailable = useNewVersionAvailable();
  const topbarRef = useRef(null);
  useEffect(() => {
    const el = topbarRef.current;
    if (!el) return undefined;
    const set = () => document.documentElement.style.setProperty("--topbar-h", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { lang, setLang, t } = useI18n();
  const [tab, setTab] = useState("new"); // "new" | "stories" | "editor"
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readInitialSidebarCollapsed);
  const [source, setSource] = useState("album"); // "album" | "dateRange"

  const [albums, setAlbums] = useState([]);
  const [selectedUids, setSelectedUids] = useState(() => new Set());
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [rangeTitle, setRangeTitle] = useState("");
  const [stops, setStops] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);

  const [stories, setStories] = useState([]);
  const [activeStory, setActiveStory] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const showToast = useToast();

  useEffect(() => {
    fetchAlbums().then(setAlbums).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    try {
      if (sidebarCollapsed) localStorage.setItem(SIDEBAR_STORAGE_KEY, "1");
      else localStorage.removeItem(SIDEBAR_STORAGE_KEY);
    } catch {
      // Choice just won't survive a reload - nothing else breaks.
    }
  }, [sidebarCollapsed]);

  // The app is a single-page app with no URL routing beyond this - "tab"
  // was pure in-memory React state, so the address bar always stayed at
  // "/" no matter what you were doing. On mobile that's a real bug, not
  // just a cosmetic one: opening "View story" (a new tab with a map and
  // 50+ photos) is exactly the kind of thing that gets a backgrounded tab
  // evicted from memory under pressure, and when Android reloads it later
  // from its last URL, "/" always resets to the start screen - there was
  // no history entry anywhere that pointed back at "the editor for story
  // X". Same story for the actual back button/gesture. Fixing this means
  // reflecting the current story in the URL and restoring from it on
  // load/back, not just switching an in-memory tab.
  async function applyRoute() {
    const match = window.location.pathname.match(/^\/edit\/([^/]+)$/);
    if (match) {
      try {
        const story = await fetchStory(match[1]);
        setActiveStory(story);
        setTab("editor");
        return;
      } catch {
        // Story was deleted or the id is stale - fall through to a sane
        // default instead of showing a dead editor.
      }
    }
    setTab(window.location.pathname === "/library" ? "stories" : "new");
  }

  useEffect(() => {
    void applyRoute();
    window.addEventListener("popstate", applyRoute);
    return () => window.removeEventListener("popstate", applyRoute);
  }, []);

  function goTo(newTab, story = null) {
    setTab(newTab);
    if (story) setActiveStory(story);
    const path = newTab === "editor" && story ? `/edit/${story.id}` : newTab === "stories" ? "/library" : "/";
    if (window.location.pathname !== path) {
      window.history.pushState({}, "", path);
    }
  }

  useEffect(() => {
    if (source === "album") {
      if (selectedUids.size === 0) {
        setStops([]);
        return;
      }
      setLoading(true);
      setError(null);
      fetchItinerary([...selectedUids])
        .then(setStops)
        .catch((e) => setError(e.message))
        .finally(() => setLoading(false));
    } else if (source === "dateRange") {
      if (!dateFrom || !dateTo) {
        setStops([]);
        return;
      }
      setLoading(true);
      setError(null);
      fetchItineraryByDate(dateFrom, dateTo)
        .then(setStops)
        .catch((e) => setError(e.message))
        .finally(() => setLoading(false));
    }
    // "themes" manages its own preview state entirely inside
    // ThemeStoryPicker - no chronological itinerary to fetch here.
  }, [source, selectedUids, dateFrom, dateTo]);

  function toggleAlbum(uid) {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }

  function refreshStories() {
    fetchStories().then(setStories).catch((e) => setError(e.message));
  }

  useEffect(() => {
    if (tab === "stories") refreshStories();
  }, [tab]);

  async function handleCreateStory() {
    setCreating(true);
    setError(null);
    try {
      const payload =
        source === "album"
          ? { albumUids: [...selectedUids], contentLanguage: lang }
          : { dateFrom, dateTo, title: rangeTitle, contentLanguage: lang };
      const story = await createStory(payload);
      goTo("editor", story);
    } catch (e) {
      setError(e.message);
    } finally {
      setCreating(false);
    }
  }

  async function openStory(id) {
    const story = await fetchStory(id);
    goTo("editor", story);
  }

  async function importStoryFromFile(file) {
    try {
      const story = await importStoryFile(JSON.parse(await file.text()));
      refreshStories();
      showToast(t("importStoryDone", story.title), { tone: "ok" });
    } catch (e) {
      showToast(e instanceof SyntaxError ? t("importStoryBad") : e.message, { tone: "bad" });
    }
  }

  function requestDeleteStory(id) {
    setPendingDelete(id);
  }

  async function confirmDeleteStory() {
    const id = pendingDelete;
    setDeleting(true);
    try {
      await deleteStory(id);
      setPendingDelete(null);
      refreshStories();
      showToast(t("deleteStoryDone"), { tone: "ok" });
    } catch (e) {
      showToast(e.message, { tone: "bad" });
    } finally {
      setDeleting(false);
    }
  }

  const selectedAlbumsTitle = albums
    .filter((a) => selectedUids.has(a.uid))
    .map((a) => a.title)
    .join(" + ");
  const libraryActive = tab === "stories" || tab === "editor";
  const pageTitle =
    tab === "editor" ? activeStory?.title || t("tabMyStories") : tab === "stories" ? t("tabMyStories") : t("tabNewStory");

  return (
    <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <aside className="app-sidebar">
        <div className="app-brand">
          <span className="app-brand-mark" aria-hidden="true">📖</span>
          <div className="app-brand-text">
            <strong>{t("appTitle")}</strong>
            <span>{t("appTagline")}</span>
          </div>
        </div>
        <nav className="app-nav" aria-label={t("appTitle")}>
          <button
            className={tab === "new" ? "active" : ""}
            aria-current={tab === "new" ? "page" : undefined}
            title={sidebarCollapsed ? t("tabNewStory") : undefined}
            onClick={() => goTo("new")}
          >
            <NewStoryIcon />
            <span>{t("tabNewStory")}</span>
          </button>
          <button
            className={libraryActive ? "active" : ""}
            aria-current={libraryActive ? "page" : undefined}
            title={sidebarCollapsed ? t("tabMyStories") : undefined}
            onClick={() => goTo("stories")}
          >
            <LibraryIcon />
            <span>{t("tabMyStories")}</span>
          </button>
        </nav>
        {/* AGPL-3.0 section 13: people using a modified version over the network can get its source. */}
        <a className="sidebar-source" href={SOURCE_URL} target="_blank" rel="noreferrer">
          {t("sourceCode")}
        </a>
        {version && (
          <span className="sidebar-version" title={t("versionTitle")}>
            {version.version}
            {version.commit && !version.version.includes(version.commit) ? ` · ${version.commit}` : ""}
          </span>
        )}
        <button
          type="button"
          className="sidebar-collapse-btn"
          onClick={() => setSidebarCollapsed((c) => !c)}
          title={sidebarCollapsed ? t("expandSidebar") : t("collapseSidebar")}
          aria-label={sidebarCollapsed ? t("expandSidebar") : t("collapseSidebar")}
        >
          <CollapseIcon collapsed={sidebarCollapsed} />
        </button>
      </aside>

      <div className="app-main">
        <header className="app-topbar" ref={topbarRef}>
          {tab === "editor" && (
            <button className="topbar-back" onClick={() => goTo("stories")} aria-label={t("backToStories")}>
              <BackIcon />
            </button>
          )}
          <h2 className="topbar-title">{pageTitle}</h2>
          <div className="topbar-actions">
            <ThemeToggle />
            <div className="lang-switcher" role="tablist" aria-label={t("uiLanguageLabel")}>
              {UI_LANGUAGES.map((code) => (
                <button
                  key={code}
                  role="tab"
                  aria-selected={lang === code}
                  className={lang === code ? "active" : ""}
                  onClick={() => setLang(code)}
                >
                  {LANG_FLAG[code]} <span className="lang-switcher-code">{code.toUpperCase()}</span>
                </button>
              ))}
            </div>
          </div>
        </header>

        {newVersionAvailable && (
          <div className="update-banner" role="status">
            <span>{t("newVersionBanner")}</span>
            <button type="button" className="ai-btn" onClick={() => window.location.reload()}>
              {t("newVersionReload")}
            </button>
          </div>
        )}
        <main className="app-content">
      {tab === "new" && (
        <div className="app-body">
          <aside className="sidebar">
            <div className="source-toggle">
              <button className={source === "album" ? "active" : ""} onClick={() => setSource("album")}>
                {t("sourceAlbum")}
              </button>
              <button
                className={source === "dateRange" ? "active" : ""}
                onClick={() => setSource("dateRange")}
              >
                {t("sourceDateRange")}
              </button>
              <button
                className={source === "albumThemes" ? "active" : ""}
                onClick={() => setSource("albumThemes")}
              >
                {t("sourceAlbumThemes")}
              </button>
              <button className={source === "themes" ? "active" : ""} onClick={() => setSource("themes")}>
                {t("sourceThemes")}
              </button>
            </div>
            <p className="source-desc">{t(`source${source[0].toUpperCase()}${source.slice(1)}Desc`)}</p>
            {error && <p className="error">{error}</p>}
            {source === "album" && (
              <AlbumList albums={albums} selectedUids={selectedUids} onToggle={toggleAlbum} />
            )}
            {source === "dateRange" && (
              <Card className="date-range-picker">
                <p className="route-embed-hint">{t("dateRangeHint")}</p>
                <label className="date-range-field">
                  {t("dateFromLabel")}
                  <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                </label>
                <label className="date-range-field">
                  {t("dateToLabel")}
                  <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                </label>
                <input
                  className="date-range-title-input"
                  placeholder={t("customTitlePlaceholder")}
                  value={rangeTitle}
                  onChange={(e) => setRangeTitle(e.target.value)}
                />
              </Card>
            )}
          </aside>
          <main className="content">
            {source === "album" && selectedUids.size === 0 && <p className="hint">{t("pickAlbumHint")}</p>}
            {source === "dateRange" && !(dateFrom && dateTo) && (
              <p className="hint">{t("pickDateRangeHint")}</p>
            )}
            {((source === "album" && selectedUids.size > 0) || (source === "dateRange" && dateFrom && dateTo)) && (
              <>
                <div className="content-header">
                  <h2>
                    {source === "album" ? selectedAlbumsTitle : rangeTitle || `${dateFrom} – ${dateTo}`}
                  </h2>
                  <button className="save-btn" onClick={handleCreateStory} disabled={creating}>
                    {creating
                      ? t("creating")
                      : source === "album"
                      ? t("createStoryBtn", selectedUids.size)
                      : t("createStoryFromRangeBtn")}
                  </button>
                </div>
                {loading && <p>{t("loadingItinerary")}</p>}
                {!loading && (
                  <>
                    <ItineraryMap stops={stops} />
                    <StopList stops={stops} />
                  </>
                )}
              </>
            )}
            {source === "themes" && (
              <ThemeStoryPicker lang={lang} onCreated={(story) => goTo("editor", story)} />
            )}
            {source === "albumThemes" && (
              <AlbumThemeStoryPicker albums={albums} lang={lang} onCreated={(story) => goTo("editor", story)} />
            )}
          </main>
        </div>
      )}

      {tab === "stories" && (
        <div className="app-body single">
          <main className="content">
            {error && <p className="error">{error}</p>}
            <StoryList
              stories={stories}
              onOpen={openStory}
              onDelete={requestDeleteStory}
              onImport={importStoryFromFile}
              onCreateNew={() => goTo("new")}
            />
          </main>
        </div>
      )}

      {tab === "editor" && activeStory && (
        <div className="app-body single">
          <main className="content">
            <StoryEditor story={activeStory} onSaved={(s) => setActiveStory(s)} />
          </main>
        </div>
      )}
        </main>
      </div>

      <nav className="app-tabbar" aria-label={t("appTitle")}>
        <button
          className={tab === "new" ? "active" : ""}
          aria-current={tab === "new" ? "page" : undefined}
          onClick={() => goTo("new")}
        >
          <NewStoryIcon />
          <span>{t("tabNewStory")}</span>
        </button>
        <button
          className={libraryActive ? "active" : ""}
          aria-current={libraryActive ? "page" : undefined}
          onClick={() => goTo("stories")}
        >
          <LibraryIcon />
          <span>{t("tabMyStories")}</span>
        </button>
      </nav>

      <Modal
        open={pendingDelete != null}
        onClose={() => setPendingDelete(null)}
        title={t("deleteStoryTitle")}
        footer={
          <>
            <button type="button" className="link-btn" onClick={() => setPendingDelete(null)}>
              {t("cancel")}
            </button>
            <button type="button" className="ui-danger-btn" onClick={confirmDeleteStory} disabled={deleting}>
              {deleting ? t("deleting") : t("deleteStoryTitle")}
            </button>
          </>
        }
      >
        <p>{t("deleteStoryConfirm")}</p>
      </Modal>
    </div>
  );
}
