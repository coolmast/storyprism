import { useCallback, useEffect, useRef, useState } from "react";
import Sortable from "sortablejs";
import {
  saveStory,
  draftCaption,
  researchPlace,
  fetchThemes,
  fetchLanguages,
  fetchAiTextModels,
  checkStoryUpdates,
  fetchStory,
  fetchStoryUpdated,
  fetchStoryVersions,
  fetchStoryVersion,
  interviewTurn,
  draftFromInterview,
  tripInterviewTurn,
  tripInterviewDraft,
} from "./api.js";
import IncludedPhotoGrid from "./IncludedPhotoGrid.jsx";
import PdfLivePreview from "./PdfLivePreview.jsx";
import GhostwriterPanel from "./GhostwriterPanel.jsx";
import RouteEmbeds from "./RouteEmbeds.jsx";
import NotesImportPanel from "./NotesImportPanel.jsx";
import InfoCards from "./InfoCards.jsx";
import Subheadings from "./Subheadings.jsx";
import Fold from "./Fold.jsx";
import ThemeSectionPanel from "./ThemeSectionPanel.jsx";
import SectionFilterEdit from "./SectionFilterEdit.jsx";
import UnassignedPhotos from "./UnassignedPhotos.jsx";
import { useI18n } from "./i18n.jsx";
import { uid } from "./uid.js";
import { logClient } from "./clientLog.js";
import { moveSelectedPhotos } from "./photoMove.js";
import PhotoSelectionBar from "./PhotoSelectionBar.jsx";
import { usePhotoprismLink } from "./usePhotoprismLink.js";
import { Modal, SegmentedControl, Toggle, useToast } from "./ui/index.js";

const THEME_LABEL_KEY = {
  coastal: "themeCoastal",
  monochrome: "themeMonochrome",
  vintage: "themeVintage",
  bold: "themeBold",
  ocean: "themeOcean",
  midnight: "themeMidnight",
  sunset: "themeSunset",
  sunrise: "themeSunrise",
  adventure: "themeAdventure",
  nordic: "themeNordic",
};

function formatRange(start, end, locale) {
  const opts = { day: "numeric", month: "short", year: "numeric" };
  const s = new Date(start).toLocaleDateString(locale, opts);
  const e = new Date(end).toLocaleDateString(locale, opts);
  return s === e ? s : `${s} – ${e}`;
}

export default function StoryEditor({ story, onSaved }) {
  const { t, locale } = useI18n();
  const showToast = useToast();
  const [draft, setDraft] = useState(story);
  const [saving, setSaving] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Autosave (see the block above markDirty): errors, a save from a second tab
  // that got there first, and the counter that tells a direct write to refresh.
  const [saveError, setSaveError] = useState(null);
  const [conflict, setConflict] = useState(null); // the story as saved elsewhere
  const [rev, setRev] = useState(0);
  const [structureKey, setStructureKey] = useState(0);
  // The version history: the list, and an older version loaded for a look
  // (nothing is saved until it is applied; autosave waits meanwhile).
  const [showVersions, setShowVersions] = useState(false);
  const [versions, setVersions] = useState(null);
  const [versionsError, setVersionsError] = useState(null);
  const [previewVersion, setPreviewVersion] = useState(null); // { id, createdAt }
  const [busy, setBusy] = useState(null); // id of photo/stop currently asking AI
  const [aiError, setAiError] = useState(null);
  const [themes, setThemes] = useState([]);
  const [languages, setLanguages] = useState([]);
  const [aiTextModels, setAiTextModels] = useState({ providers: [], defaultProvider: null, models: [], defaultModel: "" });
  const [collapsedStops, setCollapsedStops] = useState(() => new Set());
  // The filter-edit dialog: the theme (date range / search) of the section being edited.
  const [editingTheme, setEditingTheme] = useState(null);
  const [backdropPickerFor, setBackdropPickerFor] = useState(null);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  // Photo whose spread the preview should scroll to (set by a click on its tile).
  const [focusPhoto, setFocusPhoto] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const isThemePlan = draft.sourceType === "theme_plan" || draft.sourceType === "album_plan";
  const [addSectionOpen, setAddSectionOpen] = useState(draft.stops.length === 0);
  const [pendingRemoveStopId, setPendingRemoveStopId] = useState(null);
  const stopsListRef = useRef(null);

  function toggleFeatured(stopId, photoId) {
    markDirty((d) => ({
      ...d,
      stops: d.stops.map((s) =>
        s.id !== stopId
          ? s
          : {
              ...s,
              photos: s.photos.map((p) => ({
                ...p,
                featured: p.id === photoId ? !p.featured : false,
              })),
            }
      ),
    }));
  }

  // A click on a photo in the book preview: show its tile in the editor
  // (expanding its section; the narrow layout hides the editor behind the
  // preview, so there the preview closes first).
  function handleFocusPhoto(photoId) {
    const stop = draft.stops.find((s) => s.photos.some((p) => p.id === photoId));
    if (!stop) return;
    setCollapsedStops((prev) => {
      if (!prev.has(stop.id)) return prev;
      const next = new Set(prev);
      next.delete(stop.id);
      return next;
    });
    if (window.innerWidth < 1000) setShowPdfPreview(false);
    setTimeout(() => {
      const tile = document.querySelector(`.photo-card[data-photo-id="${CSS.escape(photoId)}"]`);
      if (!tile) return;
      tile.scrollIntoView({ block: "center", behavior: "smooth" });
      tile.classList.add("photo-flash");
      setTimeout(() => tile.classList.remove("photo-flash"), 1800);
    }, 150);
  }

  function toggleStopCollapsed(stopId) {
    setCollapsedStops((prev) => {
      const next = new Set(prev);
      if (next.has(stopId)) next.delete(stopId);
      else next.add(stopId);
      return next;
    });
  }

  function setAllStopsCollapsed(collapse) {
    setCollapsedStops(collapse ? new Set(draft.stops.map((s) => s.id)) : new Set());
  }

  useEffect(() => {
    setDraft(story);
    setDirty(false);
    baseRef.current = story.updatedAt;
    savedRevRef.current = revRef.current;
  }, [story]);

  useEffect(() => {
    fetchThemes().then(setThemes).catch(() => {});
    fetchLanguages().then(setLanguages).catch(() => {});
    fetchAiTextModels().then(setAiTextModels).catch(() => {});
  }, []);

  // --- Autosave -------------------------------------------------------------
  // Every change is saved ~1.5 s after the last one (8 s after a failure), the
  // button only shows the state. `revRef` counts edits, `savedRevRef` is the
  // edit the server has: a save that finishes while the user kept typing does
  // not replace the draft (it would swallow those edits); the next one sends
  // them. `baseRef` is the story version the edits started from: the server
  // refuses a save on top of a newer one (another tab or device) with 409.
  const draftRef = useRef(story);
  const revRef = useRef(0);
  const savedRevRef = useRef(0);
  const baseRef = useRef(story.updatedAt);
  const inflightRef = useRef(null);
  const conflictRef = useRef(null);
  const previewRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    draftRef.current = draft;
  });
  useEffect(() => {
    conflictRef.current = conflict;
    previewRef.current = previewVersion;
  }, [conflict, previewVersion]);

  function markDirty(updater) {
    revRef.current += 1;
    setRev(revRef.current);
    setDraft(updater);
    setDirty(true);
  }

  // One save request; true when the server has everything the user typed so far.
  async function saveOnce(force = false, extra = {}) {
    const sentRev = revRef.current;
    setSaving(true);
    try {
      const saved = await saveStory(draftRef.current.id, { ...draftRef.current, baseUpdatedAt: baseRef.current, ...(force ? { force: true } : {}), ...extra });
      baseRef.current = saved.updatedAt;
      savedRevRef.current = sentRev;
      if (mountedRef.current) {
        setSaveError(null);
        setConflict(null);
        if (extra.restoredFrom != null) setPreviewVersion(null);
        if (revRef.current === sentRev || extra.restoredFrom != null) {
          setDraft(saved);
          setDirty(false);
          onSaved?.(saved);
        }
      }
      return true;
    } catch (e) {
      if (mountedRef.current) {
        if (e.status === 409 && e.body?.story) setConflict(e.body.story);
        else setSaveError(e.message);
      }
      return false;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  // Saves until the server has all edits; false if that failed or a conflict
  // needs a decision. Safe to call at any time (saves never run in parallel).
  async function flushSave() {
    for (;;) {
      if (inflightRef.current) {
        await inflightRef.current;
        continue;
      }
      if (conflictRef.current) return false;
      // An older version is only being looked at: never save that as a normal edit.
      if (previewRef.current) return true;
      if (revRef.current === savedRevRef.current) return true;
      const p = saveOnce();
      inflightRef.current = p;
      const ok = await p;
      inflightRef.current = null;
      if (!ok) return false;
    }
  }
  const flushRef = useRef(flushSave);
  useEffect(() => {
    flushRef.current = flushSave;
  });

  useEffect(() => {
    if (!dirty || conflict || previewVersion) return undefined;
    const timer = setTimeout(() => flushRef.current(), saveError ? 8000 : 1500);
    return () => clearTimeout(timer);
  }, [rev, dirty, conflict, saveError, previewVersion]);

  // Leaving the page with unsaved edits asks first; hiding the tab or leaving
  // the editor saves right away.
  useEffect(() => {
    mountedRef.current = true;
    const onBeforeUnload = (e) => {
      if (revRef.current !== savedRevRef.current || inflightRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flushRef.current();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onHide);
      flushRef.current();
      mountedRef.current = false;
    };
  }, []);

  // The server wrote the story itself (add section, filter, photos, check for
  // new photos): its answer is the new truth, and lists that depend on the
  // story's content reload.
  function adoptServerStory(updated) {
    setDraft(updated);
    setDirty(false);
    baseRef.current = updated.updatedAt;
    savedRevRef.current = revRef.current;
    setStructureKey((k) => k + 1);
    onSaved?.(updated);
  }

  // --- Changes made elsewhere (another tab, the phone) ------------------------
  // Every 10 s while the tab is visible, and when it comes back into view,
  // the story's version is compared with ours. If it moved and this editor has
  // nothing unsaved, the new state is loaded quietly; with unsaved edits the
  // normal save path reports the conflict (409) instead.
  async function checkForOutsideChanges() {
    const clean = () =>
      mountedRef.current && !inflightRef.current && !previewRef.current && !conflictRef.current && revRef.current === savedRevRef.current;
    if (!clean()) return;
    try {
      const { updatedAt } = await fetchStoryUpdated(draftRef.current.id);
      if (updatedAt === baseRef.current || !clean()) return;
      const fresh = await fetchStory(draftRef.current.id);
      // Re-checked after the waiting: our own save may have caused the change, or typing started.
      if (fresh.updatedAt === baseRef.current || !clean()) return;
      adoptServerStory(fresh);
      showToast(t("changedElsewhere"), { tone: "ok" });
    } catch {
      /* offline or story gone: nothing to do, the next save tells */
    }
  }
  const outsideRef = useRef(checkForOutsideChanges);
  useEffect(() => {
    outsideRef.current = checkForOutsideChanges;
  });
  useEffect(() => {
    const tick = () => document.visibilityState === "visible" && outsideRef.current();
    const timer = setInterval(tick, 10_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);

  // --- Versions: look at an earlier state, then apply it as a new version ------
  async function openVersions() {
    setShowVersions(true);
    setVersions(null);
    setVersionsError(null);
    try {
      if (!(await flushSave())) throw new Error(t("saveBeforeFailed"));
      setVersions((await fetchStoryVersions(draftRef.current.id)).versions);
    } catch (e) {
      setVersionsError(e.message);
    }
  }

  async function lookAtVersion(v) {
    try {
      const { story: old } = await fetchStoryVersion(draftRef.current.id, v.id);
      setDraft(old);
      setPreviewVersion({ id: v.id, createdAt: v.createdAt });
      setShowVersions(false);
    } catch (e) {
      setVersionsError(e.message);
    }
  }

  async function applyVersion() {
    await saveOnce(false, { restoredFrom: previewVersion.id });
  }

  async function discardVersion() {
    try {
      adoptServerStory(await fetchStory(draftRef.current.id));
      setPreviewVersion(null);
    } catch (e) {
      setAiError(e.message);
    }
  }

  // Another tab saved first: take its version (this tab's edits are dropped) ...
  function takeTheirVersion() {
    const theirs = conflict;
    setConflict(null);
    setSaveError(null);
    adoptServerStory(theirs);
  }

  // ... or keep this tab's and overwrite it.
  async function keepMyVersion() {
    setConflict(null);
    conflictRef.current = null;
    await saveOnce(true);
  }

  function updateStop(stopId, patch) {
    markDirty((d) => ({
      ...d,
      stops: d.stops.map((s) => (s.id === stopId ? { ...s, ...patch } : s)),
    }));
  }

  function updatePhoto(stopId, photoId, patch) {
    markDirty((d) => ({
      ...d,
      stops: d.stops.map((s) =>
        s.id !== stopId
          ? s
          : { ...s, photos: s.photos.map((p) => (p.id === photoId ? { ...p, ...patch } : p)) }
      ),
    }));
  }


  function reorderPhotos(stopId, oldIndex, newIndex) {
    markDirty((d) => ({
      ...d,
      stops: d.stops.map((s) => {
        if (s.id !== stopId) return s;
        const included = s.photos.filter((p) => p.included);
        const excluded = s.photos.filter((p) => !p.included);
        const reordered = [...included];
        const [moved] = reordered.splice(oldIndex, 1);
        reordered.splice(newIndex, 0, moved);
        // Excluded photos don't have a visible order (they're a checkbox
        // list), so just keep them after the ones that matter.
        return { ...s, photos: [...reordered, ...excluded] };
      }),
    }));
  }

  // The rare fix this exists for: a photo's EXIF timestamp is off, so
  // automatic clustering put it in the wrong stop entirely - dragging it
  // into the right one is the whole fix, no manual timestamp editing needed
  // anywhere.
  function movePhoto(photoId, fromStopId, toStopId, newIndex) {
    markDirty((d) => {
      const fromIdx = d.stops.findIndex((s) => s.id === fromStopId);
      const toIdx = d.stops.findIndex((s) => s.id === toStopId);
      if (fromIdx === -1 || toIdx === -1) return d;
      const fromStop = d.stops[fromIdx];
      const photo = fromStop.photos.find((p) => p.id === photoId);
      if (!photo) return d;

      const stops = [...d.stops];
      stops[fromIdx] = { ...fromStop, photos: fromStop.photos.filter((p) => p.id !== photoId) };

      const toStop = d.stops[toIdx];
      const toIncluded = toStop.photos.filter((p) => p.included);
      const toExcluded = toStop.photos.filter((p) => !p.included);
      toIncluded.splice(newIndex, 0, { ...photo, included: true, featured: false });
      stops[toIdx] = { ...toStop, photos: [...toIncluded, ...toExcluded] };

      return { ...d, stops };
    });
  }

  // Photos ticked for a joint move (ids, across all sections).
  const photoLink = usePhotoprismLink();
  const [selection, setSelection] = useState(() => new Set());
  const selectPhotos = useCallback((ids, on) => {
    setSelection((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);
  // Only photos that are still in the book count (they may have been removed).
  const liveSelection = new Set(draft.stops.flatMap((s) => s.photos.filter((p) => p.included && selection.has(p.id)).map((p) => p.id)));
  function moveSelection(toStopId, where) {
    markDirty((d) => moveSelectedPhotos(d, liveSelection, toStopId, where));
    setSelection(new Set());
  }

  function reorderStops(oldIndex, newIndex) {
    markDirty((d) => {
      const stops = [...d.stops];
      const [moved] = stops.splice(oldIndex, 1);
      stops.splice(newIndex, 0, moved);
      return { ...d, stops };
    });
  }

  // Sortable manages the stop <section> elements as plain DOM children (not
  // through React state during a drag), so it has to be re-created whenever
  // the number of stops changes - otherwise it keeps dragging stale nodes
  // after a section is added/removed/split.
  useEffect(() => {
    if (!stopsListRef.current) return;
    const sortable = Sortable.create(stopsListRef.current, {
      animation: 150,
      handle: ".stop-drag-handle",
      forceFallback: true,
      onEnd: (evt) => {
        if (evt.oldIndex !== evt.newIndex) {
          reorderStops(evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => sortable.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.stops.length]);

  // A blank stop the user inserts by hand, for a moment the automatic
  // time/distance clustering didn't split out on its own - a rest stop,
  // a detour, a chapter break with no photos at all. Inherits the
  // neighboring stop's dates/location as a reasonable default rather than
  // leaving them blank; the user can rename/rewrite everything anyway, and
  // an empty stop with nothing added to it is hidden from the final page.
  function addSection(afterStopId) {
    markDirty((d) => {
      const idx = d.stops.findIndex((s) => s.id === afterStopId);
      const neighbor = d.stops[idx];
      const newStop = {
        id: uid(),
        heading: t("newSectionHeading"),
        narrative: "",
        pullQuote: "",
        research: "",
        startedAt: neighbor?.endedAt ?? neighbor?.startedAt ?? null,
        endedAt: neighbor?.endedAt ?? null,
        lat: neighbor?.lat ?? null,
        lng: neighbor?.lng ?? null,
        placeLabel: null,
        photos: [],
        embeds: [],
        infoCards: [],
        subheadings: [],
        suggestedPlaces: [],
      };
      const stops = [...d.stops];
      stops.splice(idx + 1, 0, newStop);
      return { ...d, stops };
    });
  }

  // Splits a stop's included photos into two stops at the clicked photo
  // (that photo and everything after it moves to a new stop right after
  // this one). Excluded photos stay with the original stop - they aren't
  // part of the visible ordering being split, and moving them too would be
  // guessing at an order the user never actually set. Can't recompute a
  // precise date range or map position for the new stop from photo data
  // alone (per-photo timestamps/GPS aren't kept once a story exists, only
  // the stop-level ones are), so the split half just inherits the
  // original stop's - an approximation, but a harmless one the user can
  // freely edit afterward.
  function splitStopAtPhoto(stopId, photoId) {
    markDirty((d) => {
      const idx = d.stops.findIndex((s) => s.id === stopId);
      const stop = d.stops[idx];
      const included = stop.photos.filter((p) => p.included);
      const excluded = stop.photos.filter((p) => !p.included);
      const splitAt = included.findIndex((p) => p.id === photoId);
      if (splitAt <= 0) return d;

      const keepIncluded = included.slice(0, splitAt);
      const movedIncluded = included.slice(splitAt);
      const newStop = {
        id: uid(),
        heading: `${stop.heading} (2)`,
        narrative: "",
        pullQuote: "",
        research: "",
        startedAt: stop.startedAt,
        endedAt: stop.endedAt,
        lat: stop.lat,
        lng: stop.lng,
        placeLabel: stop.placeLabel,
        photos: movedIncluded,
        embeds: [],
        infoCards: [],
        subheadings: [],
        suggestedPlaces: [],
      };
      const stops = [...d.stops];
      stops[idx] = { ...stop, photos: [...keepIncluded, ...excluded] };
      stops.splice(idx + 1, 0, newStop);
      return { ...d, stops };
    });
  }

  function requestRemoveSection(stopId) {
    setPendingRemoveStopId(stopId);
  }

  function confirmRemoveSection() {
    const stopId = pendingRemoveStopId;
    markDirty((d) => ({ ...d, stops: d.stops.filter((s) => s.id !== stopId) }));
    setPendingRemoveStopId(null);
  }

  // Stable identity so the preview's message listener isn't re-bound on
  // every render; `updateStop` only touches state setters.

  const handleBookOverride = useCallback((stopId, layoutId) => {
    updateStop(stopId, { bookLayoutOverride: layoutId || null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBookSpreadCounts = useCallback((stopId, counts) => {
    logClient("pacing", draft.id, { stop: String(stopId).slice(0, 8), counts });
    updateStop(stopId, { bookSpreadCounts: counts });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remove / re-add a text part of the printed book (from the preview).
  const handleBookToggle = useCallback(({ target, stopId, cardIndex, hidden, count, field }) => {
    logClient("preview-toggle", draft.id, { target, stop: stopId ? String(stopId).slice(0, 8) : undefined, count });
    if (target === "intro") markDirty((d) => ({ ...d, bookHideIntro: hidden }));
    else if (target === "outro") markDirty((d) => ({ ...d, bookHideOutro: hidden }));
    else if (target === "chapter") updateStop(stopId, { bookHideText: hidden });
    else if (target === "start-right") updateStop(stopId, { bookStartRight: hidden });
    else if (target === "chapter-tall") updateStop(stopId, { bookChapterStyle: hidden ? "tall" : null });
    else if (target === "stop-hidden") updateStop(stopId, { bookHidden: !!hidden });
    else if (target === "chapter-count") updateStop(stopId, { bookChapterCount: count });
    else if (target === "start-count") updateStop(stopId, field === "left" ? { bookStartLeftCount: count } : { bookStartRightCount: count });
    else if (target === "card-count")
      markDirty((d) => ({
        ...d,
        stops: d.stops.map((s) =>
          s.id !== stopId
            ? s
            : { ...s, infoCards: (s.infoCards || []).map((c, i) => (i === cardIndex ? { ...c, bookHostCount: count } : c)) }
        ),
      }));
    else if (target === "info")
      markDirty((d) => ({
        ...d,
        stops: d.stops.map((s) =>
          s.id !== stopId
            ? s
            : { ...s, infoCards: (s.infoCards || []).map((c, i) => (i === cardIndex ? { ...c, bookHidden: hidden } : c)) }
        ),
      }));
    // A button of a newer preview than this editor knows (the page is older
    // than the server): say so instead of doing nothing.
    else showToast(t("previewOutdated"), { tone: "bad" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-runs the search that created this story and merges in anything new
  // (see storyUpdate.js) - writes straight to the database, so the editor
  // saves its own edits first (the fresh story replaces `draft`).
  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    setAiError(null);
    try {
      if (!(await flushSave())) throw new Error(t("saveBeforeFailed"));
      const { summary, story: updated } = await checkStoryUpdates(draft.id);
      adoptServerStory(updated);
      showToast(
        summary.newPhotoCount === 0
          ? t("noNewPhotosFound")
          : t("newPhotosFound", summary.newPhotoCount, summary.newStopCount),
        { tone: "ok" }
      );
    } catch (e) {
      setAiError(e.message);
    } finally {
      setCheckingUpdates(false);
    }
  }

  // A section was just added straight to the database (see
  // ThemeSectionPanel.jsx) - swap it into the editor the same way
  // handleCheckUpdates does with its own freshly reconciled story.
  function handleThemeSectionAdded({ summary, story: updated }) {
    adoptServerStory(updated);
    showToast(t("newPhotosFound", summary.newPhotoCount, summary.newStopCount), { tone: "ok" });
  }

  // A section's filter was edited, or photos were put into a section by hand:
  // the server already wrote it, so swap its answer into the editor.
  function handleFilterApplied({ summary, story: updated }) {
    adoptServerStory(updated);
    setEditingTheme(null);
    showToast(t("editFilterDone", summary.added, summary.removed), { tone: "ok" });
  }

  function handlePhotosAdded({ added, story: updated }) {
    adoptServerStory(updated);
    showToast(t("unassignedAdded", added), { tone: "ok" });
  }

  // Only sections made from a date range or a search have a filter to edit.
  function themeOfStop(stop) {
    const theme = stop.themeId && (draft.sourceConfig?.themes || []).find((th) => th.id === stop.themeId);
    return theme && ["trip", "query"].includes(theme.type) ? theme : null;
  }

  async function handleDraftCaption(stopId, photoId) {
    setBusy(photoId);
    setAiError(null);
    try {
      const { caption } = await draftCaption(draft.id, stopId, photoId);
      updatePhoto(stopId, photoId, { caption });
    } catch (e) {
      setAiError(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function handleResearch(stopId) {
    setBusy(stopId);
    setAiError(null);
    try {
      const { research } = await researchPlace(draft.id, stopId);
      updateStop(stopId, { research });
    } catch (e) {
      setAiError(e.message);
    } finally {
      setBusy(null);
    }
  }

  // AI assistant settings. A provider picker appears only when the server has
  // keys for more than one; the model list is the chosen provider's, and a
  // stored model of another provider counts as the same level there.
  const aiProviders = aiTextModels.providers || [];
  const aiProvider = aiProviders.find((p) => p.id === draft.aiProvider) || aiProviders.find((p) => p.id === aiTextModels.defaultProvider) || aiProviders[0];
  const tierOf = (id) => aiProviders.flatMap((p) => p.models).find((m) => m.id === id)?.tier;
  const aiModel = draft.aiTextModel ? aiProvider?.models.find((m) => m.tier === tierOf(draft.aiTextModel)) : null;
  const aiDefaultModel = aiProvider?.models.find((m) => m.tier === aiTextModels.defaultTier);
  function switchAiProvider(d, providerId) {
    const next = aiProviders.find((p) => p.id === providerId);
    const tier = tierOf(d.aiTextModel);
    return { ...d, aiProvider: providerId, aiTextModel: tier ? next?.models.find((m) => m.tier === tier)?.id ?? null : d.aiTextModel };
  }

  return (
    <div className={`story-editor ${showPdfPreview ? "with-pdf-preview" : ""}`}>
      {showPdfPreview && (
        <PdfLivePreview
          draft={draft}
          onChange={(patch) => markDirty((d) => ({ ...d, ...patch }))}
          onBookOverride={handleBookOverride}
          onBookSpreadCounts={handleBookSpreadCounts}
          onBookToggle={handleBookToggle}
          onClose={() => setShowPdfPreview(false)}
          focus={focusPhoto}
          onFocusPhoto={handleFocusPhoto}
        />
      )}
      <div className="editor-toolbar">
        <div className="toolbar-actions">
          <button
            className={`toolbar-btn ${showPdfPreview ? "active" : ""}`}
            onClick={() => setShowPdfPreview((v) => !v)}
            title={t("previewPdfLayout")}
          >
            <span aria-hidden="true">🔍</span>
            <span className="toolbar-btn-label">{t("previewPdfLayout")}</span>
          </button>
          <button className="toolbar-btn versions-btn" onClick={openVersions} disabled={!!previewVersion} title={t("versionsTitle")}>
            <span aria-hidden="true">🕘</span>
            <span className="toolbar-btn-label">{t("versionsBtn")}</span>
          </button>
          <button className="save-btn" onClick={() => flushSave()} disabled={saving || !dirty || !!conflict || !!previewVersion}>
            {saving ? t("saving") : saveError ? t("saveRetry") : previewVersion ? t("versionNotApplied") : dirty ? t("saveChanges") : t("saved")}
          </button>
        </div>
      </div>

      {saveError && <p className="error">{t("saveFailed", saveError)}</p>}
      {conflict && (
        <div className="error save-conflict" role="alert">
          <p>{t("saveConflict")}</p>
          <button type="button" className="ai-btn" onClick={takeTheirVersion}>{t("saveConflictReload")}</button>{" "}
          <button type="button" className="ai-btn" onClick={keepMyVersion}>{t("saveConflictKeep")}</button>
        </div>
      )}
      {previewVersion && (
        <div className="version-banner" role="status">
          <p>{t("versionBanner", new Date(previewVersion.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }))}</p>
          <button type="button" className="save-btn" onClick={applyVersion} disabled={saving}>{t("versionApply")}</button>{" "}
          <button type="button" className="link-btn" onClick={discardVersion}>{t("versionDiscard")}</button>
        </div>
      )}
      {aiError && <p className="error">{aiError}</p>}

      <div className="story-title-row">
        <input
          className="story-title-input"
          value={draft.title}
          onChange={(e) => markDirty((d) => ({ ...d, title: e.target.value }))}
        />
        <button type="button" className="settings-btn" onClick={() => setShowSettings(true)}>
          <span aria-hidden="true">⚙</span> {t("storySettings")}
        </button>
      </div>

      <textarea
        className="story-intro"
        placeholder={t("introPlaceholder")}
        value={draft.intro}
        onChange={(e) => markDirty((d) => ({ ...d, intro: e.target.value }))}
      />
      <div className="tools-row">
        <GhostwriterPanel
          variant="compact"
          onTurn={(history) => tripInterviewTurn(draft.id, "intro", draft.intro, history)}
          onDraft={(history) => tripInterviewDraft(draft.id, "intro", draft.intro, history)}
          onUseDraft={(result) => markDirty((d) => ({ ...d, intro: result.text }))}
          renderDraft={(result) => <p>{result.text}</p>}
        />

        <NotesImportPanel
          storyId={draft.id}
          stops={draft.stops}
          onApplySuggestion={(stopId, patch) => updateStop(stopId, patch)}
        />
        {draft.stops.length > 0 && (
          <span className="tools-row-end">
            <button className="link-btn" onClick={() => setAllStopsCollapsed(false)}>
              {t("expandAll")}
            </button>
            <button className="link-btn" onClick={() => setAllStopsCollapsed(true)}>
              {t("collapseAll")}
            </button>
          </span>
        )}
      </div>

      {isThemePlan && draft.sourceConfig && (
        <details
          className={`add-section-card ${draft.stops.length === 0 ? "is-empty" : ""}`}
          open={addSectionOpen}
          onToggle={(e) => setAddSectionOpen(e.currentTarget.open)}
        >
          <summary>
            {draft.stops.length === 0 ? (
              <>
                <span className="add-section-title">{t("emptyBookTitle")}</span>
                <span className="add-section-sub">{t("emptyBookHint")}</span>
              </>
            ) : (
              <span className="add-section-title">+ {t("addSectionLabel")}</span>
            )}
          </summary>
          <ThemeSectionPanel
            storyId={draft.id}
            scope={
              draft.sourceType === "album_plan"
                ? { albumUid: draft.sourceConfig.albumUid }
                : { from: draft.sourceConfig.from, to: draft.sourceConfig.to }
            }
            existingThemeIds={new Set((draft.sourceConfig.themes || []).map((th) => th.id))}
            disabled={!!conflict || !!previewVersion}
            beforeWrite={flushSave}
            onAdded={handleThemeSectionAdded}
          />
        </details>
      )}

      {draft.sourceType && draft.stops.length > 0 && (
        <UnassignedPhotos
          storyId={draft.id}
          stops={draft.stops}
          disabled={!!conflict || !!previewVersion}
          beforeWrite={flushSave}
          refreshKey={structureKey}
          onAdded={handlePhotosAdded}
        />
      )}

      <SectionFilterEdit
        open={editingTheme != null}
        onClose={() => setEditingTheme(null)}
        storyId={draft.id}
        theme={editingTheme}
        beforeWrite={flushSave}
        onApplied={handleFilterApplied}
      />

      {/* One bar for the whole list, sticky below the toolbar: always in view while photos are selected. */}
      {liveSelection.size > 0 && (
        <PhotoSelectionBar count={liveSelection.size} stops={draft.stops} onMove={moveSelection} onClear={() => setSelection(new Set())} />
      )}

      <div className="stops-list" ref={stopsListRef}>
      {draft.stops.map((stop, i) => {
        const isCollapsed = collapsedStops.has(stop.id);
        const includedPhotos = stop.photos.filter((p) => p.included);
        const summaryThumb = includedPhotos.find((p) => p.thumbUrl) || stop.photos.find((p) => p.thumbUrl);

        return (
          <section key={stop.id} className={`stop-editor ${isCollapsed ? "collapsed" : ""}${stop.bookHidden ? " hidden-in-book" : ""}`}>
            <div className="stop-summary-row">
              {draft.stops.length > 1 && (
                <span className="stop-drag-handle" title={t("dragHandleTitle")} aria-hidden="true">
                  &#10021;
                </span>
              )}
              <button
                type="button"
                className="stop-collapse-toggle"
                onClick={() => toggleStopCollapsed(stop.id)}
                aria-expanded={!isCollapsed}
                title={isCollapsed ? t("expandStop") : t("collapseStop")}
              >
                <span className="stop-marker">{i + 1}</span>
                <span className={`stop-chevron ${isCollapsed ? "" : "open"}`}>▾</span>
              </button>

              {isCollapsed ? (
                <>
                  <button type="button" className="stop-summary-info" onClick={() => toggleStopCollapsed(stop.id)}>
                    {summaryThumb?.thumbUrl && (
                      <img className="stop-summary-thumb" src={summaryThumb.thumbUrl} alt="" />
                    )}
                    <span className="stop-summary-heading">{stop.heading}</span>
                    <span className="stop-dates">{formatRange(stop.startedAt, stop.endedAt, locale)}</span>
                    <span className="stop-summary-meta">{t("photosCount", includedPhotos.length)}</span>
                  </button>
                  {draft.stops.length > 1 && (
                    <button
                      type="button"
                      className="stop-remove-btn"
                      title={t("removeSection")}
                      aria-label={t("removeSection")}
                      onClick={() => requestRemoveSection(stop.id)}
                    >
                      🗑
                    </button>
                  )}
                </>
              ) : (
                <div className="stop-editor-header">
                  <input
                    className="stop-heading-input"
                    value={stop.heading}
                    onChange={(e) => updateStop(stop.id, { heading: e.target.value })}
                  />
                  <span className="stop-dates">{formatRange(stop.startedAt, stop.endedAt, locale)}</span>
                  {themeOfStop(stop) && (
                    <button
                      type="button"
                      className="link-btn small stop-filter-btn"
                      onClick={() => setEditingTheme(themeOfStop(stop))}
                      disabled={!!conflict || !!previewVersion}
                      title={t("editFilterTitle")}
                    >
                      ⚙ {t("editFilterBtn")}
                    </button>
                  )}
                  {draft.stops.length > 1 && (
                    <button
                      type="button"
                      className="link-btn danger small"
                      onClick={() => requestRemoveSection(stop.id)}
                    >
                      {t("removeSection")}
                    </button>
                  )}
                </div>
              )}
              {stop.bookHidden && <span className="stop-hidden-badge">{t("sectionHiddenBadge")}</span>}
              <button
                type="button"
                className={`stop-remove-btn stop-hide-btn${stop.bookHidden ? " on" : ""}`}
                title={stop.bookHidden ? t("showSection") : t("hideSection")}
                aria-label={stop.bookHidden ? t("showSection") : t("hideSection")}
                aria-pressed={!!stop.bookHidden}
                onClick={() => updateStop(stop.id, { bookHidden: !stop.bookHidden })}
              >
                {stop.bookHidden ? "🙈" : "👁"}
              </button>
            </div>

            {!isCollapsed && (
              <>
                <div className="stop-section">
                  <span className="section-label">{t("narrativeLabel")}</span>
                  <textarea
                    className="stop-narrative"
                    placeholder={t("narrativePlaceholder")}
                    value={stop.narrative}
                    onChange={(e) => updateStop(stop.id, { narrative: e.target.value })}
                  />

                  <input
                    className="stop-pull-quote-input"
                    placeholder={t("pullQuotePlaceholder")}
                    value={stop.pullQuote || ""}
                    onChange={(e) => updateStop(stop.id, { pullQuote: e.target.value })}
                  />

                  <Fold
                    title={t("foldOpener")}
                    count={(stop.bookChapterStyle ? 1 : 0) + (stop.bookStartRight ? 1 : 0) + (stop.bookHideText ? 1 : 0) + (stop.bookChapterBackdropHash ? 1 : 0)}
                  >
                  <div className="opener-options">
                    <span className="control-label">{t("openerLayout")}</span>
                    <SegmentedControl
                      ariaLabel={t("openerLayout")}
                      value={stop.bookChapterStyle === "tall" ? "tall" : "standard"}
                      onChange={(v) => updateStop(stop.id, { bookChapterStyle: v === "tall" ? "tall" : null })}
                      options={[
                        { value: "standard", label: t("openerStandard") },
                        { value: "tall", label: t("openerTall"), title: t("openerTallHint") },
                      ]}
                    />
                    {stop.id !== draft.stops[0]?.id && (
                      <Toggle
                        checked={!!stop.bookStartRight}
                        onChange={(v) => updateStop(stop.id, { bookStartRight: v })}
                        label={t("openerStartRight")}
                        hint={t("openerStartRightHint")}
                      />
                    )}
                    <Toggle
                      checked={!stop.bookHideText}
                      onChange={(v) => updateStop(stop.id, { bookHideText: !v })}
                      label={t("openerShowText")}
                      hint={t("openerShowTextHint")}
                    />
                  </div>
                  <button
                    type="button"
                    className={`hero-picker-toggle ${backdropPickerFor === stop.id ? "open" : ""}`}
                    onClick={() => setBackdropPickerFor(backdropPickerFor === stop.id ? null : stop.id)}
                  >
                    {stop.bookChapterBackdropHash ? (
                      <img
                        className="hero-picker-toggle-thumb"
                        src={stop.photos.find((p) => p.hash === stop.bookChapterBackdropHash)?.thumbUrl}
                        alt=""
                      />
                    ) : (
                      <span className="hero-picker-toggle-placeholder" aria-hidden="true">🖼</span>
                    )}
                    <span>{stop.bookChapterBackdropHash ? t("changeChapterBackdrop") : t("chapterBackdropAuto")}</span>
                  </button>

                  {backdropPickerFor === stop.id && (
                    <div className="hero-picker">
                      <div className="hero-picker-grid">
                        {stop.bookChapterBackdropHash && (
                          <button
                            className="hero-picker-thumb clear"
                            title={t("chapterBackdropAuto")}
                            onClick={() => updateStop(stop.id, { bookChapterBackdropHash: null })}
                          >
                            ✕
                          </button>
                        )}
                        {stop.photos
                          .filter((p) => p.included && p.thumbUrl)
                          .map((p) => (
                            <button
                              key={p.id}
                              className={`hero-picker-thumb ${stop.bookChapterBackdropHash === p.hash ? "selected" : ""}`}
                              onClick={() => {
                                updateStop(stop.id, { bookChapterBackdropHash: p.hash });
                                setBackdropPickerFor(null);
                              }}
                            >
                              <img src={p.thumbUrl} alt="" />
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                  </Fold>
                </div>

                <div className="stop-section stop-enrich">
                  <span className="section-label">{t("enrichLabel")}</span>

                  <Fold title={t("foldInterview")}>
                  <GhostwriterPanel
                    onTurn={(history) => interviewTurn(draft.id, stop.id, history)}
                    onDraft={(history) => draftFromInterview(draft.id, stop.id, history)}
                    onUseDraft={(result) =>
                      updateStop(stop.id, {
                        narrative: result.narrative,
                        ...(result.pullQuote ? { pullQuote: result.pullQuote } : {}),
                      })
                    }
                    renderDraft={(result) => (
                      <>
                        <p>{result.narrative}</p>
                        {result.pullQuote && (
                          <p className="interview-draft-quote">{t("pullQuoteLabel", result.pullQuote)}</p>
                        )}
                      </>
                    )}
                  />
                  </Fold>

                  <Fold title={t("foldResearch")} count={stop.research ? 1 : 0}>
                  <div className="stop-research">
                    <button
                      className="ai-btn"
                      onClick={() => handleResearch(stop.id)}
                      disabled={busy === stop.id}
                    >
                      {busy === stop.id ? t("researching") : t("researchThisPlace")}
                    </button>
                    {stop.research && (
                      <textarea
                        className="stop-research-text"
                        value={stop.research}
                        onChange={(e) => updateStop(stop.id, { research: e.target.value })}
                      />
                    )}
                  </div>
                  </Fold>

                  <Fold title={t("subheadingsLabel")} count={(stop.subheadings || []).length}>
                    <Subheadings
                      subheadings={stop.subheadings || []}
                      onChange={(subheadings) => updateStop(stop.id, { subheadings })}
                    />
                  </Fold>

                  <Fold title={t("foldInfoCards")} count={(stop.infoCards || []).length}>
                    <InfoCards
                      storyId={draft.id}
                      stopId={stop.id}
                      suggestedPlaces={stop.suggestedPlaces || []}
                      infoCards={stop.infoCards || []}
                      onChange={(infoCards) => updateStop(stop.id, { infoCards })}
                    />
                  </Fold>

                  <Fold title={t("foldRoutes")} count={(stop.embeds || []).length}>
                    <RouteEmbeds
                      embeds={stop.embeds || []}
                      onChange={(embeds) => updateStop(stop.id, { embeds })}
                    />
                  </Fold>
                </div>

                <div className="stop-section">
                  <span className="section-label">{t("photosLabel")}</span>
                  <div className="photo-count-row">
                    <p className="photo-count-hint">
                      {t("photoCountHint", includedPhotos.length, stop.photos.length)}
                    </p>
                    {includedPhotos.length > 0 && (
                      <button
                        type="button"
                        className="link-btn select-all-btn"
                        onClick={() => selectPhotos(includedPhotos.map((p) => p.id), !includedPhotos.every((p) => liveSelection.has(p.id)))}
                      >
                        {includedPhotos.every((p) => liveSelection.has(p.id)) ? t("selectionNoneInSection") : t("selectionAllInSection")}
                      </button>
                    )}
                  </div>


                  <IncludedPhotoGrid
                    stopId={stop.id}
                    photos={includedPhotos}
                    onReorder={reorderPhotos}
                    onMove={movePhoto}
                    selected={liveSelection}
                    onSelect={selectPhotos}
                    photoLink={photoLink}
                    onUpdatePhoto={updatePhoto}
                    onToggleFeatured={toggleFeatured}
                    onPhotoClick={(photoId) => {
                      setShowPdfPreview(true);
                      setFocusPhoto({ photoId, n: Date.now() });
                    }}
                    onDraftCaption={handleDraftCaption}
                    onSplitHere={(photoId) => splitStopAtPhoto(stop.id, photoId)}
                    busy={busy}
                    allPhotos={stop.photos}
                    markers={[
                      ...(stop.subheadings || []).map((h) => ({
                        type: "sub",
                        id: h.id,
                        icon: h.style === "tile" ? "▦" : h.style === "rect" ? "▭" : "—",
                        label: h.title,
                        afterPhotoId: h.afterPhotoId,
                        fraction: h.photoPosition,
                      })),
                      ...(stop.infoCards || []).map((c) => ({
                        type: "info",
                        id: c.id,
                        icon: "🗂",
                        label: c.placeName,
                        afterPhotoId: c.afterPhotoId,
                        fraction:
                          typeof c.photoPosition === "number"
                            ? c.photoPosition
                            : c.placement === "end"
                              ? 1
                              : c.placement === "middle"
                                ? 0.5
                                : 0,
                      })),
                    ]}
                    onMoveMarker={(type, id, afterPhotoId) =>
                      type === "sub"
                        ? updateStop(stop.id, { subheadings: (stop.subheadings || []).map((h) => (h.id === id ? { ...h, afterPhotoId } : h)) })
                        : updateStop(stop.id, { infoCards: (stop.infoCards || []).map((c) => (c.id === id ? { ...c, afterPhotoId } : c)) })
                    }
                  />

                  {stop.photos.some((p) => !p.included) && (
                    <details className="more-photos">
                      <summary>
                        {t("morePhotosSummary", stop.photos.filter((p) => !p.included).length)}
                      </summary>
                      <div className="thumb-grid">
                        {stop.photos
                          .filter((p) => !p.included)
                          .map((photo) => (
                            <label className="thumb-toggle" key={photo.id}>
                              <input
                                type="checkbox"
                                checked={photo.included}
                                onChange={(e) =>
                                  updatePhoto(stop.id, photo.id, { included: e.target.checked })
                                }
                              />
                              {photo.thumbUrl && <img src={photo.thumbUrl} alt="" />}
                              {photoLink(photo) && (
                                <a
                                  className="thumb-open"
                                  href={photoLink(photo)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={t("openInPhotoprism")}
                                  aria-label={t("openInPhotoprism")}
                                >
                                  ↗
                                </a>
                              )}
                            </label>
                          ))}
                      </div>
                    </details>
                  )}
                </div>

                <button type="button" className="link-btn add-section-btn" onClick={() => addSection(stop.id)}>
                  {t("addSectionAfter")}
                </button>
              </>
            )}
          </section>
        );
      })}
      </div>

      <textarea
        className="story-outro"
        placeholder={t("outroPlaceholder")}
        value={draft.outro}
        onChange={(e) => markDirty((d) => ({ ...d, outro: e.target.value }))}
      />
      <GhostwriterPanel
        variant="compact"
        onTurn={(history) => tripInterviewTurn(draft.id, "outro", draft.outro, history)}
        onDraft={(history) => tripInterviewDraft(draft.id, "outro", draft.outro, history)}
        onUseDraft={(result) => markDirty((d) => ({ ...d, outro: result.text }))}
        renderDraft={(result) => <p>{result.text}</p>}
      />

      <Modal
        open={pendingRemoveStopId != null}
        onClose={() => setPendingRemoveStopId(null)}
        title={t("removeSection")}
        footer={
          <>
            <button type="button" className="link-btn" onClick={() => setPendingRemoveStopId(null)}>
              {t("cancel")}
            </button>
            <button type="button" className="ui-danger-btn" onClick={confirmRemoveSection}>
              {t("removeSection")}
            </button>
          </>
        }
      >
        <p>{t("removeSectionConfirm")}</p>
      </Modal>

      <Modal
        open={showVersions}
        onClose={() => setShowVersions(false)}
        title={t("versionsTitle")}
        footer={
          <button type="button" className="link-btn" onClick={() => setShowVersions(false)}>
            {t("done")}
          </button>
        }
      >
        <p className="route-embed-hint">{t("versionsHint")}</p>
        {versionsError && <p className="error">{versionsError}</p>}
        {!versions && !versionsError && <p className="route-embed-hint">{t("versionsLoading")}</p>}
        {versions && versions.length === 0 && <p className="route-embed-hint">{t("versionsEmpty")}</p>}
        {versions && (
          <ul className="version-list">
            {versions.map((v) => (
              <li key={v.id} className="version-item">
                <div>
                  <strong>{new Date(v.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</strong>
                  <span className="version-meta">
                    {t(`versionReason_${v.reason}`) || v.reason} · {t("versionCounts", v.stops, v.photos)}
                  </span>
                  {v.title && <span className="version-meta">{v.title}</span>}
                </div>
                <button type="button" className="ai-btn" onClick={() => lookAtVersion(v)}>{t("versionView")}</button>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <Modal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        title={t("storySettings")}
        footer={
          <button type="button" className="save-btn" onClick={() => setShowSettings(false)}>
            {t("done")}
          </button>
        }
      >
        <Fold title={t("settingsGroupGeneral")} openByDefault>
        {draft.sourceType && (
          <div className="settings-section">
            <span className="control-label">{t("checkUpdatesLabel")}</span>
            <p className="route-embed-hint">{t("checkUpdatesHint")}</p>
            <button
              type="button"
              className="ai-btn"
              onClick={handleCheckUpdates}
              disabled={checkingUpdates || !!conflict || !!previewVersion}
            >
              {checkingUpdates ? t("checkingUpdates") : t("checkUpdatesBtn")}
            </button>
          </div>
        )}

        <div className="settings-section">
          <span className="control-label">{t("themeLabel")}</span>
          <div className="theme-picker">
            {themes.map((theme) => (
              <button
                key={theme.id}
                className={`theme-swatch ${draft.theme === theme.id ? "active" : ""}`}
                onClick={() => markDirty((d) => ({ ...d, theme: theme.id }))}
              >
                <span className="theme-swatch-colors">
                  {theme.swatch.map((c, i) => (
                    <span key={i} style={{ background: c }} />
                  ))}
                </span>
                {THEME_LABEL_KEY[theme.id] ? t(THEME_LABEL_KEY[theme.id]) : theme.label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-section">
          <span className="control-label">{t("contentLanguageLabel")}</span>
          <SegmentedControl
            ariaLabel={t("contentLanguageLabel")}
            value={draft.contentLanguage}
            onChange={(v) => markDirty((d) => ({ ...d, contentLanguage: v }))}
            options={languages.map((l) => ({ value: l.code, label: l.label }))}
          />
        </div>
        </Fold>

        <Fold title={t("settingsGroupAi")} count={draft.aiStylePrompt ? 1 : 0}>
        <div className="settings-section">
          {aiProviders.length > 1 && (
            <div className="settings-section">
              <label className="control-label" htmlFor="ai-provider-select">
                {t("aiProviderLabel")}
              </label>
              <select
                id="ai-provider-select"
                className="settings-select"
                value={aiProvider?.id || ""}
                onChange={(e) => markDirty((d) => switchAiProvider(d, e.target.value))}
              >
                {aiProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label className="control-label" htmlFor="ai-model-select">
            {t("aiTextModelLabel")}
          </label>
          <select
            id="ai-model-select"
            className="settings-select"
            value={aiModel?.id || ""}
            onChange={(e) => markDirty((d) => ({ ...d, aiTextModel: e.target.value || null }))}
          >
            <option value="">{t("aiTextModelAuto", aiDefaultModel?.label || "")}</option>
            {(aiProvider?.models || []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          {(aiModel || aiDefaultModel) && <p className="route-embed-hint ai-model-hint">{t("aiModelHint", (aiModel || aiDefaultModel).id)}</p>}
        </div>

        <div className="settings-section">
          <label className="control-label" htmlFor="ai-style-prompt">
            {t("aiStyleLabel")}
          </label>
          <p className="route-embed-hint">{t("aiStyleHint")}</p>
          <textarea
            id="ai-style-prompt"
            className="ai-style-textarea"
            rows={8}
            value={draft.aiStylePrompt ?? aiTextModels.defaultStylePrompt ?? ""}
            onChange={(e) => markDirty((d) => ({ ...d, aiStylePrompt: e.target.value }))}
          />
          <div className="ai-style-actions">
            <span className="route-embed-hint">{draft.aiStylePrompt ? t("aiStyleCustom") : t("aiStyleDefault")}</span>
            {draft.aiStylePrompt && (
              <button
                type="button"
                className="link-btn"
                onClick={() => markDirty((d) => ({ ...d, aiStylePrompt: null }))}
              >
                {t("aiStyleReset")}
              </button>
            )}
          </div>
        </div>
        </Fold>
      </Modal>
    </div>
  );
}
