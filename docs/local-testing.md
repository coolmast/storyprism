# Testing a change locally

Never test on a running instance with real data (see `docs/decisions.md`, Operations). Use a
throwaway instance with its own data directory.

## Throwaway instance

```
set -a; . server/.env; set +a            # PhotoPrism access (never commit it)
export STORYPRISM_DATA_DIR=$(mktemp -d)  # the instance's own database
(cd server && PORT=3101 node src/index.js) &
(cd web && BACKEND_URL=http://localhost:3101 npx vite --port 5301 --strictPort) &
```

- **The backend does not hot-reload.** After any change under `server/`,
  restart it; otherwise you are testing the old code. Vite reloads the web part.
- Create test stories through the API (`POST /api/stories` with an album uid),
  never touch real ones, and delete them afterwards.
- When done: stop both processes (`ss -ltnp "sport = :3101"` to find them) and
  remove the data directory.

## Does an export keep the server responsive?

A Kubernetes readiness probe on `/healthz` (1 s timeout) takes the instance out of
service when it stalls, and the editor then shows "Request failed (503)" in the
middle of an export. After a change to the export code, on a throwaway instance:

```
node server/scripts/export-health-probe.mjs http://localhost:3101 <storyId>
```

It runs a CEWE/Saal export while asking `/healthz` every 100 ms and prints the
slowest answer; keep it well below 1000 ms (it exits 1 on any answer over 1 s).
Use a story with a few hundred photos. The first export after a server start is
slower for unrelated reasons (cold photo analysis); run it twice.

## Checks

During development run only what your change touches. The whole suite runs
once before the PR: `npm run pre-pr` (adds the smoke test if the two `SMOKE_*`
variables below are set). Agree the PR's scope first, see `AGENTS.md`.

The individual commands:

```
npm run lint                               # server, scripts, tools and web
npm run build --workspace web
npm run ui-rules --workspace web
npm run book-test --workspace server       # no --update unless the layout change is intended
npm run count-test --workspace server      # more books: COUNT_TEST_BOOKS=2000
SMOKE_FRONTEND_URL=http://localhost:5301 SMOKE_BACKEND_URL=http://localhost:3101 \
  npm run smoke-test --workspace server
```

## Looking at it

Headless Chrome through `playwright-core` (channel `chrome`), at about 390 px
and 1280 px, light and dark. Check: no horizontal overflow
(`document.documentElement.scrollWidth > innerWidth`), no console errors, click
through the flow, and **look at the screenshots**. A passing script does not
see a missing style.

## What the automatic checks do not cover

Be honest about this in the PR text.

- Geometry of a layout (overlaps, text overflow, a photo cropped badly): only
  `book-test` for the fixed books, and your eyes on a preview.
- The exported Saal/CEWE files: open them in the vendor software.
- Real photo content (burst detection, tall-photo choice) on real albums.
- Behaviour on a phone beyond the 390 px headless check.
- Anything that needs the live PhotoPrism UI (the ↗ link target).
