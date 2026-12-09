#!/usr/bin/env node
// easy-action-engine — the CLI that loads a plan file (ci.ts) and validates / prints / runs it.
//
//   easy-action-engine check  ci.ts            static validation (effect conflicts, empty phases)
//   easy-action-engine plan   ci.ts            dry-run: print what WOULD run (no runners)
//   easy-action-engine run    ci.ts [--targets a,b]   execute (via orchd REST — wired next)
//
// The plan file is `export default <Plan>`.

import { pathToFileURL } from "node:url";
import path from "node:path";
import { validate, printPlan, execute } from "../src/engine.ts";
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
const targets = targetsArg ? targetsArg.split(",").map((s) => s.trim()) : undefined;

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
  // Real execution is wired to orchd REST in the backend; for now run in dry mode so the shape is
  // visible without a runner. (The REST backend lands next.)
  const backend = {
    async runStep(_g: string, _ph: string, s: { type: string }, _i: unknown, ctx: { log: { line: (m: string) => void } }) {
      ctx.log.line(`(no backend wired yet) ${s.type}`);
      return { effects: [] };
    },
  };
  const sum = await execute(p, backend as never, targets ? { targets } : {});
  console.log(sum.ok ? "\nok" : "\nFAILED");
  process.exit(sum.ok ? 0 : 1);
}

console.error(`unknown command ${cmd}`);
process.exit(2);
