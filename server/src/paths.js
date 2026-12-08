import path from "node:path";
import { fileURLToPath } from "node:url";

// Everything this app persists lives under one directory: the SQLite
// database, generated book exports, and (optionally) Saal's extracted
// fonts. Defaults to server/data; STORYPRISM_DATA_DIR relocates it (a
// throwaway test instance, or a mounted volume in a container).
export const DATA_DIR =
  process.env.STORYPRISM_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "../data");
