// One-line, greppable log output for `kubectl logs` / `docker logs`:
//
//   2026-12-12T10:11:12.345Z INFO  book-preview req=a1b2c3 story=9128c306 pack=anne ms=412
//
// Level via LOG_LEVEL (error | warn | info | debug, default info). Values are
// key=value pairs (logfmt); strings with spaces are quoted. Nothing here may
// log secrets, photo content or story text - only ids, counts and sizes.
import { AsyncLocalStorage } from "node:async_hooks";

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const threshold = () => LEVELS[String(process.env.LOG_LEVEL || "info").toLowerCase()] ?? LEVELS.info;

function fmt(value) {
  if (value === undefined || value === null) return "-";
  const s = typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[\s"=]/.test(s) || s === "" ? JSON.stringify(s.length > 500 ? s.slice(0, 500) + "…" : s) : s;
}

// The request being handled, so every line of one request shares a req= id.
export const requestContext = new AsyncLocalStorage();

function write(level, event, fields = {}) {
  if (LEVELS[level] > threshold()) return;
  const { err, ...rest } = fields;
  const req = requestContext.getStore()?.id;
  const parts = Object.entries(req ? { req, ...rest } : rest).map(([k, v]) => `${k}=${fmt(v)}`);
  if (err) parts.push(`err=${fmt(err.message || String(err))}`);
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${event}${parts.length ? " " + parts.join(" ") : ""}`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
  // The stack goes on its own lines, indented, so grep for the event still hits one line.
  if (err?.stack && LEVELS[level] <= LEVELS.warn) console.error(err.stack.split("\n").slice(1, 8).join("\n"));
}

export const log = {
  error: (event, fields) => write("error", event, fields),
  warn: (event, fields) => write("warn", event, fields),
  info: (event, fields) => write("info", event, fields),
  debug: (event, fields) => write("debug", event, fields),
};

// Short ids keep lines readable; the story id is enough to find a story.
export const shortId = (id) => String(id || "").slice(0, 8) || "-";
