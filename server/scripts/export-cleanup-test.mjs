// The export folder must not grow without limit (the data volume is small):
// old files go, a size cap removes the oldest first, running exports and the
// newest file are never touched. Uses a throw-away folder.
//
//   npm run export-cleanup-test --workspace server
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupExports } from "../src/photobook/exportCleanup.js";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + detail}`);
  if (!ok) failures++;
};

const H = 3600 * 1000;
const MB = 1024 * 1024;
const now = Date.now();
const fresh = () => mkdtempSync(join(tmpdir(), "export-cleanup-"));
const put = (dir, name, mb, ageH) => {
  writeFileSync(join(dir, name), Buffer.alloc(mb * MB));
  const t = new Date(now - ageH * H);
  utimesSync(join(dir, name), t, t);
};
const dirs = [];
const mk = () => (dirs.push(fresh()), dirs.at(-1));
process.on("exit", () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// age
let d = mk();
put(d, "old.mcfx", 1, 30);
put(d, "recent.mcfx", 1, 2);
let r = await cleanupExports({ dir: d, maxAgeMs: 6 * H, maxBytes: 1e12, now });
check("a file older than the limit is removed, a recent one stays", !existsSync(join(d, "old.mcfx")) && existsSync(join(d, "recent.mcfx")) && r.removed.length === 1, JSON.stringify(r));

// size cap: oldest first, until under the cap
d = mk();
put(d, "a.mcfx", 10, 5);
put(d, "b.mcfx", 10, 4);
put(d, "c.mcfx", 10, 3);
put(d, "d.mcfx", 10, 1);
r = await cleanupExports({ dir: d, maxAgeMs: 24 * H, maxBytes: 25 * MB, now });
check("over the size cap the oldest files go first", !existsSync(join(d, "a.mcfx")) && !existsSync(join(d, "b.mcfx")) && existsSync(join(d, "c.mcfx")) && existsSync(join(d, "d.mcfx")), JSON.stringify(r));
check("the remaining size is reported", r.remainingBytes === 20 * MB && r.freedBytes === 20 * MB, JSON.stringify(r));

// the newest stays even when it alone is over the cap
d = mk();
put(d, "old.mcfx", 10, 3);
put(d, "big.mcfx", 50, 1);
r = await cleanupExports({ dir: d, maxAgeMs: 24 * H, maxBytes: 5 * MB, now });
check("the newest file stays even if it alone exceeds the cap", existsSync(join(d, "big.mcfx")) && !existsSync(join(d, "old.mcfx")), JSON.stringify(r));

// running exports are never touched, however old or big
d = mk();
put(d, "job1.mcfx", 20, 40);
put(d, "job1.mcfx-journal", 1, 40);
put(d, "job2.mcfx", 20, 40);
r = await cleanupExports({ dir: d, maxAgeMs: 6 * H, maxBytes: 1 * MB, runningJobIds: ["job1"], now });
check("files of a running export stay (also its side files)", existsSync(join(d, "job1.mcfx")) && existsSync(join(d, "job1.mcfx-journal")) && !existsSync(join(d, "job2.mcfx")), JSON.stringify(r));

// a leftover folder (old format) is removed too, and a missing folder is not an error
d = mk();
mkdirSync(join(d, "oldwork"));
writeFileSync(join(d, "oldwork", "x.jpg"), "x");
const t = new Date(now - 40 * H);
utimesSync(join(d, "oldwork"), t, t);
r = await cleanupExports({ dir: d, maxAgeMs: 6 * H, maxBytes: 1e12, now });
check("an old leftover folder is removed", !existsSync(join(d, "oldwork")), JSON.stringify(r));
r = await cleanupExports({ dir: join(d, "does-not-exist"), maxAgeMs: H, maxBytes: 1, now });
check("a missing folder is not an error", r.removed.length === 0);

console.log(failures ? `\n${failures} check(s) failed.` : "\nExport cleanup ok.");
process.exit(failures ? 1 : 0);
