# Storyprism UI style guide

How the editor app (`web/src`) looks and how to build UI in it. Read this
before you add or change anything visible. The mechanical parts are checked
by `npm run ui-rules --workspace web` (part of the PR checks); the rest is
review discipline.

This guide covers the **editor app** only. The exported book/PDF has its own
design system (`server/src/photobook/pageStyles.js`, `server/src/themes.js`)
and the book preview is a separate HTML document (`bookPreview.js`) with its
own always-dark CSS: nothing here applies to either.

## The one rule

**Never write a colour, radius, shadow or font size from scratch. Take it
from a token or reuse a shared component.** Most "forgot to apply the style"
bugs were a bare element (`<select>`, `<input>`) or a hard-coded value.

## Where things live

| What | Where |
| --- | --- |
| Tokens (colours, radius, shadow, motion), dark mode | `web/src/theme.css` |
| Shared components + their CSS | `web/src/ui/` (`Card`, `Chip`, `StatusPill`, `SegmentedControl`, `Toggle`, `Modal`, `ProgressBar`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState`) |
| Collapsible group inside a section | `web/src/Fold.jsx` |
| Feature CSS | `web/src/App.css` (one file, grouped by feature) |
| Strings | `web/src/i18n.jsx` |

Look for an existing component or class **before** writing a new one.
`grep -n "className=" web/src/*.jsx` and search `App.css` for a similar rule.

## Tokens

Use the semantic names. The old names (`--ink`, `--paper`, `--sand`,
`--line`, `--terracotta`, `--teal`) are aliases and still work; prefer the
new ones in new code.

| Purpose | Token |
| --- | --- |
| Page / card / raised surface | `--bg` / `--surface` / `--surface-2` |
| Borders | `--border` |
| Text / secondary text | `--text` / `--muted` |
| Text on a solid accent background | `--on-accent` |
| Brand accent (terracotta) + tint + text on tint | `--accent`, `--accent-soft`, `--accent-text` |
| Secondary accent (teal: links, save) | `--accent-2`, `--accent-2-soft`, `--accent-2-muted` |
| Status good / caution / bad | `--ok` `--warn` `--bad`, each with `-soft` (background) and `-text` |
| Shape | `--radius` (cards, dialogs), `--radius-sm` (controls), `999px` (pills), `50%` (round icon buttons) |
| Shadow | `--shadow-sm`, `--shadow` |
| Motion | `--duration`; `prefers-reduced-motion` is handled globally |

Rules:

- No hex, `rgb()`, `rgba()` or `hsl()` outside `theme.css`. Shadows and
  backdrops that truly need one carry a `/* ui-rules-ok: reason */` comment on
  the line. `npm run ui-rules` fails otherwise. (When auditing by hand grep
  `rgba(` too, not just hex: a missed `rgba` once caused a real dark-mode
  contrast bug.)
- Light and dark are both first-class. A new token needs a value in the
  `:root`, the `prefers-color-scheme: dark` block and the
  `[data-theme="dark"]` block of `theme.css`.
- Text on a solid accent fill is `--on-accent`, never `--text` (dark text on
  terracotta is unreadable; a check mark vanished this way).
- Text on photos uses the fixed `--photo-overlay-bg` / `--photo-overlay-text`
  (deliberately not theme-following). The live preview drawer uses
  `--preview-*` for the same reason.

## Controls: what to use

| Need | Use | Not |
| --- | --- | --- |
| Pick one of 2-4 options | `SegmentedControl` | a `<select>`, loose buttons |
| Pick one of many | `<select>` (already styled globally, see below) | custom dropdown |
| On/off with an explanation | `Toggle` (label + one-line hint) | a bare checkbox |
| Count / tag / removable item | `Chip` | an ad-hoc `<span>` |
| Status | `StatusPill` | coloured text |
| Secondary options of a section | `Fold` with a count badge | always-open blocks |
| Primary action | `.save-btn` (filled teal) | new button styles |
| Secondary action | `.toolbar-btn` (outlined teal pill) | |
| Inline text action | `.link-btn` | |
| Destructive confirm | `.ui-danger-btn` inside a `Modal` | a bare "Are you sure?" |
| Icon action on a photo tile | round `.photo-act` (+ `--act` for size) | a row of text buttons |
| Small label above a control | `.control-label` | |
| Group heading in a section | `.section-label` | |

Form elements:

- `<select>` has a global base style in `App.css`; classes such as
  `.settings-select` only refine it. Never rely on the browser default look.
- `<input>` / `<textarea>` take `var(--surface)`, `1px solid var(--border)`,
  `var(--text)` and `font: inherit`. Copy the nearest existing input rule
  instead of inventing one.
- Keep `:focus-visible` visible (global rule in `theme.css`). Never write
  `outline: none` without a replacement.

## Layout

- Breakpoints in use: 860 px (app shell: sidebar becomes bottom bar), 640 px (narrow layouts), 1000 px
  (preview drawer docks vs overlays), 480 px (compact controls). Reuse them.
- Dialogs are centred with a margin on every side, **never a bottom sheet**
  (use `Modal`; it already sizes with `dvh`).
- No horizontal overflow at 390 px. Long labels wrap or shrink; selects get
  `max-width: 100%`.
- **Sticky elements** (`position: sticky`) only work if no ancestor has its
  own `overflow` (the page scrolls, not an inner box). The top bar's height is
  published as `--topbar-h`; sticky things sit at `top: calc(var(--topbar-h) + ...)`.
  Do not add `overflow: auto/hidden` to `.app-body.single` or `.content`.
- Keep the editor calm: a section's secondary options live in `Fold`s; a photo
  tile has a few round icons. Before adding a button, ask where it fits.

## Text and i18n

- Every user-visible string goes into `i18n.jsx` in **en, de and da**.
  `npm run ui-rules` fails if a key is missing in one of them.
- Tests select by class or position, never by text (the UI language follows
  the browser).
- Wording: short, concrete, no exclamation marks; labels name the thing, hints
  say what happens.

## Adding a component or class: checklist

1. Is there already a component or class that does this? Reuse it.
2. Colours, radii, shadows only from tokens. Run `npm run ui-rules --workspace web`.
3. Strings in all three languages.
4. Look at it in a real browser, light **and** dark, at about 390 px and
   1280 px: no overflow, no console errors, click through the flow.
5. Put anything reusable in `web/src/ui/` and add it to the table above.

## Verifying (what the PR text should say)

`npm run lint`, `npm run build`, `npm run ui-rules` (web), `book-test` and
`smoke-test` (server). Say which screens you looked at in a browser and which
you did not (for example "not checked on a phone").
