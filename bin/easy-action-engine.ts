#!/usr/bin/env node
// easy-action-engine — the CLI that loads a plan file (ci.ts) and validates / prints / runs it.
//
//   easy-action-engine check  ci.ts            static validation (effect conflicts, empty phases)
//   easy-action-engine plan   ci.ts            dry-run: print what WOULD run (no runners)
//   easy-action-engine run    ci.ts [--targets a,b]   execute on real runners (needs GHA_CONTROL: the
//                                                     orchd control URL, set for you under orchestrate.yml)
//
// The plan file is `export default <Plan>`.

import { pathToFileURL } from "node:url";
import path from "node:path";
import { validate, printPlan } from "../src/engine.ts";
import { runIfOrchestrated } from "../src/run.ts";
import type { Plan } from "../src/plan.ts";

async function loadPlan(file: string): Promise<Plan> {
  const abs = path.resolve(file);
  const mod = await import(pathToFileURL(abs).href);
  const p = mod.default ?? mod.plan;
  if (!p || typeof p !== "object" || !Array.isArray((p as Plan).guests)) {
    throw new Error(`${file}: must \`export default plan(...)\``);
  }
  return p as Plan;
}

const [, , cmd, file, ...rest] = process.argv;
const targetsArg = rest.find((a) => a.startsWith("--targets="))?.split("=")[1];
// --targets=… wins; else GHA_TARGETS (the orchestrate workflow's `targets` input); "all" = everything.
const rawTargets = targetsArg ?? process.env.GHA_TARGETS ?? "";
const targets =
  rawTargets && rawTargets.trim() && rawTargets.trim() !== "all"
    ? rawTargets.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

if (!cmd || !file) {
  console.error("usage: easy-action-engine <check|plan|run> ci.ts [--targets=a,b]");
  process.exit(2);
}

const p = await loadPlan(file);

if (cmd === "plan") {
  printPlan(p);
  process.exit(0);
}

if (cmd === "check") {
  const problems = validate(p);
  if (problems.length === 0) {
    console.log(`✓ ${p.name}: ${p.guests.length} guest(s) — no static problems`);
    process.exit(0);
  }
  for (const pr of problems) console.error(`✗ ${pr.guest}/${pr.phase}/${pr.step}: ${pr.message}`);
  process.exit(1);
}

if (cmd === "run") {
  const control = process.env.GHA_CONTROL;
  if (!control) {
    console.error("run needs GHA_CONTROL (the orchd control URL). Under orchestrate.yml it is set for you;\n" +
      "locally, start orchd first (see ghactrl) or use `plan`/`check` which need no runner.");
    process.exit(2);
  }
  const planDir = path.dirname(path.resolve(file));
  const ok = await runIfOrchestrated(p, { srcDir: planDir, ...(targets ? { targets } : {}) });
  process.exitCode = ok ? 0 : 1;
}

console.error(`unknown command ${cmd}`);
process.exit(2);
