// Runs every test/*.test.ts and aggregates exit codes. Refuses to run off a GitHub Actions runner:
// the step e2e suite executes real steps, so it must never run on a developer machine.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error(
    "\n\x1b[31mREFUSING TO RUN E2E ON THIS HOST\x1b[0m — the step suite runs ONLY on a GitHub Actions\n" +
      "runner (GITHUB_ACTIONS=true). Nothing was executed. Use CI: push, pull-request, or `gh workflow run ci.yml`.\n",
  );
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith(".test.ts")).sort();
let rc = 0;
for (const f of files) {
  console.log(`\n=== ${f} ===`);
  const r = spawnSync("node", ["--import", "tsx", join(here, f)], { stdio: "inherit" });
  if (r.status !== 0) rc = 1;
}
process.exit(rc);
