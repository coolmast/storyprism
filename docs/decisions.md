# Decisions and their reasons

A log of product and process decisions, so that the reason survives the chat
it was made in. Newest section last. Add to it when you and the maintainer
settle something that the code alone does not explain. Format: what was
decided, **why**, and what to do differently because of it.

Related: `docs/ui-style-guide.md` (how UI looks), `docs/photo-counts.md`
(what the photo numbers mean), `AGENTS.md` (workflow and checks),
`docs/local-testing.md` (how to run and test locally).

## Book layout

**Every option exists in every layout style.** The tall-photo chapter opener,
the sub-heading variants (line, square, wide rectangle, text box beside a tall
photo) and the portrait info card are offered in all five packs; only the
geometry differs per style (`pageStyles.js`, `anneLayouts.js`).
*Why:* users switch styles on the same book and expect the same options; a
feature that exists in one style only looks like a bug in the others.

**New layout behaviour is opt-in and existing books never change.** A new flag
defaults to off, `book-test` must pass without `--update`.
*Why:* finished books are printed; a silent re-layout after an update would
break them. Re-record snapshots only for an intended change and say so in the PR.

**Anne: the tall opener and the portrait card run edge to edge.** The photo
bleeds to the page edge, top to bottom; the text strip uses Anne's margins.
*Why:* the maintainer meant "borderless" by "tall in Anne style"; the first
version kept the page margin and looked wrong. In the other styles the photo
runs the full height of the text box.

**Portrait ("tall") info card = photo beside the text, optionally left or
right; the landscape card stays as it was** (photo on top, title and text
below). It takes the most upright photo from those beside it unless the user
picked the card's photo. The card text follows the book's title/body text
scale (`ctx.textScale`), like every other text. The title shrinks until no
word is cut and it fits two lines.
*Why:* two shapes cover portrait and landscape source photos without a
separate card per orientation.

**A tall chapter opener needs at least 3 photos including a portrait one, a
story text that fits beside the photo, and no "start on the right page".**
Otherwise the section opens normally and the planner logs
`book-tall-opener-fallback`; the preview shows "not possible here".
*Why:* better a normal opener than a broken one; the log line explains it.

**Photo counts per spread, per info card and per right-page start are all
editable, and each has an "Auto" button.** Maximum 12 photos in Anne, 5 in
the other styles. Per spread and per section use the same "Auto" button
instead of a separate pin icon. Details: `docs/photo-counts.md`.
*Why:* one visible way to return to automatic; "5" was a cautious first limit
that users hit.

## Editor

**Opener options live in one "Opener" fold in the section** (layout, start on
the right page, story text in the book, chapter background), like info cards
and sub-headings. The preview's buttons stay for now (may be removed later).
*Why:* consistent grouping; secondary options are collapsible, the editor stays calm.

**Multi-select move: tick photos, then one bar picks the target section and
"to the start" / "to the end".** The bar exists once per story and is sticky
right below the top bar, so it is always on screen.
*Why (the trail):* a floating bar at the screen bottom was overlooked in the
first section; one bar per section scrolled out of view on long sections; a
single sticky bar fixes both. Making it stick required removing the overflow
boxes on `.app-body.single` / `.content` (see the style guide, "Sticky").

**Every photo tile has a "open in PhotoPrism" link** (not only photos that are
in no section), plus the thumbnails of photos taken out of the book. The
address is `PHOTOPRISM_PUBLIC_URL`, else `PHOTOPRISM_BASE_URL` (the maintainer's
local address is fine for this deployment). The link opens the library filtered
to that photo (`uid:` search, verified against a real instance); PhotoPrism's
edit dialog cannot be deep-linked. Manually adding a photo to a section stays
as the fallback for photos without a date.
*Why:* fix missing metadata (tags, dates) at the source instead of searching
the photo by hand.

**The preview's -/+ photo controls are on every spread; a button that cannot
be used is disabled and says why.** Intro, section openers, info cards, route
maps and blank pages show the group disabled, with the reason in a tooltip.
*Why:* a missing button looks like a bug ("why can I not change the count
here?"); a disabled one with a reason explains the rule. The tooltip sits on a
wrapper because browsers show none on a disabled button.

**Dialogs are centred with a margin on every side, never a bottom sheet.**
*Why:* confirmed on a real phone; overrides the original design brief.

**AI providers: OpenAI and Anthropic, the prompts exist once, the model is a
level.** The keys in the environment decide what is usable (`OPENAI_API_KEY`,
`ANTHROPIC_API_KEY`); the provider picker appears only when both are set. A
story stores a level ("Basic / Balanced / Most advanced", as before) and
optionally a provider; the concrete model is shown as a small hint under the
picker, not as a tooltip. A stored model id of the other provider maps to the
same level, so switching keeps the choice. Claude runs at low effort (these
are short texts) and web research uses the cheapest Claude model.
*Why:* a user with only one key should not see a choice; old stories must keep
working; one prompt text per task means a prompt fix applies to both.
`ai-request-test` pins what is sent to each provider.

## Operations

**Logging is for single-user problems.** Structured logfmt lines on stdout
(read with `kubectl logs`), a request id per request, client events via
`POST /api/client-log`, `LOG_LEVEL`. The planner logs why a request could not be
honoured (`plan.notes`). See README "Logging".
*Why:* problems like "the +/- button misbehaves for one user" cannot be
reproduced on demand; the log must already contain the cause.

**A running instance holds real data and is used by other people.** Merging to
`main` builds the Docker image; how and when a deployment updates to it is the
operator's own setup and not part of this repository. A running version can
therefore lag behind `main` (a bug report may predate a merged fix: check which
version it runs before debugging). Never run bulk previews or all-stories runs
against a running instance; the first preview of an unseen story is minutes of
CPU. Test locally with a throwaway data directory. Real stories are never
modified.
*Why:* real data and real users; photo analysis is expensive.

**A human merges.** Agents push a branch and open a PR; they never push or
commit to `main` and never edit `.github/workflows/` (the agent token has no
`workflow` scope). Add new CI steps (`ui-rules`, `count-test`) by asking a
maintainer.

## Process lessons

**Full test suite once, right before the PR, after agreeing the scope.** The
suite (lint, build, ui-rules, book-test, count-test, browser smoke test) takes
long. During work run only the checks that touch the change. Before the
full run, state what the PR contains and what it leaves out, and ask the
maintainer whether it is complete or should take more; then run
`npm run pre-pr` once and open the PR. Smoke test not run = say "not run".
*Why:* several half-finished full runs cost more than one run on the finished
change, and scope questions are cheaper before the run than after.

**Stacked PRs lose work if merged in the wrong order.** PR #38 was merged into
the branch of #37 after #37 had already gone to `main`, so its changes never
reached `main` (re-opened as #39). Prefer independent PRs off `main`. If one
must build on another, target the parent branch, list the merge order, and
retarget the child to `main` (`gh pr edit --base main`) once the parent is in.
After merging, check that `main` really contains the change
(`git log --oneline main`), then delete the merged branches (remote and local).

**A bug fixed twice usually has no test.** The +/- count bug and the missing
select styling came back because nothing checked them. Rule: a bug fix comes
with the check that would have caught it (`count-test`, `ui-rules`, a smoke
check), or the PR says why not.

## Code quality

**Lint everything, enforce a few rules that catch real error classes, and put
the effort into tests rather than refactoring.** `npm run lint` (oxlint) covers
server, scripts, tools and web with one config (`.oxlintrc.json`). Rules that
guard against real faults are errors (unused variables, refs written during
render, promises nobody handles); style-only findings are not enforced.
We deliberately do **not**: reformat the whole code base with a formatter,
chase the large "suspicious"/"style" rule sets, rewrite React effects to
silence `set-state-in-effect`, or split large files and merge duplicates for
their own sake. Tidy up files when a change touches them anyway.
*Why:* the measured findings were mostly convention, not bugs; the only bugs of
this period were found by `count-test`/logs. The planner is protected by
`book-test`, but the routes and editor flows are thinly tested, so a
refactoring there can add bugs nobody sees. Test coverage first, then
restructuring.

## Page 1 and right-page section starts are the default for new books (CEWE)

Glued CEWE books have a single right-hand page 1 that used to stay blank. New
stories now use it (the intro, or the first section when it starts on the
right page), and every new section starts on the right page by default. Both
are per-story/per-stop data, not a global switch: `stories.book_first_page`
(`ensureColumn`, `NOT NULL DEFAULT 0`, so every existing book plans exactly
as before; "Use page 1" in the preview settings opts an old book in) and
`stops.book_start_right` (set to 1 when a stop is created in a story with
`book_first_page`; existing stops keep their value). Backups restore the flag
as saved (an old backup without it stays off). Page 1 is `plan.firstPage`,
outside `plan.spreads`, and is exported on the right half of the first
`emptypage` (as CEWE's own files do). A failed right-page start is only logged
at debug level now: it is the default, not a user mistake.

**Page 1 can be a tall photo beside the text (opt-in, per story).**
`stories.book_first_page_style` (`ensureColumn`, `TEXT NOT NULL DEFAULT ''`):
`''` is the page as before (photo above the text), `'tall'` is one portrait
photo along the outer edge with title and text beside it, for the intro or for
the first section alike. The photo is the user's pick if it is upright, else the
most upright one; with no portrait photo, no story text, sub-headings on the
page, or a text that does not fit, the usual page 1 is used and the planner
logs `book-first-page-tall-fallback` (`plan.firstPageTall === false`). The
geometry is the portrait info card's (`tallPageElements`).
*Why:* the maintainer wanted both variants selectable; a style field (not a
second boolean) leaves room for more page-1 layouts.

## Autosave, and no silent overwrite from a second tab

Every editor change is saved by itself (1.5 s after the last edit, retried
every 8 s after a failure); the save button is only the status. Reasons: the
old explicit save lost edits on a dropped connection or a closed tab, and the
direct-write actions (add section, filter, add photos, check for new photos)
had to be blocked while anything was unsaved. Now those first flush the
pending save themselves. Rules that keep this safe:
- A finished save never replaces the draft if the user typed meanwhile (edit
  counter in `StoryEditor`); the next save sends those edits.
- `PUT /api/stories/:id` takes `baseUpdatedAt`; if the story was saved from
  elsewhere since, the answer is 409 with the current story and nothing is
  written. The editor offers "load their version" or "keep mine" (`force`).
  A client that sends no `baseUpdatedAt` saves as before.
- Leaving the page with unsaved edits asks first; hiding the tab or leaving the
  editor saves at once. Not covered: a failed save followed by closing the app
  window without the browser's prompt (nothing can help there).
- Lists that depend on the story's content (photos not in any section) reload
  on `structureKey`, not on `updatedAt`, which now changes with every autosave.

## Hiding a section

`stops.book_hidden` (`ensureColumn`, default 0: existing books unchanged) takes
a section out of the book and the preview without touching anything in it
(text, pins, layout choices, photos). Rules:
- The plan is built with the hidden sections in it and their spreads are taken
  out afterwards. So no other section's layout, photo count or page can change
  because of hiding; `count-test` compares every visible section's spreads with
  the book planned without hiding.
- A spread shared by two sections (a section opening on the right page) stays,
  and only the hidden section's page is left empty (its elements are removed by
  position). Page 1 stays empty if its section is hidden.
- The page count follows the visible spreads. The cover, intro and outro
  backdrops no longer pick photos of hidden sections.
- Undo: the preview lists hidden sections at the top (re-add chip), each
  section has an eye button in the editor, and "Hide section" is in the preview.

## Version history, and a save needs a base version

`PUT /api/stories/:id` replaces the whole story and removes sections the
payload does not list, so a stale copy (a tab open for hours, an old editor
page) silently undoes later work: split sections and excluded photos come back
as they were. Two rules against that:
- A save without `baseUpdatedAt` is refused (428). Older editor pages therefore
  fail loudly ("reload the page") instead of overwriting.
- Before a save overwrites, the state it replaces is kept in `story_versions`
  (gzipped JSON of the story plus the raw section and photo rows): at most one
  every 3 minutes while editing, always when a save removes sections, forces an
  overwrite or restores a version. The newest 150 per story are kept
  (`STORYPRISM_MAX_VERSIONS`, `STORYPRISM_VERSION_MIN_INTERVAL_MS`). Versions are
  not part of backups.
- An older version is first only *loaded* into the editor (banner, autosave
  paused, nothing written). "Apply as new version" saves it with `restoredFrom`;
  the server then keeps the state it replaces as a version too, so nothing on the
  stack is ever lost by restoring. Restoring re-creates photo rows that were
  deleted since (from the raw rows in the version), makes each section hold
  exactly the photos of the version, and restores `source_config`.
- Not versioned: what the direct-write actions change on their own (adding a
  section, filter edits, new photos) is only captured by the next save's snapshot.
  Edits made while a version is shown are part of what "apply" saves.

## Changes from another tab or device are loaded by themselves

There is no push channel. An open editor asks `GET /api/stories/:id/updated`
(just the version, one row) every 10 s while its tab is visible and when it
returns to view. If the version moved and the editor has nothing unsaved, no
save in flight and no older version being looked at, it loads the new story and
says so in a toast. With unsaved edits it does nothing: the save that follows
meets the 409 conflict of the autosave rules, so edits are never discarded
silently. Not real-time co-editing: two people typing at once still end in the
conflict choice. This is not a PWA (no manifest or service worker); the
installed shortcut and a browser tab behave the same.

## Theme sections: photos moved out by a split are not "new"

"Check for new photos" and "add section" in a "Nach Themen" story re-run the
theme plan (`reconcileThemePlan`) and append photos a theme section does not
hold yet. It used to look at that one section only, so after a split every
moved photo counted as new and came back; the next split made another copy
(seen in a real book: one section three times, found with the version history).
Now photos in the section itself and in sections without a theme (split-offs,
hand-made) count as placed (`themeReconcile.js`). Sections of other themes do not,
because a photo may belong to several themes on purpose. Not changed: a theme
section that was deleted is created again by the next run while its theme is in
the story's configuration.

## Open points

- The preview's opener buttons duplicate the editor's "Opener" fold; remove
  later if the fold proves enough.
- `ui-rules` and `count-test` are not yet run in CI (a maintainer must add them).
- After the lint PRs are merged: add `oxc/no-async-endpoint-handlers` and `unicorn/no-array-sort` to `.oxlintrc.json` as errors (the code already complies).
- Sonar findings are to be worked through in a later pass.
