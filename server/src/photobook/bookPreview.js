import { existsSync } from "node:fs";
import { logPlan } from "./planLog.js";
import { CEWE_FONT_FOR } from "./spreadLayouts.js";
import { join } from "node:path";
import { DATA_DIR } from "../paths.js";
import { planBook } from "./bookPlanner.js";
import { renderSpreadSvg } from "./saalSvg.js";
import { SPREAD_LAYOUTS, layoutFamilyOf, maxPhotosPerSpread } from "./spreadLayouts.js";
import { packFamilyOf } from "./bookLayoutPacks.js";
import { getStrings } from "../i18n.js";
import { escapeHtml } from "../textUtil.js";

const KIND_LABEL = {
  intro: "Intro",
  chapter: "Chapter opener",
  info: "Info card",
  route: "Route map",
  outro: "Outro",
  blank: "Blank",
};

// Saal's own font files, when extracted with tools/extract_saal_fonts.py,
// are served from /api/saal-fonts so the preview renders with exactly the
// glyphs Saal uses; otherwise the Google Fonts version is loaded.
const SAAL_FONT_DIR = join(DATA_DIR, "saal-fonts");

// CEWE's own fonts (Casual, Function) aren't installed on viewers' devices.
// When their files are copied from the CEWE software into <data>/cewe-fonts as
// "<Name>-regular.ttf" (optionally -bold, -italic, -bolditalic), the preview
// loads them from /api/cewe-fonts. Licensed files: never part of the repo or
// the image.
const CEWE_FONT_DIR = join(DATA_DIR, "cewe-fonts");

const STYLES = [
  ["Regular", 400, "normal"],
  ["Bold", 700, "normal"],
  ["Italic", 400, "italic"],
  ["BoldItalic", 700, "italic"],
];

// [file name, weight, style] of the font files available for `f`.
function localFaces(f) {
  const cewe = f.key.startsWith("CEWE-");
  const dir = cewe ? CEWE_FONT_DIR : SAAL_FONT_DIR;
  return STYLES.map(([style, weight, fstyle]) => ({
    file: cewe ? `${f.name}-${style.toLowerCase()}.ttf` : `${f.key}-${style}.otf`,
    weight,
    fstyle,
  }))
    .filter(({ file }) => existsSync(join(dir, file)))
    .map((face) => ({ ...face, url: `/api/${cewe ? "cewe" : "saal"}-fonts/${encodeURIComponent(face.file)}` }));
}

function fontHead(fonts) {
  const used = [...new Map([fonts.title, fonts.body].map((f) => [f.key, f])).values()];
  const local = used.filter((f) => localFaces(f).some((face) => face.weight === 400 && face.fstyle === "normal"));
  const google = used.filter((f) => !local.includes(f) && f.google);
  const faces = local
    .flatMap((f) =>
      localFaces(f).map(
        ({ url, weight, fstyle }) =>
          `@font-face { font-family: 'SB-${f.key}'; src: url('${url}'); font-weight: ${weight}; font-style: ${fstyle}; font-display: block; }`
      )
    )
    .join("\n");
  return `${faces ? `<style>${faces}</style>` : ""}${
    google.length
      ? `<link href="https://fonts.googleapis.com/css2?${google.map((f) => "family=" + f.name.replaceAll(" ", "+")).join("&")}&display=block" rel="stylesheet">`
      : ""
  }`;
}

function previewRef(photo) {
  if (!photo) return null;
  return { href: photo.thumbUrl || photo.fullUrl, width: photo.width || 3, height: photo.height || 2 };
}

function inlineSvg(spread, size, key, isCover) {
  return renderSpreadSvg(spread, size, { mode: "preview", resolveImage: previewRef, key, isCover }).replace(
    /^<\?xml[^>]*>\s*<!DOCTYPE[^>]*>\s*/,
    ""
  );
}

// Live preview of the printed book for the editor's side panel: the cover
// and every spread, rendered from the same plan and SVG code as the Saal
// export. Spreads are grouped by stop with a layout picker per stop that
// posts the choice back to the editor (it edits the unsaved draft).
export function buildBookPreviewHtml(story) {
  const strings = getStrings(story.contentLanguage);
  const plan = planBook(story, { strings });
  logPlan(plan, story, "preview");
  const stopsById = new Map(story.stops.map((s) => [s.id, s]));
  // Only the templates of the story's own style are offered (Anne's are
  // never mixed with the original ones, and vice versa).
  const packFamily = packFamilyOf(plan.layoutPack);
  const layoutOptions = Object.entries(SPREAD_LAYOUTS).filter(([id]) => layoutFamilyOf(id) === packFamily);

  const groups = [];
  plan.spreads.forEach((s, i) => {
    const key = s.stopId || `_${s.kind}`;
    const last = groups.at(-1);
    if (last && last.key === key) last.items.push({ s, i });
    else groups.push({ key, items: [{ s, i }] });
  });

  // Current { count, layoutId } of every photo spread per stop, in order -
  // the -/+ buttons and the per-spread layout picker both send an edited
  // copy of this back as the stop's pacing (stories.js's
  // parseSpreadCounts/serializeSpreadCounts accept either shape, so a plain
  // count-only pin from before this shipped still round-trips unchanged).
  const entriesByStop = new Map();
  plan.spreads.forEach((s) => {
    if (s.kind !== "photos") return;
    const list = entriesByStop.get(s.stopId) || [];
    // layoutId only when *this spread's* layout was actually pinned - not
    // whatever the algorithm happened to auto-pick. Otherwise the pacing
    // +/- buttons below (which carry an entry's layoutId forward unchanged)
    // would silently turn a pure count bump into an accidental layout pin
    // too, capping every future "+" click at that one layout's own photo
    // max with no visible reason why - reproduced with "hero-page" (max 5):
    // pacing up to 5 quietly latches that layout, and pushing to 6 then
    // gets clamped straight back down to 5 in the planner.
    // Spreads nobody pinned stay null: a reset of one spread must not leave
    // the others pinned to whatever they happen to show.
    list[s.photoIndex] = s.pinned || s.layoutPinned ? { count: s.pinned ? s.cellCount ?? s.photoCount : undefined, layoutId: s.layoutPinned ? s.layoutId : null } : null;
    entriesByStop.set(s.stopId, list);
  });

  const prevPhotoSpread = new Map();
  plan.spreads.forEach((s) => {
    if (s.kind === "photos") prevPhotoSpread.set(`${s.stopId}:${s.photoIndex}`, s);
  });

  // The − / + buttons are always shown. A button that cannot be used right now
  // is disabled and says why in its tooltip: the tooltip sits on a wrapper,
  // because browsers do not show it on a disabled button itself.
  const tipped = (html, reason) => (reason ? `<span class="bp-tip" title="${escapeHtml(reason)}">${html}</span>` : html);
  // `title` is what the button does; `whyNot` (when set) disables it and explains.
  const paceBtn = (attrs, text, title, whyNot) =>
    tipped(`<button type="button" ${attrs}${whyNot ? " disabled" : ` title="${escapeHtml(title)}"`}>${text}</button>`, whyNot);

  // Spreads whose photos are not set with −/+ still show the group, disabled,
  // with the reason - so the controls look the same everywhere.
  const LOCKED_WHY = {
    chapter: "This opener shows its story text over one background photo, so there is no count to set. The \"Opener: tall photo + text\" layout has one.",
    intro: "The intro shows one background photo; change it under Cover & backgrounds.",
    outro: "The outro shows one background photo; change it under Cover & backgrounds.",
    info: "An info card page has a fixed layout; its photos cannot be counted here.",
    route: "A route map page shows the map, not a photo count.",
    blank: "A blank filler page (added to reach a page count the vendor offers) has no photos.",
    shared: "The photo counts of this shared page cannot be set here.",
  };
  const lockedControls = (s) => {
    const n = new Set(s.elements.filter((el) => el.kind === "image" && el.photo && !el.photo.__tile).map((el) => el.photo.id)).size;
    const why = LOCKED_WHY[s.kind] || "The number of photos on this page cannot be set here.";
    return `<span class="bp-pace bp-locked">${paceBtn("", "−", "", why)}<b>${n} 📷</b>${paceBtn("", "+", "", why)}</span>`;
  };

  // Photos next to a compact info card: − / + and, once set, ↺ Auto.
  const hostControls = (s) => {
    const h = s.host;
    if (!h) return lockedControls(s);
    const btn = (count, text, title, whyNot) =>
      paceBtn(`data-host="${escapeHtml(JSON.stringify({ stopId: h.stopId, cardIndex: h.cardIndex, count }))}"`, text, title, whyNot);
    return `<span class="bp-pace bp-host">
        ${btn(h.count - 1, "−", "Fewer photos next to the card", h.count <= 2 && "A card needs at least 2 photos next to it.")}
        <b>${h.count} 📷${h.pinned ? " 📌" : ""}</b>
        ${btn(h.count + 1, "+", "More photos next to the card", h.count >= h.max && `At most ${h.max} photos fit next to this card.`)}
        ${h.pinned ? btn(null, "↺ Auto", "Let the number of photos next to the card be chosen automatically again", false).replace("<button ", '<button class="bp-reset-spread" ') : ""}
      </span>`;
  };

  // A section starting on the right page: photos on the left page (the previous
  // section's last ones) and on the right page (its own first ones, only
  // without a story text). Each: - / + and, once set, ↺ Auto.
  const startControls = (s) => {
    const c = s.startCounts;
    // Page 1 with a story text: no left page, and the right page is the text.
    if (!c || (c.left == null && c.right == null)) return lockedControls(s);
    const btn = (field, count, text, title, whyNot, cls = "") =>
      paceBtn(`${cls ? `class="${cls}" ` : ""}data-start="${escapeHtml(JSON.stringify({ stopId: c.stopId, field, count }))}"`, text, title, whyNot);
    const group = (field, label, n, pinned, top) =>
      `<span class="bp-pace bp-start"><span class="bp-start-label">${label}</span>
        ${btn(field, n - 1, "−", `Fewer photos on the ${label.toLowerCase()}`, n <= 1 && `The ${label.toLowerCase()} needs at least one photo.`)}
        <b>${n} 📷${pinned ? " 📌" : ""}</b>
        ${btn(field, n + 1, "+", `More photos on the ${label.toLowerCase()}`, n >= (top ?? c.max) && `At most ${top ?? c.max} photos fit on the ${label.toLowerCase()}.`)}
        ${pinned ? btn(field, null, "↺ Auto", "Choose this number automatically again", false, "bp-reset-spread") : ""}
      </span>`;
    return (c.left != null ? group("left", "Left page", c.left, c.leftPinned, c.leftMax) : "") + (c.right != null ? group("right", "Right page", c.right, c.rightPinned, c.rightMax) : "");
  };

  // The tall-photo section opener: how many photos it shows (the tall one
  // plus the grid beside it). Once set, ↺ Auto.
  const openerControls = (s) => {
    const o = s.openerCounts;
    const btn = (count, text, title, whyNot, cls = "") =>
      paceBtn(`${cls ? `class="${cls}" ` : ""}data-opener="${escapeHtml(JSON.stringify({ stopId: o.stopId, count }))}"`, text, title, whyNot);
    return `<span class="bp-pace bp-opener">
        ${btn(o.count - 1, "−", "Fewer photos on the opener", o.count <= o.min && `The opener needs the tall photo plus at least ${o.min - 1} more.`)}
        <b>${o.count} 📷${o.pinned ? " 📌" : ""}</b>
        ${btn(o.count + 1, "+", "More photos on the opener", o.count >= o.max && `At most ${o.max} photos fit on this opener (or the section has no more photos).`)}
        ${o.pinned ? btn(null, "↺ Auto", "Let the number of photos on the opener be chosen automatically again", false, "bp-reset-spread") : ""}
      </span>`;
  };

  const pacingControls = (s) => {
    const entries = entriesByStop.get(s.stopId) || [];
    const isLast = s.photoIndex === entries.length - 1;
    // A genuinely pinned layout caps how far "+" can go (that layout's own
    // photos.max) - an honest disabled state instead of a silent no-op past
    // that point once the count-vs-layoutId fix above stops most spreads
    // from ever having a layoutId here at all.
    // A pinned count includes heading squares among the photos (Anne's grids),
    // so +/- work on that number; the shown number stays the photos.
    const cells = s.cellCount ?? s.photoCount;
    const minCells = s.cellCount > s.photoCount ? 2 : 1;
    const maxForSpread = s.layoutPinned && SPREAD_LAYOUTS[s.layoutId] ? SPREAD_LAYOUTS[s.layoutId].photos.max : maxPhotosPerSpread(packFamily);
    // A spread with a single photo: offer to take it into the previous spread
    // (the same as "+" there, but where the user is looking at the lonely page).
    const prev = s.photoCount === 1 ? prevPhotoSpread.get(`${s.stopId}:${s.photoIndex - 1}`) : null;
    const prevCells = prev ? prev.cellCount ?? prev.photoCount : 0;
    const prevMax = prev ? (prev.layoutPinned && SPREAD_LAYOUTS[prev.layoutId] ? SPREAD_LAYOUTS[prev.layoutId].photos.max : maxPhotosPerSpread(packFamily)) : 0;
    const toPrev = prev && prevCells < prevMax ? `<button type="button" class="bp-to-prev" data-prev-count="${prevCells + 1}" title="Move this lone photo to the previous spread">◀ To previous</button>` : "";
    return `<span class="bp-pace" data-stop-id="${escapeHtml(s.stopId)}" data-index="${s.photoIndex}" data-count="${cells}" data-entries="${escapeHtml(JSON.stringify(entries))}">
        ${paceBtn('data-delta="-1"', "−", "Fewer photos on this spread (they move to the next one)", cells <= minCells && (minCells > 1 ? "A spread with a sub-heading square needs at least 2 cells." : "A spread needs at least one photo. To drop it, move its photo to another spread or remove the photo."))}
        <b>${s.photoCount} 📷${s.pinned ? " 📌" : ""}</b>
        ${paceBtn(
          'data-delta="1"',
          "+",
          "More photos on this spread (taken from the following ones)",
          (isLast && "This is the last spread of the section, so there are no following photos to take. Photos can only come from later spreads of the same section.") ||
            (cells >= maxForSpread && (s.layoutPinned ? `This layout holds at most ${maxForSpread} photos. Choose another layout or Automatic.` : `A spread holds at most ${maxForSpread} photos in this style.`))
        )}
        ${toPrev}
        ${
          s.pinned || s.layoutPinned
            ? `<button type="button" class="bp-reset-spread" title="Let the number of photos and the layout of this spread be chosen automatically again">↺ Auto</button>`
            : ""
        }
      </span>`;
  };

  // Per-spread layout choice - automatic by default (like the per-stop
  // picker below), free choice on any single spread otherwise. Shows
  // "Automatic" selected even when the spread's *actual* layout happens to
  // match a named option, unless that layout was specifically pinned here
  // (s.layoutPinned) - so the dropdown reflects what the user chose, not
  // just what the algorithm happened to land on.
  const spreadLayoutSelect = (s) => {
    const entries = entriesByStop.get(s.stopId) || [];
    return `<select class="bp-spread-override" data-stop-id="${escapeHtml(s.stopId)}" data-index="${s.photoIndex}" data-entries="${escapeHtml(JSON.stringify(entries))}">
        <option value="">Automatic</option>
        ${layoutOptions
          .map(([id, l]) => `<option value="${id}"${s.layoutPinned && s.layoutId === id ? " selected" : ""}>${escapeHtml(l.label)}</option>`)
          .join("")}
      </select>`;
  };

  const toggleBtn = (toggle, hidden, text) =>
    `<button type="button" class="bp-toggle${hidden ? "" : " bp-readd"}" data-toggle="${escapeHtml(JSON.stringify({ ...toggle, hidden }))}">${escapeHtml(text)}</button>`;
  const hiddenChips = (items) =>
    items.length
      ? `<div class="bp-hidden">${items.map((h) => toggleBtn(h.toggle, false, `↺ ${h.label}`)).join("")}</div>`
      : "";

  // Glued books (CEWE) start with a single right-hand page 1, so their
  // first spread is pages 2-3.
  const first = plan.product.singlePages ? 2 : 1;
  const spreadCard = (s, i, pageOne = false) => {
    const label =
      s.kind === "photos"
        ? escapeHtml(s.layoutLabel || SPREAD_LAYOUTS[s.layoutId]?.label || s.layoutId)
        : s.layoutLabel || KIND_LABEL[s.kind] || s.kind;
    const photoIds = [...new Set(s.elements.filter((el) => el.kind === "image" && el.photo && !el.photo.__tile).map((el) => el.photo.id))];
    return `<figure class="bp-spread" data-photo-ids="${escapeHtml(photoIds.join(","))}">
      <div class="bp-canvas">${inlineSvg(s, plan.spreadSize, `spread-${i}`)}<span class="bp-fold"></span></div>
      <figcaption><span>${pageOne ? "1" : `${first + i * 2}–${first + i * 2 + 1}`} · ${label}</span>${s.kind === "photos" ? pacingControls(s) + spreadLayoutSelect(s) : s.kind === "shared" ? startControls(s) : s.openerCounts ? openerControls(s) : hostControls(s)}${
        s.toggle ? toggleBtn(s.toggle, true, "✕ Remove from book") : ""
      }</figcaption>
    </figure>`;
  };

  // Every section but the first can open on a right-hand page.
  const startRightBtn = (stop) => {
    // The first section can only start on the right page when page 1 is free.
    const isFirst = stop.id === story.stops[0]?.id;
    if (isFirst && !plan.pageOneAvailable && !plan.firstPage?.stopId) return "";
    const on = !!stop.bookStartRight;
    const failed = on && !plan.startedRight.has(stop.id);
    const data = escapeHtml(JSON.stringify({ target: "start-right", stopId: stop.id, hidden: !on }));
    return `<button type="button" class="bp-toggle bp-start-right${on ? " bp-on" : ""}" data-toggle="${data}" aria-pressed="${on}">${on ? "✓ " : ""}Start on right page</button>${
      failed ? `<span class="bp-warn" title="The previous section has to end with photos, and a story text has to fit on one page">⚠ not possible here</span>` : ""
    }`;
  };

  // Anne style: open the section with one tall photo, the title and story
  // beside it and a photo grid opposite.
  const tallChapterBtn = (stop) => {
    if (!(stop.narrative || stop.pullQuote) || stop.bookHideText) return "";
    const on = stop.bookChapterStyle === "tall";
    const failed = on && !plan.tallChapters.has(stop.id);
    const data = escapeHtml(JSON.stringify({ target: "chapter-tall", stopId: stop.id, hidden: !on }));
    return `<button type="button" class="bp-toggle bp-chapter-tall${on ? " bp-on" : ""}" data-toggle="${data}" aria-pressed="${on}">${on ? "✓ " : ""}Opener: tall photo + text</button>${
      failed ? `<span class="bp-warn" title="Needs at least 3 photos including a portrait one, a story text that fits beside the photo, and no right-page start">⚠ not possible here</span>` : ""
    }`;
  };

  const groupsHtml = groups
    .map((g) => {
      const stop = stopsById.get(g.key);
      const head = stop
        ? `<div class="bp-group-head">
            <span>${escapeHtml(stop.heading || "")}${
              stop.bookSpreadCounts?.some(Boolean)
                ? ` <button type="button" class="bp-reset" data-stop-id="${escapeHtml(stop.id)}" title="Let the photos of this stop be paced automatically again">↺ Auto</button>`
                : ""
            }</span>
            ${tallChapterBtn(stop)}${startRightBtn(stop)}${toggleBtn({ target: "stop-hidden", stopId: stop.id }, true, "Hide section")}
            <select class="bp-override" data-stop-id="${escapeHtml(stop.id)}">
              <option value="">Automatic</option>
              ${layoutOptions
                .map(([id, l]) => `<option value="${id}"${stop.bookLayoutOverride === id ? " selected" : ""}>${escapeHtml(l.label)}</option>`)
                .join("")}
            </select>
          </div>`
        : "";
      const hidden = stop ? plan.hiddenItems.filter((h) => h.stopId === stop.id) : [];
      return `<section class="bp-group">${head}${hiddenChips(hidden)}${g.items.map(({ s, i }) => spreadCard(s, i)).join("")}</section>`;
    })
    .join("\n");

  const warn = [];
  const notes = [];
  if (plan.product.vendor === "cewe") {
    const mapped = [story.bookTitleFont, story.bookBodyFont].filter((n) => n && CEWE_FONT_FOR[n]);
    if (mapped.length)
      notes.push(`CEWE prints with its own fonts: ${[...new Set(mapped)].map((n) => `${n} → ${CEWE_FONT_FOR[n]}`).join(", ")}`);
  }
  if (plan.burstSkips) notes.push(`${plan.burstSkips} burst shot(s) left out (photos taken within 3 s of a kept one)`);
  if (plan.overflow) {
    warn.push(
      `The book needs ${plan.contentPages} pages, but the largest page count known for this product is ${plan.numPages} - condense some spreads (−) or remove photos before exporting`
    );
  } else if (plan.blankSpreads) {
    warn.push(`${plan.blankSpreads} blank spread(s) added to reach the ${plan.knownPageCounts[0]}-page minimum`);
  }

  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${fontHead(plan.fonts)}
<style>
  body { margin: 0; padding: 12px; background: #2e2e2e; color: #eee; font: 13px system-ui, sans-serif; }
  .bp-summary { margin: 0 2px 12px; opacity: 0.85; }
  .bp-summary b { color: #fff; }
  .bp-warn { color: #f5c26b; }
  .bp-group { margin-bottom: 18px; }
  .bp-start-right { font-weight: 400; margin-left: auto; }
  .bp-chapter-tall { font-weight: 400; }
  .bp-on { border-color: #e08a52; color: #ffd2b0; }
  .bp-group-head { flex-wrap: wrap; }
  .bp-group-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 0 2px 8px; font-weight: 600; font-size: 14px; }
  .bp-override { font: inherit; font-size: 13px; font-weight: 400; padding: 4px 6px; border-radius: 6px; border: 1px solid #666; background: #444; color: #eee; max-width: 55%; }
  .bp-spread-override { font: inherit; font-size: 12px; padding: 3px 5px; border-radius: 6px; border: 1px solid #666; background: #444; color: #eee; max-width: 40%; }
  .bp-spread { margin: 0 0 12px; border-radius: 4px; }
  .bp-canvas [data-photo-id] { cursor: pointer; }
  .bp-spread.bp-flash { outline: 3px solid #e08a52; outline-offset: 4px; transition: outline-color 0.6s; }
  .bp-canvas { position: relative; box-shadow: 0 2px 10px rgba(0,0,0,0.5); background: #fff; }
  .bp-fold { position: absolute; top: 0; bottom: 0; left: 50%; width: 0; border-left: 1px dashed rgba(0,0,0,0.25); pointer-events: none; }
  .bp-cover .bp-fold { display: none; }
  figcaption { color: #aaa; font-size: 12px; margin-top: 5px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .bp-pace { display: inline-flex; align-items: center; gap: 6px; color: #eee; }
  .bp-pace b { font-weight: 600; min-width: 3.2em; text-align: center; }
  .bp-pace button, .bp-reset {
    font: inherit; font-size: 15px; line-height: 1; width: 30px; height: 30px; border-radius: 50%;
    border: 1px solid #777; background: #444; color: #fff; cursor: pointer;
  }
  .bp-pace button:disabled { opacity: 0.3; cursor: default; pointer-events: none; }
  .bp-tip { display: inline-flex; cursor: help; }
  .bp-pace button { white-space: nowrap; }
  .bp-pace button.bp-to-prev { width: auto; padding: 0 10px; border-radius: 15px; font-size: 12px; }
  .bp-start { white-space: nowrap; flex-wrap: nowrap; }
  .bp-start b { white-space: nowrap; }
  .bp-start-label { font-size: 0.78rem; opacity: 0.75; }
  .bp-toggle { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 999px; border: 1px solid #777; background: #3a3a3a; color: #ddd; cursor: pointer; }
  .bp-toggle:hover { background: #555; }
  .bp-readd { border-color: #7bc47f; color: #bfe8c1; }
  .bp-hidden { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 2px 10px; }
  .bp-hidden::before { content: "Not in the book:"; color: #aaa; font-size: 12px; align-self: center; }
  .bp-reset { width: auto; height: auto; border-radius: 999px; padding: 3px 9px; font-size: 12px; margin-left: 6px; font-weight: 400; }
</style></head>
<body>
  <p class="bp-summary"><b>${escapeHtml(plan.product.label)}</b> · ${plan.overflow ? plan.contentPages : plan.numPages} pages · ${plan.spreads.length} spreads${
    warn.length ? `<br><span class="bp-warn">⚠ ${warn.map(escapeHtml).join(" · ")}</span>` : ""
  }${notes.length ? `<br><span>${notes.map(escapeHtml).join(" · ")}</span>` : ""}</p>
  ${hiddenChips(plan.hiddenItems.filter((h) => !h.stopId))}
  <section class="bp-group">
    <div class="bp-group-head"><span>Cover</span></div>
    <figure class="bp-spread bp-cover">
      <div class="bp-canvas">${inlineSvg(plan.cover, plan.cover.size, "cover", true)}</div>
      <figcaption>Back · spine · front</figcaption>
    </figure>
  </section>
  ${plan.firstPage ? `<section class="bp-group">
    <div class="bp-group-head"><span>Page 1</span></div>
    ${spreadCard(plan.firstPage, "p1", true)}
  </section>` : ""}
  ${groupsHtml}
<script>
  // The editor asks to show where a photo ended up (click on its tile).
  window.addEventListener("message", function (e) {
    if (!e.data || e.data.type !== "scroll-to-photo") return;
    var found = null;
    document.querySelectorAll("figure[data-photo-ids]").forEach(function (f) {
      if (!found && f.dataset.photoIds.split(",").indexOf(String(e.data.photoId)) >= 0) found = f;
    });
    if (!found) return;
    found.scrollIntoView({ block: "center", behavior: "smooth" });
    found.classList.add("bp-flash");
    setTimeout(function () { found.classList.remove("bp-flash"); }, 1800);
  });
  document.addEventListener("click", function (e) {
    var start = e.target.closest && e.target.closest(".bp-start button");
    if (start && !start.disabled) {
      var sd = JSON.parse(start.dataset.start);
      parent.postMessage({ type: "book-toggle", toggle: { target: "start-count", stopId: sd.stopId, field: sd.field, count: sd.count } }, "*");
      return;
    }
    var opener = e.target.closest && e.target.closest(".bp-opener button");
    if (opener && !opener.disabled) {
      var od = JSON.parse(opener.dataset.opener);
      parent.postMessage({ type: "book-toggle", toggle: { target: "chapter-count", stopId: od.stopId, count: od.count } }, "*");
      return;
    }
    var host = e.target.closest && e.target.closest(".bp-host button");
    if (host && !host.disabled) {
      var d = JSON.parse(host.dataset.host);
      parent.postMessage({ type: "book-toggle", toggle: { target: "card-count", stopId: d.stopId, cardIndex: d.cardIndex, count: d.count } }, "*");
      return;
    }
    var rs = e.target.closest && e.target.closest(".bp-reset-spread");
    if (rs && !rs.disabled) {
      var pace0 = rs.parentNode;
      var entries0 = JSON.parse(pace0.dataset.entries);
      entries0[Number(pace0.dataset.index)] = null;
      parent.postMessage({ type: "book-spread-counts", stopId: pace0.dataset.stopId, counts: entries0 }, "*");
      return;
    }
    var toPrev = e.target.closest && e.target.closest(".bp-to-prev");
    if (toPrev && !toPrev.disabled) {
      var paceP = toPrev.parentNode;
      var indexP = Number(paceP.dataset.index) - 1;
      var entriesP = JSON.parse(paceP.dataset.entries).slice(0, indexP + 1);
      var curP = entriesP[indexP] || {};
      entriesP[indexP] = { count: Number(toPrev.dataset.prevCount), layoutId: curP.layoutId || null };
      parent.postMessage({ type: "book-spread-counts", stopId: paceP.dataset.stopId, counts: entriesP }, "*");
      return;
    }
    var btn = e.target.closest && e.target.closest(".bp-pace button");
    if (btn && !btn.disabled) {
      var pace = btn.parentNode;
      var index = Number(pace.dataset.index);
      var entries = JSON.parse(pace.dataset.entries).slice(0, index + 1);
      var cur = entries[index] || {};
      entries[index] = { count: Math.max(1, Number(pace.dataset.count) + Number(btn.dataset.delta)), layoutId: cur.layoutId || null };
      parent.postMessage({ type: "book-spread-counts", stopId: pace.dataset.stopId, counts: entries }, "*");
      return;
    }
    var tog = e.target.closest && e.target.closest(".bp-toggle");
    if (tog) {
      parent.postMessage({ type: "book-toggle", toggle: JSON.parse(tog.dataset.toggle) }, "*");
      return;
    }
    var reset = e.target.closest && e.target.closest(".bp-reset");
    if (reset) {
      parent.postMessage({ type: "book-spread-counts", stopId: reset.dataset.stopId, counts: [] }, "*");
      return;
    }
    // A click on a photo: the editor scrolls to that photo's tile.
    var pic = e.target.closest && e.target.closest("[data-photo-id]");
    if (pic) parent.postMessage({ type: "book-focus-photo", photoId: pic.getAttribute("data-photo-id") }, "*");
  });
  document.addEventListener("change", function (e) {
    var sel = e.target.closest && e.target.closest(".bp-override");
    if (sel) {
      parent.postMessage({ type: "book-layout-override", stopId: sel.dataset.stopId, layoutId: sel.value || null }, "*");
      return;
    }
    var spreadSel = e.target.closest && e.target.closest(".bp-spread-override");
    if (spreadSel) {
      var index2 = Number(spreadSel.dataset.index);
      var entries2 = JSON.parse(spreadSel.dataset.entries).slice(0, index2 + 1);
      var cur2 = entries2[index2] || {};
      var layoutId = spreadSel.value || null;
      // Only this dropdown's own layoutId changes here - an existing count
      // pin on this same spread (from the -/+ buttons) is left exactly as
      // it was, and picking "Automatic" leaves the count pin in place too
      // rather than resetting the whole spread.
      entries2[index2] = layoutId ? { count: cur2.count, layoutId: layoutId } : cur2.count ? { count: cur2.count } : null;
      parent.postMessage({ type: "book-spread-counts", stopId: spreadSel.dataset.stopId, counts: entries2 }, "*");
    }
  });
</script>
</body></html>`;
}

// The same plan and SVG as the preview, one printed page per cover/spread, for
// a PDF (proof or sharing; photos are the preview resolution, not print
// resolution). Page sizes are in 1/10 mm, like the plan.
export function buildBookPdfHtml(story) {
  const strings = getStrings(story.contentLanguage);
  const plan = planBook(story, { strings });
  const mm = (v) => `${v / 10}mm`;
  const page = (cls, size, svg) => `<div class="pg ${cls}">${svg}</div>`;
  const pages = [
    page("pg-cover", plan.cover.size, inlineSvg(plan.cover, plan.cover.size, "cover", true)),
    ...(plan.firstPage ? [page("pg-spread", plan.spreadSize, inlineSvg(plan.firstPage, plan.spreadSize, "page-one"))] : []),
    ...plan.spreads.map((s, i) => page("pg-spread", plan.spreadSize, inlineSvg(s, plan.spreadSize, `spread-${i}`))),
  ];
  const html = `<!doctype html>
<html><head><meta charset="utf-8">
${fontHead(plan.fonts)}
<style>
  @page cover { size: ${mm(plan.cover.size.w)} ${mm(plan.cover.size.h)}; margin: 0; }
  @page spread { size: ${mm(plan.spreadSize.w)} ${mm(plan.spreadSize.h)}; margin: 0; }
  html, body { margin: 0; padding: 0; }
  .pg { break-after: page; overflow: hidden; }
  .pg-cover { page: cover; width: ${mm(plan.cover.size.w)}; height: ${mm(plan.cover.size.h)}; }
  .pg-spread { page: spread; width: ${mm(plan.spreadSize.w)}; height: ${mm(plan.spreadSize.h)}; }
  .pg svg { display: block; width: 100% !important; height: 100% !important; aspect-ratio: auto !important; }
</style></head>
<body>${pages.join("\n")}</body></html>`;
  return { html, plan };
}
