import { useEffect, useRef, useState } from "react";
import {
  fetchBookPreviewHtml,
  fetchBookProducts,
  startBookExport,
  fetchBookExport,
  exportBookPdf,
} from "./api.js";
import { useI18n } from "./i18n.jsx";
import { Toggle } from "./ui/index.js";
import CoverPicker from "./CoverPicker.jsx";
import { logClient } from "./clientLog.js";

// Side panel (full screen on a phone) previewing the printed output for the
// *current, unsaved* draft, re-rendered shortly after every edit:
//   - Photobook: the lay-flat book as it will be exported to Saal Design
//     Software (cover + spreads), with product choice, per-stop layout
//     pickers inside the preview and the .sswprm export
const VENDORS = [
  ["saal", "Saal Digital"],
  ["cewe", "CEWE"],
];

export default function PdfLivePreview({
  draft,
  onChange,
  onBookOverride,
  onBookSpreadCounts,
  onBookToggle,
  onClose,
  focus,
  onFocusPhoto,
}) {
  const { t } = useI18n();
  const [html, setHtml] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [bookProducts, setBookProducts] = useState([]);
  const [bookLayoutPacks, setBookLayoutPacks] = useState([]);
  const [bookFonts, setBookFonts] = useState({ fonts: [], ceweFonts: [], ceweFontFor: {}, defaultFonts: {} });
  const [job, setJob] = useState(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState(null);
  const iframeRef = useRef(null);
  const scrollRef = useRef(0);
  const pollRef = useRef(null);

  useEffect(() => {
    fetchBookProducts()
      .then((r) => {
        setBookProducts(r.products);
        setBookLayoutPacks(r.packs || []);
        setBookFonts({
          fonts: r.fonts || [],
          ceweFonts: r.ceweFonts || [],
          ceweFontFor: r.ceweFontFor || {},
          defaultFonts: r.defaultFonts || {},
        });
      })
      .catch(() => {});
    return () => clearTimeout(pollRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const next = await fetchBookPreviewHtml(draft.id, draft);
        if (cancelled) return;
        if (iframeRef.current?.contentWindow) scrollRef.current = iframeRef.current.contentWindow.scrollY;
        setHtml(next);
        setError(null);
      } catch (e) {
        if (!cancelled) {
          setError(e.message);
          logClient("preview-error", draft?.id, { message: String(e.message).slice(0, 200) });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft]);

  useEffect(() => {
    function onMessage(e) {
      // srcDoc frames share this page's origin; only accept our own frame.
      if (e.origin !== window.location.origin || e.source !== iframeRef.current?.contentWindow) return;
      if (e.data?.type === "book-layout-override") onBookOverride(e.data.stopId, e.data.layoutId);
      if (e.data?.type === "book-spread-counts" && Array.isArray(e.data.counts)) {
        onBookSpreadCounts(e.data.stopId, e.data.counts);
      }
      if (e.data?.type === "book-toggle" && e.data.toggle) onBookToggle(e.data.toggle);
      if (e.data?.type === "book-focus-photo" && e.data.photoId) onFocusPhoto?.(e.data.photoId);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onBookOverride, onBookSpreadCounts, onBookToggle, onFocusPhoto]);

  // Scroll the preview to the spread that shows a photo the editor clicked.
  // Kept until the preview HTML is on screen (it may still be rendering).
  const pendingFocus = useRef(null);
  function sendFocus() {
    const win = iframeRef.current?.contentWindow;
    if (!pendingFocus.current || !win || !html) return;
    win.postMessage({ type: "scroll-to-photo", photoId: pendingFocus.current }, "*");
    pendingFocus.current = null;
  }
  useEffect(() => {
    if (!focus?.photoId) return;
    pendingFocus.current = focus.photoId;
    sendFocus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  function restoreScroll() {
    iframeRef.current?.contentWindow?.scrollTo(0, scrollRef.current || 0);
    sendFocus();
  }

  async function handleExport() {
    clearTimeout(pollRef.current);
    setJob({ status: "running", stage: "planning", done: 0, total: 0 });
    try {
      const { jobId } = await startBookExport(draft.id, draft);
      const poll = async () => {
        try {
          const j = await fetchBookExport(jobId);
          setJob(j);
          if (j.status === "running") pollRef.current = setTimeout(poll, 1000);
        } catch (e) {
          setJob({ status: "error", error: e.message });
        }
      };
      void poll();
    } catch (e) {
      setJob({ status: "error", error: e.message });
    }
  }

  async function handlePdf() {
    setPdfBusy(true);
    setPdfError(null);
    try {
      const blob = await exportBookPdf(draft.id, draft);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(draft.title || "book").replace(/[^\w -]/g, "")}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setPdfError(e.message);
    } finally {
      setPdfBusy(false);
    }
  }

  const isCewe = bookProducts.find((p) => p.id === (draft.bookProduct || "saal-square-28"))?.vendor === "cewe";
  // CEWE books print with CEWE's own (macOS) fonts; a font chosen for the
  // other vendor shows - and is used - as its closest counterpart.
  const effectiveFont = (name) => {
    const list = isCewe ? bookFonts.ceweFonts : bookFonts.fonts;
    if (list.some((f) => f.name === name)) return name;
    if (isCewe) return bookFonts.ceweFontFor[name] || list[0]?.name || "";
    return Object.keys(bookFonts.ceweFontFor).find((k) => bookFonts.ceweFontFor[k] === name) || list[0]?.name || "";
  };
  const progress = job?.total ? Math.round((job.done / job.total) * 100) : 0;

  return (
    <aside className="pdf-live-preview">
      <div className="pdf-live-head">
        <span className="pdf-live-title">📖 {t("bookPreviewTab")}</span>
        {loading && <span className="pdf-live-status">{t("pdfLiveUpdating")}</span>}
        <button className="pdf-live-close" onClick={onClose} aria-label={t("close")}>
          ✕
        </button>
      </div>

      <div className="pdf-live-controls">
          <div className="pdf-live-packs">
            {bookLayoutPacks.map((p) => (
              <button
                key={p.id}
                className={`lang-picker-btn ${(draft.bookLayoutPack || "photobook") === p.id ? "active" : ""}`}
                onClick={() => onChange({ bookLayoutPack: p.id })}
              >
                {p.label}
              </button>
            ))}
          </div>
          <select
            value={draft.bookProduct || "saal-square-28"}
            onChange={(e) => onChange({ bookProduct: e.target.value })}
            aria-label={t("bookProductLabel")}
          >
            {VENDORS.map(([vendor, name]) => (
              <optgroup key={vendor} label={name}>
                {bookProducts
                  .filter((p) => p.vendor === vendor)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <Toggle
            checked={!!draft.bookKeepBursts}
            onChange={(checked) => onChange({ bookKeepBursts: checked })}
            label={t("bookKeepBursts")}
            hint={t("bookKeepBurstsHint")}
          />
          {isCewe && (
            <Toggle
              checked={!!draft.bookFirstPage}
              onChange={(checked) => onChange({ bookFirstPage: checked })}
              label={t("bookFirstPage")}
              hint={t("bookFirstPageHint")}
            />
          )}
          {isCewe && draft.bookFirstPage && (
            <select
              value={draft.bookFirstPageStyle === "tall" ? "tall" : ""}
              onChange={(e) => onChange({ bookFirstPageStyle: e.target.value })}
              aria-label={t("bookFirstPageStyle")}
              title={t("bookFirstPageStyleHint")}
            >
              <option value="">{t("bookFirstPageStyleStandard")}</option>
              <option value="tall">{t("bookFirstPageStyleTall")}</option>
            </select>
          )}
          <details className="pv-fold">
            <summary>{t("pvFontsGroup")}</summary>
            <div className="pv-fold-body">
            {[
              ["bookTitleFont", "title", t("bookTitleFontLabel")],
              ["bookBodyFont", "body", t("bookBodyFontLabel")],
            ].map(([field, role, label]) => (
              <label key={field} className="pdf-live-font">
                <span>{label}</span>
                <select
                  value={effectiveFont(draft[field] || bookFonts.defaultFonts[role] || "")}
                  onChange={(e) => onChange({ [field]: e.target.value })}
                >
                  {(isCewe ? bookFonts.ceweFonts : bookFonts.fonts).map((f) => (
                    <option key={f.name} value={f.name}>
                      {f.name}
                      {f.kind === "script" && role === "body" ? " ✍" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {[
              ["bookTitleScale", t("bookTitleSizeLabel")],
              ["bookBodyScale", t("bookBodySizeLabel")],
            ].map(([field, label]) => (
              <label key={field} className="pdf-live-font">
                <span>{label}</span>
                <select value={String(draft[field] ?? 1)} onChange={(e) => onChange({ [field]: Number(e.target.value) })}>
                  {[0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6].map((v) => (
                    <option key={v} value={String(v)}>
                      {Math.round(v * 100)} %
                    </option>
                  ))}
                </select>
              </label>
            ))}
            </div>
          </details>
          <details className="pv-fold">
            <summary>{t("coverPhotosLabel")}</summary>
            <div className="pv-fold-body">
            <CoverPicker
              stops={draft.stops}
              backdropHash={draft.bookCoverBackdropHash}
              cardHashes={draft.bookCoverCards}
              introBackdropHash={draft.introBackdropHash}
              outroBackdropHash={draft.outroBackdropHash}
              hasIntro={!!draft.intro && !draft.bookHideIntro}
              hasOutro={!!draft.outro && !draft.bookHideOutro}
              onChange={onChange}
            />
            </div>
          </details>
          <button
            className="pdf-live-export"
            onClick={handleExport}
            disabled={job?.status === "running"}
            title={t(isCewe ? "ceweExportHint" : "bookExportHint")}
          >
            {job?.status === "running" ? t("bookExporting") : `⬇ ${t(isCewe ? "ceweExport" : "bookExport")}`}
          </button>
          <button className="pdf-live-export secondary" onClick={handlePdf} disabled={pdfBusy} title={t("bookPdfHint")}>
            {pdfBusy ? t("bookPdfBusy") : `⬇ ${t("bookPdf")}`}
          </button>
          {pdfError && <p className="error">{pdfError}</p>}
        </div>
      {job && (
        <div className={`pdf-live-job ${job.status}`}>
          {job.status === "running" && (
            <>
              <div className="pdf-live-progress">
                <span style={{ width: `${progress}%` }} />
              </div>
              <span>
                {job.stage === "photos"
                  ? t("bookExportPhotos", job.done, job.total)
                  : t(isCewe ? "ceweExportLayout" : "bookExportLayout")}
              </span>
            </>
          )}
          {job.status === "done" && (
            <>
              <a className="pdf-live-download" href={`/api/book-exports/${job.id}/download`}>
                ⬇ {job.fileName} ({Math.round(job.size / 1e6)} MB)
              </a>
              <span className="pdf-live-hint">
                {t(job.fileName?.endsWith(".mcfx") ? "ceweImportHint" : "bookImportHint")}
              </span>
            </>
          )}
          {job.status === "error" && <span className="error">{job.error}</span>}
        </div>
      )}

      {error && <p className="error">{error}</p>}
      {html && (
        <iframe
          ref={iframeRef}
          className="pdf-live-frame"
          title={t("pdfLivePreview")}
          srcDoc={html}
          onLoad={restoreScroll}
        />
      )}
    </aside>
  );
}
