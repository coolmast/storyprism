// Does the server keep answering while a book export runs? A readiness probe
// with a 1 s timeout takes the pod out of service when /healthz stalls, and the
// editor then shows "Request failed (503)" mid-export.
//
// Manual check against a throwaway instance (see docs/local-testing.md); it
// needs a story with real photos, so it is not part of pre-pr:
//   node server/scripts/export-health-probe.mjs http://localhost:3101 <storyId>
// Prints the slowest /healthz answer during the export. Keep it well below 1000 ms.
const [base = "http://localhost:3101", storyId] = process.argv.slice(2);
if (!storyId) throw new Error("usage: export-health-probe.mjs <backendUrl> <storyId>");

let max = 0;
let over1s = 0;
let probes = 0;
let running = true;
const probe = (async () => {
  while (running) {
    const t = performance.now();
    await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
    const ms = performance.now() - t;
    probes++;
    max = Math.max(max, ms);
    if (ms > 1000) over1s++;
    await new Promise((r) => setTimeout(r, 100));
  }
})();

const started = await fetch(`${base}/api/stories/${storyId}/book-export`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
const { jobId } = await started.json();
const t0 = Date.now();
let job;
do {
  await new Promise((r) => setTimeout(r, 1000));
  job = await (await fetch(`${base}/api/book-exports/${jobId}`)).json();
} while (job.status === "running" && Date.now() - t0 < 600000);
running = false;
await probe;
console.log(JSON.stringify({ status: job.status, photos: job.total, seconds: Math.round((Date.now() - t0) / 1000), probes, slowestHealthzMs: Math.round(max), answersOver1s: over1s, error: job.error }));
process.exit(job.status === "done" && over1s === 0 ? 0 : 1);
