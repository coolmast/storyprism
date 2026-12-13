# Working on Storyprism (for AI agents and humans)

Storyprism turns a PhotoPrism album into a story and a printable photobook
(Saal / CEWE export). Most code here is written with AI help, so these rules
are written down instead of living in someone's head. Read this before you
change anything. `CONTRIBUTING.md` covers licensing and sign-off.

## More documents

- `docs/decisions.md`: product and process decisions with their reasons. Read
  it before you change behaviour that was decided on purpose; add to it when
  you settle something new.
- `docs/ui-style-guide.md`, `docs/photo-counts.md`, `docs/local-testing.md`,
  `docs/versioning.md` (how the running version is shown and stamped).

## Layout

- `server/` Node/Express. `src/photobook/` is the product: planner
  (`bookPlanner.js`), layouts (`spreadLayouts.js`, `anneLayouts.js`), styles
  (`pageStyles.js`), preview HTML (`bookPreview.js`), Saal/CEWE writers.
  `src/stories.js` is the database access, `src/ai/` the AI prompts.
- `web/` React + Vite editor. Tokens in `src/theme.css`, shared pieces in
  `src/ui/`, strings in `src/i18n.jsx`.
- `server/scripts/` the two test scripts (below). `README.md` has the
  architecture; keep it true when you change behaviour.

## Workflow

- Never commit to or push `main`. Work on a branch (`feat/…`, `fix/…`,
  `chore/…`, `docs/…`), push it, open a pull request. **A human merges.**
- One topic per PR, independent of other open PRs where possible (branch off
  `main`). If a PR must build on an open one, target that branch, say so and
  list the merge order, and retarget it to `main` once the parent is merged
  (`gh pr edit --base main`). After merges check `git log main` contains the
  change and delete the merged branches. Why: `docs/decisions.md`.
- A bug fix comes with the check that would have caught it, or the PR says why not.
- Commit messages explain *why*. Add the trailers your tooling requires
  (e.g. `Co-Authored-By`) and a `Signed-off-by` for human authors.
- Merging to `main` builds the Docker image (CI). Docs-only changes do not
  trigger a build. How a deployment picks up a new image is each operator's own
  setup and not described here. Edits to `.github/workflows/` are made by a
  maintainer, not by an agent.

## Checks before every PR

The whole suite is slow. **While developing, run only the checks that touch
what you changed** (for example `book-test` and `count-test` for the planner,
`lint` and `ui-rules` for the web). **Run the full suite once, right before
the PR**, with `npm run pre-pr` (adds the smoke test when `SMOKE_*` is set).

**Before that full run, settle the scope with the maintainer:** say what the
PR contains, what you left out on purpose, and what else came up. Ask whether
it is complete or whether more belongs in it. Only then run everything and open
the PR, so one expensive run covers the finished change instead of several
half-finished ones.

```
npm run lint                                  # server, scripts, tools and web
npm run build --workspace web
npm run ui-rules --workspace web             # tokens only, strings in en/de/da
npm run book-test --workspace server      # layout regression test
npm run count-test --workspace server     # photo counts agree (docs/photo-counts.md)
npm run smoke-test --workspace server     # browser test of the editor
```

Run the smoke test against a throwaway instance (see "Data safety"):
`SMOKE_FRONTEND_URL=http://localhost:5301 SMOKE_BACKEND_URL=http://localhost:3101`.
If a check fails, find the cause. Do not weaken or skip a test to get green;
fix the test only when the test is what is wrong, and say so in the PR.

## Existing books must not change

A user's finished book must plan to exactly the same pages after any update.

- `book-test` plans 20 fixed books and compares them to
  `server/scripts/book-plan-snapshots.json`. It must pass **without**
  `--update`. Re-record only for an intended layout change, and say so in the
  PR.
- New layout behaviour is **opt-in** (a new flag, default off) unless it
  only affects content that could not exist before. Do not change what an
  existing flag or field means.
- Before you remove or rename a field, search the whole repo for every use
  (planner included, not just the UI). Do not read a truncated `grep` as
  "unused". Database columns stay when data may exist; add columns with
  `ensureColumn`, never rewrite data in place.
- Photo counts: `photoCount` (shown), `cellCount` (what a pin and -/+ count,
  includes heading squares), `host.count`, `startCounts` are different numbers
  on purpose. Read `docs/photo-counts.md` before you touch one, and add a
  check to `server/scripts/book-count-test.mjs` for every new count.
- The fixtures do not cover every option. For planner changes also run a
  randomised check over all five layout packs: no crash, no lost photo,
  no lost sub-heading.

## Data safety

- Real stories exist in the database and a running instance is used by other
  people. Never modify or delete real data; test with a disposable story
  created through the API and delete it afterwards.
- Do not load a running instance (no bulk previews, no all-stories runs). The
  first preview of an unseen story runs minutes of CPU-heavy photo analysis.
  Work on a local instance with its own data directory:
  `PORT=3101 STORYPRISM_DATA_DIR=<tmp dir> node server/src/index.js` and
  `BACKEND_URL=http://localhost:3101 npx vite --port 5301` in `web/`
  (needs `server/.env` for PhotoPrism access). Remove the directory after.
- Never commit secrets, `.env` files, personal photos/stories, or files from
  the Saal/CEWE software (fonts, templates, `.sswprm`, `.mcfx`). Fonts are
  loaded from the data volume at runtime.

## UI rules

The full guide is `docs/ui-style-guide.md` (tokens, which component for
which control, layout and sticky rules). Read it before UI work; the rules
below are the short version.

- Verify in a real browser (headless Chrome via `playwright-core`), at about
  390 px and 1280 px, light and dark: no horizontal overflow, no console
  errors, and click through the flow. Look at screenshots; do not assume.
- Use design tokens, no hard-coded colours. When auditing colours grep
  `rgba(` and `rgb(` too, not only hex. Text on photos uses the fixed
  `--photo-overlay-*` tokens.
- Dialogs are centred with a margin on every side, never a bottom sheet.
- Every user-visible string goes into `i18n.jsx` in **all three languages**
  (en, de, da).
- Keep the editor calm: a stop's secondary options live in collapsible
  `Fold` sections with a count badge; a photo tile has a few round icons, not
  a row of text buttons. Before adding a button, ask where it fits.
- Tests select by class or position, not by text (the UI language follows
  the browser).

## AI prompts

Writing style is one editable instruction (`DEFAULT_STYLE_PROMPT` in
`server/src/ai/openaiProvider.js`, overridable per story). Texts should be
plain and concrete and must not invent details. When you change a prompt,
compare old and new output on the same input and say what changed.

## Being honest in PRs

State what you ran and what you did not (for example "not clicked through on
a phone"). Report failing checks with their output. Correct earlier wrong
claims in the PR text instead of leaving them standing.
