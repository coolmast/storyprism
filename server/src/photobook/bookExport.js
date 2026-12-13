import { randomUUID } from "node:crypto";
import { log, shortId } from "../log.js";
import { logPlan } from "./planLog.js";
import { mkdir, rm } from "node:fs/promises";
import { planBook } from "./bookPlanner.js";
import { vendorOf } from "./products.js";
import { getStrings } from "../i18n.js";
import { runSaalExport } from "./saalExport.js";
import { runCeweExport } from "./ceweExport.js";
import { EXPORT_DIR } from "./exportShared.js";
import { cleanupExports } from "./exportCleanup.js";

// Photobook export jobs: plan the book once, then hand it to the vendor's
// project writer (Saal .sswprm, CEWE .mcfx) picked by the chosen product.

const RUNNERS = { saal: runSaalExport, cewe: runCeweExport };
const jobs = new Map();

export function getBookJob(id) {
  return jobs.get(id) || null;
}

// How long finished exports stay downloadable, and how much room they may take
// together (the data volume is small; see README). Both can be set per instance.
const KEEP_HOURS = Number(process.env.STORYPRISM_EXPORT_KEEP_HOURS) || 6;
const MAX_BYTES = (Number(process.env.STORYPRISM_EXPORT_MAX_GB) || 4) * 1024 ** 3;

export async function cleanupOldExports() {
  const running = [...jobs.values()].filter((j) => j.status === "running").map((j) => j.id);
  const { removed, freedBytes, remainingBytes } = await cleanupExports({
    dir: EXPORT_DIR,
    maxAgeMs: KEEP_HOURS * 3600 * 1000,
    maxBytes: MAX_BYTES,
    runningJobIds: running,
  });
  if (removed.length) {
    // A job whose file is gone can no longer be downloaded or polled.
    for (const [id, job] of jobs) if (job.status !== "running" && removed.some((n) => n.startsWith(`${id}.`))) jobs.delete(id);
    log.info("export-cleanup", { removed: removed.length, freedMB: Math.round(freedBytes / 1048576), remainingMB: Math.round(remainingBytes / 1048576) });
  }
}

// Also without new exports: a leftover must not sit there until the next one.
cleanupOldExports().catch((err) => log.warn("export-cleanup-failed", { err }));
setInterval(() => cleanupOldExports().catch((err) => log.warn("export-cleanup-failed", { err })), 3600 * 1000).unref();

async function runExport(job, story) {
  await mkdir(EXPORT_DIR, { recursive: true });
  await cleanupOldExports();
  const plan = planBook(story, { strings: getStrings(story.contentLanguage) });
  logPlan(plan, story, "export");
  if (plan.overflow) {
    throw new Error(
      `The book needs ${plan.contentPages} pages; the largest page count known for ${plan.product.label} is ${plan.numPages}. Condense some spreads or remove photos.`
    );
  }
  await RUNNERS[vendorOf(plan.product)](job, story, plan);
  job.numPages = plan.numPages;
  job.stage = "done";
  job.status = "done";
}

export function startBookExport(story) {
  const job = {
    id: randomUUID(),
    storyId: story.id,
    status: "running",
    stage: "planning",
    done: 0,
    total: 0,
    startedAt: Date.now(),
  };
  jobs.set(job.id, job);
  runExport(job, story).catch((err) => {
    log.error("book-export-failed", { job: job.id, story: shortId(story.id), err });
    job.status = "error";
    job.error = err.message;
    // A failed export's half-written file is of no use to anyone.
    rm(`${EXPORT_DIR}/${job.id}.mcfx`, { force: true }).catch(() => {});
    rm(`${EXPORT_DIR}/${job.id}.sswprm`, { force: true }).catch(() => {});
  });
  return job;
}
