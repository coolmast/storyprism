// HTTP route test: starts the real server on a free port with a throw-away data
// directory (no PhotoPrism needed) and checks status codes, JSON error bodies,
// save/load of pins and the backup routes. Nothing here touches a real instance.
//
//   npm run routes-test --workspace server
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "routes-"));
const port = await new Promise((resolve) => {
  const s = createServer().listen(0, () => {
    const { port: p } = s.address();
    s.close(() => resolve(p));
  });
});
const env = { ...process.env, STORYPRISM_DATA_DIR: dir, PORT: String(port), HOST: "127.0.0.1", PHOTOPRISM_BASE_URL: "http://127.0.0.1:1", LOG_LEVEL: "error" };
env.OPENAI_API_KEY = "test-key-1"; // never used: no AI route is called here
env.ANTHROPIC_API_KEY = "test-key-2";
env.AI_PROVIDER = ""; // empty, not deleted: server/.env must not fill it in
delete env.PHOTOPRISM_USERNAME;
delete env.PHOTOPRISM_APP_PASSWORD;

// A story straight in the database (before the server starts, same data dir).
process.env.STORYPRISM_DATA_DIR = dir;
process.env.PHOTOPRISM_BASE_URL = env.PHOTOPRISM_BASE_URL;
process.env.LOG_LEVEL = "error";
const { db } = await import("../src/db.js");
const u = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
db.prepare("INSERT INTO stories (id, album_uid, album_title, title, intro, outro, theme, content_language, source_type, source_config, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
  u(1), "alb1", "Album", "Ärger & Öl: das Buch", "", "", "classic", "de", "albums", JSON.stringify({ albumUids: ["alb1"] }), "2026-01-01", "2026-01-01"
);
db.prepare("INSERT INTO stops (id, story_id, position, heading, narrative) VALUES (?,?,?,?,?)").run(u(10), u(1), 0, "Malmö", "");
for (let k = 0; k < 4; k++) {
  db.prepare("INSERT INTO stop_photos (id, stop_id, photo_uid, hash, width, height, position, caption, included) VALUES (?,?,?,?,?,?,?,?,1)").run(u(100 + k), u(10), `puid${k}`, `hash${k}`, 4000, 3000, k, "");
}
db.close();

const child = spawn(process.execPath, ["src/index.js"], { cwd: new URL("..", import.meta.url).pathname, env, stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
child.stderr.on("data", (d) => (stderr += d));
const stop = () => {
  child.kill();
  rmSync(dir, { recursive: true, force: true });
};
process.on("exit", stop);

const base = `http://127.0.0.1:${port}`;
const req = (method, path, body, raw) =>
  fetch(base + path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });

let up = false;
for (let i = 0; i < 100 && !up; i++) {
  try {
    up = (await fetch(base + "/healthz")).ok;
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}
if (!up) {
  console.log("FAIL the server did not start\n" + stderr);
  process.exit(1);
}

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + detail}`);
  if (!ok) failures++;
};
const jsonOf = async (res) => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

// --- Probes and metadata ----------------------------------------------------------
let r = await req("GET", "/healthz");
check("/healthz answers ok", r.status === 200 && (await jsonOf(r))?.ok === true);
r = await req("GET", "/api/version");
const ver = await jsonOf(r);
check("/api/version returns version and commit", r.status === 200 && typeof ver?.version === "string" && "commit" in ver);
r = await req("GET", "/api/book-products");
const prods = await jsonOf(r);
check("/api/book-products lists products, layout packs, layouts and fonts", r.status === 200 && ["products", "packs", "layouts", "fonts"].every((k) => Array.isArray(prods?.[k]) && prods[k].length > 0) && prods.products.every((p) => p.id && p.label), `got ${r.status}`);

r = await req("GET", "/api/ai-text-models");
const ai = await jsonOf(r);
check("/api/ai-text-models offers both providers with three levels each", r.status === 200 && ai?.providers?.length === 2 && ai.providers.every((p) => p.models.length === 3) && ai.defaultProvider === "openai" && typeof ai.defaultStylePrompt === "string", JSON.stringify(ai).slice(0, 200));
check("/api/ai-text-models still has the flat list for older editors", ai?.models?.length === 3 && ai.defaultModel === "gpt-4o");

// --- Unknown ids are 404 with a JSON body --------------------------------------------
for (const [m, p] of [["GET", `/api/stories/${u(99)}`], ["PUT", `/api/stories/${u(99)}`], ["DELETE", `/api/stories/${u(99)}`], ["GET", `/api/stories/${u(99)}/export`], ["GET", "/api/book-exports/nope"], ["GET", "/api/book-exports/nope/download"]]) {
  r = await req(m, p, m === "PUT" ? { stops: [] } : undefined);
  check(`${m} ${p.replace(u(99), "<unknown>")} is 404 with a JSON error`, r.status === 404 && typeof (await jsonOf(r))?.error === "string", `got ${r.status}`);
}

// --- Bad input is a 4xx with a JSON body, never an HTML page or a hang ----------------
r = await req("POST", "/api/stories", {});
check("creating a story without a source is 400", r.status === 400 && typeof (await jsonOf(r))?.error === "string", `got ${r.status}`);
r = await req("POST", "/api/stories/import", undefined, "{ this is not json");
check("a malformed JSON body is 400 with a JSON error", r.status === 400 && (r.headers.get("content-type") || "").includes("json") && typeof (await jsonOf(r))?.error === "string", `got ${r.status}`);
r = await req("POST", "/api/stories/import", { hello: 1 });
check("importing a foreign file is 400", r.status === 400 && typeof (await jsonOf(r))?.error === "string", `got ${r.status}`);
r = await req("POST", `/api/stories/${u(1)}/book-preview`, {});
check("a book preview without a draft is 400", r.status === 400, `got ${r.status}`);
r = await req("POST", `/api/stories/${u(99)}/book-export`, {});
check("a book export of an unknown story is 404", r.status === 404, `got ${r.status}`);
r = await req("GET", "/api/photo/t/not-a-hash/tile_500");
check("a malformed photo hash is 400 (our validation, not a PhotoPrism error)", r.status === 400, `got ${r.status}`);

// --- Save and load: pins and edits survive -------------------------------------------
r = await req("GET", `/api/stories/${u(1)}`);
const story = await jsonOf(r);
check("a stored story loads with its photos", r.status === 200 && story?.stops?.[0]?.photos?.length === 4);
story.title = "Neuer Titel";
story.stops[0].bookSpreadCounts = [null, { count: 9 }, { count: 6 }];
story.stops[0].bookStartRight = true;
story.stops[0].photos[1].caption = "Unterschrift";
story.stops[0].photos[2].included = false;
r = await req("PUT", `/api/stories/${u(1)}`, story);
check("saving answers 200", r.status === 200, `got ${r.status}`);
const reloaded = await jsonOf(await req("GET", `/api/stories/${u(1)}`));
const s0 = reloaded?.stops?.[0];
check("the pins survive a save and load", s0?.bookSpreadCounts?.[1]?.count === 9 && s0?.bookSpreadCounts?.[2]?.count === 6 && s0?.bookSpreadCounts?.[0] == null, JSON.stringify(s0?.bookSpreadCounts));
check("title, start-right, caption and excluded photo survive", reloaded?.title === "Neuer Titel" && s0?.bookStartRight === true && s0?.photos?.[1]?.caption === "Unterschrift" && s0?.photos?.[2]?.included === false);

story.aiProvider = "anthropic";
story.aiTextModel = "claude-opus-5-5";
let saved = await jsonOf(await req("PUT", `/api/stories/${u(1)}`, story));
check("the AI provider and model are saved", saved?.aiProvider === "anthropic" && saved?.aiTextModel === "claude-opus-5-5", JSON.stringify([saved?.aiProvider, saved?.aiTextModel]));
saved = await jsonOf(await req("PUT", `/api/stories/${u(1)}`, { ...story, aiProvider: "nonsense", aiTextModel: "gpt-nonsense" }));
check("an unknown provider or model is cleared to automatic", saved?.aiProvider === null && saved?.aiTextModel === null);
await req("PUT", `/api/stories/${u(1)}`, { ...story, aiProvider: null, aiTextModel: null });

// --- Two tabs: a save from a stale version is refused, not merged silently --------------
{
  const a = await jsonOf(await req("GET", `/api/stories/${u(1)}`));
  await new Promise((ok) => setTimeout(ok, 5));
  const first = await jsonOf(await req("PUT", `/api/stories/${u(1)}`, { ...a, title: "Tab 1", baseUpdatedAt: a.updatedAt }));
  check("a save with the current version is accepted and returns a new version", first?.title === "Tab 1" && first?.updatedAt && first.updatedAt !== a.updatedAt);
  await new Promise((ok) => setTimeout(ok, 5));
  r = await req("PUT", `/api/stories/${u(1)}`, { ...a, title: "Tab 2 (stale)", baseUpdatedAt: a.updatedAt });
  const conflict = await jsonOf(r);
  check("a save from a stale version is refused with 409 and the current story", r.status === 409 && conflict?.conflict === true && conflict?.story?.title === "Tab 1", `got ${r.status}`);
  check("the refused save changed nothing", (await jsonOf(await req("GET", `/api/stories/${u(1)}`)))?.title === "Tab 1");
  r = await req("PUT", `/api/stories/${u(1)}`, { ...a, title: "Tab 2 (forced)", baseUpdatedAt: a.updatedAt, force: true });
  check("'keep my version' (force) overwrites", r.status === 200 && (await jsonOf(r))?.title === "Tab 2 (forced)");
  r = await req("PUT", `/api/stories/${u(1)}`, { ...a, title: "no version sent" });
  check("a client that sends no version (older client, script) still saves", r.status === 200);
}

// --- A big story saves (the default 100 kB body limit once made saving fail with 413) --
const big = structuredClone(reloaded);
big.stops[0].narrative = "x".repeat(400_000);
r = await req("PUT", `/api/stories/${u(1)}`, big);
check("a story well over 100 kB saves", r.status === 200, `got ${r.status}`);

// --- Backup routes -------------------------------------------------------------------
r = await req("GET", `/api/stories/${u(1)}/export`);
const disp = r.headers.get("content-disposition") || "";
const file = await jsonOf(r);
check("the export is a JSON download with a safe file name", r.status === 200 && /^attachment; filename="storyprism-[\w-]+-\d{4}-\d{2}-\d{2}\.json"$/.test(disp) && file?.format === "storyprism-story", disp);
r = await req("POST", "/api/stories/import", file);
const copy = await jsonOf(r);
check("importing the export creates a new story (201)", r.status === 201 && copy?.id && copy.id !== u(1) && copy.stops?.[0]?.bookSpreadCounts?.[1]?.count === 9);
const list = await jsonOf(await req("GET", "/api/stories"));
check("the list shows both stories", Array.isArray(list) && list.length === 2);

// --- Delete ------------------------------------------------------------------------
r = await req("DELETE", `/api/stories/${copy.id}`);
check("deleting answers 204", r.status === 204, `got ${r.status}`);
r = await req("GET", `/api/stories/${copy.id}`);
check("a deleted story is gone (404)", r.status === 404);
check("deleting one story leaves the other", (await req("GET", `/api/stories/${u(1)}`)).status === 200);

// --- Client log ---------------------------------------------------------------------
r = await req("POST", "/api/client-log", { event: "pacing", story: u(1), data: { a: 1 } });
check("the client log answers 204", r.status === 204, `got ${r.status}`);

console.log(failures ? `\n${failures} check(s) failed.` : "\nRoutes ok.");
process.exit(failures ? 1 : 0);
