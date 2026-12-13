import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// Finished exports (.mcfx / .sswprm) are only kept so the user can download
// them; the data volume is small. Remove them by age, and - when many big
// ones pile up inside the age window - the oldest first until the folder is
// under the size cap. A running export's files (named <jobId>.*) are never
// touched, and the newest file always stays, even if it alone is over the cap.
//
// Returns the names removed and the bytes left, so the caller can log them.
export async function cleanupExports({ dir, maxAgeMs, maxBytes, runningJobIds = [], now = Date.now() }) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return { removed: [], freedBytes: 0, remainingBytes: 0 };
  }
  const entries = [];
  for (const name of names) {
    try {
      const s = await stat(join(dir, name));
      entries.push({ name, bytes: s.size, mtimeMs: s.mtimeMs });
    } catch {
      /* vanished meanwhile */
    }
  }
  const running = (name) => runningJobIds.some((id) => name.startsWith(`${id}.`));
  const candidates = entries.filter((e) => !running(e.name)).sort((a, b) => a.mtimeMs - b.mtimeMs);
  const doomed = new Set(candidates.filter((e) => now - e.mtimeMs > maxAgeMs).map((e) => e.name));

  // Size cap over what is left of the finished files (running ones count, but cannot be removed).
  let total = entries.filter((e) => !doomed.has(e.name)).reduce((n, e) => n + e.bytes, 0);
  const newest = candidates.at(-1)?.name;
  for (const e of candidates) {
    if (total <= maxBytes) break;
    if (doomed.has(e.name) || e.name === newest) continue;
    doomed.add(e.name);
    total -= e.bytes;
  }

  const removed = [];
  let freedBytes = 0;
  for (const e of entries.filter((x) => doomed.has(x.name))) {
    try {
      await rm(join(dir, e.name), { recursive: true, force: true });
      removed.push(e.name);
      freedBytes += e.bytes;
    } catch {
      /* try again next time */
    }
  }
  return { removed, freedBytes, remainingBytes: total };
}
