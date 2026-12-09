// Runs every test/*.test.ts and aggregates exit codes.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith(".test.ts")).sort();
let rc = 0;
for (const f of files) {
  console.log(`\n=== ${f} ===`);
  const r = spawnSync("node", ["--import", "tsx", join(here, f)], { stdio: "inherit" });
  if (r.status !== 0) rc = 1;
}
process.exit(rc);
