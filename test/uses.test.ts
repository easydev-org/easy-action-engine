// E2E for `uses()`: reuse a step DEFINED IN ANOTHER REPO (easydev-org/eae-example-steps@v1) — the
// equivalent of a GitHub Action's `uses: owner/repo@ref`. Runs the fetched step through the backend and
// checks its output. Needs network + the engine resolvable as a package (both true on a CI runner where
// this repo is installed as a dependency; locally the repo self-links node_modules/easy-action-engine).
import { test, summary } from "./harness.ts";
import { uses, usesStep, parseUse } from "../src/index.ts";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pure parse checks (no network).
{
  const u = parseUse("o/r@v1");
  if (u.owner !== "o" || u.repo !== "r" || u.ref !== "v1" || u.path !== "action.ts") {
    process.stderr.write(`FAIL parseUse default: ${JSON.stringify(u)}\n`);
    process.exit(1);
  }
  const v = parseUse("o/r@v2:sub/x.ts");
  if (v.ref !== "v2" || v.path !== "sub/x.ts") {
    process.stderr.write(`FAIL parseUse path: ${JSON.stringify(v)}\n`);
    process.exit(1);
  }
  process.stdout.write("\x1b[32mPASS\x1b[0m  parseUse parses owner/repo@ref[:path]\n");
}

const SPEC = "easydev-org/eae-example-steps@v1:steps/greet.ts";

// Loads the step DEFINED IN ANOTHER REPO.
const def = await uses(SPEC);
if (def.type !== "example.greet") {
  process.stderr.write(`FAIL uses(): expected type example.greet, got ${def.type}\n`);
  process.exit(1);
}
process.stdout.write(`\x1b[32mPASS\x1b[0m  uses() fetched + imported ${SPEC} (type ${def.type})\n`);

// Run it through the backend with inputs; assert the greeting + the file it writes.
const out = join(mkdtempSync(join(tmpdir(), "eae-uses-")), "greet.txt");
await test("uses() step runs and produces outputs", def, { who: "repo-A", outFile: out }, (o: any) => {
  if (!String(o?.greeting).includes("repo-A")) throw new Error(`bad greeting: ${JSON.stringify(o)}`);
  if (!readFileSync(out, "utf8").includes("repo-A")) throw new Error("file not written");
});

// usesStep() convenience returns a callable instance.
const inst = await usesStep(SPEC, { who: "convenience" });
if (inst.type !== "example.greet") {
  process.stderr.write(`FAIL usesStep(): wrong instance type ${inst.type}\n`);
  process.exit(1);
}
process.stdout.write("\x1b[32mPASS\x1b[0m  usesStep() returns a callable StepInstance\n");

process.exit(summary());
