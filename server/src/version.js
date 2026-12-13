// Which build is running, for the UI footer and bug reports.
// The Docker image sets STORYPRISM_VERSION (the release tag, e.g. v0.2.0, or
// "main") and GIT_SHA at build time; a local checkout asks git instead.
import { execFileSync } from "node:child_process";

const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

const clean = (v) => String(v ?? "").trim().slice(0, 40);

export function getVersion(env = process.env) {
  const tag = clean(env.STORYPRISM_VERSION);
  const sha = clean(env.GIT_SHA).slice(0, 7);
  if (tag || sha) return { version: tag || "dev", commit: sha || null };
  // Local run: `git describe` gives v0.2.0-3-gabc1234 (or just the commit).
  return { version: git("describe", "--tags", "--always", "--dirty") || "dev", commit: git("rev-parse", "--short", "HEAD") || null };
}

export const VERSION = getVersion();
