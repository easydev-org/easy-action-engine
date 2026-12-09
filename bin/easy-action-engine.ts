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
import { validate, printPlan, execute } from "../src/engine.ts";
import { OrchdBackend } from "../src/backend/orchd.ts";
import { readTree } from "../src/upload.ts";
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
  // Ship the plan's folder (builder scripts, plugins, data) to each child so `sh` steps find their files.
  const planDir = path.dirname(path.resolve(file));
  const upload = process.env.EAE_NO_UPLOAD ? undefined : await readTree(planDir);
  const backend = new OrchdBackend({
    control,
    ...(process.env.EAE_RUNNER ? { spawnTarget: process.env.EAE_RUNNER } : {}),
    ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
    ...(upload ? { upload } : {}),
    reuse: process.env.EAE_REUSE === "1" || process.env.EAE_REUSE === "true",
    debug: process.env.GHA_DEBUG === "1" || process.env.GHA_DEBUG === "true",
  });
  try {
    const sum = await execute(p, backend, targets ? { targets } : {});
    if (sum.effects.length) {
      console.log("\neffects this run:");
      for (const e of sum.effects) console.log(`  ${e.guest}/${e.phase}/${e.step}: ${e.effect}`);
    }
    console.log(sum.ok ? "\nok" : "\nFAILED");
    process.exitCode = sum.ok ? 0 : 1;
  } finally {
    await backend.finishAll();
  }
}

console.error(`unknown command ${cmd}`);
process.exit(2);
