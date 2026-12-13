// The full check suite, run once right before a pull request (see AGENTS.md,
// "Checks before every PR"). Fast checks first; stops at the first failure.
// The browser smoke test needs a throwaway instance: it runs only when
// SMOKE_FRONTEND_URL and SMOKE_BACKEND_URL are set, otherwise it is reported
// as NOT RUN (say so in the PR text).
//
//   npm run pre-pr
//   SMOKE_FRONTEND_URL=http://localhost:5301 SMOKE_BACKEND_URL=http://localhost:3101 npm run pre-pr
import { spawnSync } from "node:child_process";

const smoke = process.env.SMOKE_FRONTEND_URL && process.env.SMOKE_BACKEND_URL;
const steps = [
  ["lint", "npm run lint"],
  ["ui-rules", "npm run ui-rules --workspace web"],
  ["book-test", "npm run book-test --workspace server"],
  ["count-test", "COUNT_TEST_BOOKS=100 npm run count-test --workspace server"],
  ["roundtrip-test", "npm run roundtrip-test --workspace server"],
  ["routes-test", "npm run routes-test --workspace server"],
  ["export-cleanup-test", "npm run export-cleanup-test --workspace server"],
  ["ai-request-test", "npm run ai-request-test --workspace server"],
  ["build", "npm run build --workspace web"],
  ...(smoke ? [["smoke-test", "npm run smoke-test --workspace server"]] : []),
];

const rows = [];
for (const [name, cmd] of steps) {
  const t = Date.now();
  const r = spawnSync(cmd, { shell: true, stdio: "inherit" });
  const secs = Math.round((Date.now() - t) / 1000);
  rows.push(`${r.status === 0 ? "ok  " : "FAIL"} ${name.padEnd(11)} ${secs}s`);
  if (r.status !== 0) break;
}
if (!smoke) rows.push("NOT RUN smoke-test (set SMOKE_FRONTEND_URL and SMOKE_BACKEND_URL)");
console.log("\n" + rows.join("\n"));
process.exit(rows.some((r) => r.startsWith("FAIL")) ? 1 : 0);
