// Self-running a plan. A `ci.ts` under orchestrate.yml is executed as `tsx ci.ts`; that only IMPORTs the
// module, so the plan must DRIVE itself. This is the equivalent of Python's `ci.py` calling `main()`:
//
//   export default plan("x")...;
//   runIfOrchestrated();   // at the END of ci.ts — runs only when GHA_CONTROL is set (real orchd)
//
// Locally / under `check`/`plan`, GHA_CONTROL is absent, so this is a no-op and the module just exports.
import { validate, execute } from "./engine.ts";
import { OrchdBackend } from "./backend/orchd.ts";
import { LocalBackend } from "./backend/local.ts";
import type { Plan } from "./plan.ts";
import { readTree } from "./upload.ts";
import path from "node:path";

export interface RunOptions {
  /** Which guests to run (default: all / GHA_TARGETS). */
  targets?: string[];
  /** Folder to ship to each child (default: cwd). */
  srcDir?: string;
  /** Control URL (default: GHA_CONTROL). Absent => not orchestrated => no-op. */
  control?: string;
  /** Runner label override (default EAE_RUNNER / ubuntu-26.04). */
  runner?: string;
}

/** Run a plan through orchd IF we are under an orchestrator run (GHA_CONTROL set). Never throws out of a
 *  non-orchestrated context (so importing ci.ts during check/plan is safe). Returns ok, or undefined if
 *  it was a no-op. Sets process.exitCode on failure so the orchestrator sees the real result. */
export async function runIfOrchestrated(plan: Plan, opts: RunOptions = {}): Promise<boolean | undefined> {
  const control = opts.control ?? process.env.GHA_CONTROL ?? "";
  if (!control) return undefined;

  const problems = validate(plan);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p.guest}/${p.phase}/${p.step}: ${p.message}`);
    process.exitCode = 1;
    return false;
  }

  // Resolve targets: a name can be a guest OR a preset. "all"/empty = the `all` preset if it exists,
  // else every guest. This makes `targets: all` run the curated set (e.g. checks+e2e), NOT the opt-in
  // publish guest.
  const raw = opts.targets ? opts.targets.join(",") : (process.env.GHA_TARGETS ?? "");
  const names = raw && raw.trim() ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const resolveNames = (ns: string[]): string[] | undefined => {
    if (!ns.length) return undefined;
    const out = new Set<string>();
    for (const n of ns) {
      if (n === "all") {
        const preset = plan.presets["all"];
        if (preset) for (const g of preset) out.add(g);
        else for (const g of plan.guests) out.add(g.name);
      } else if (plan.presets[n]) {
        for (const g of plan.presets[n]!) out.add(g);
      } else {
        out.add(n); // a guest name
      }
    }
    return [...out];
  };
  const targets = resolveNames(names);

  const srcDir = path.resolve(opts.srcDir ?? process.env.EAE_SRC ?? process.cwd());
  const upload = process.env.EAE_NO_UPLOAD ? undefined : await readTree(srcDir);
  const backend = new OrchdBackend({
    control,
    // How long to wait for a child runner to connect. Slow/queued hosted labels (Windows, new Apple) can
    // take >5 min; default 20 min, override with EAE_READY_SEC.
    readyTimeoutSec: Number(process.env.EAE_READY_SEC || "") || 1200,
    ...(opts.runner || process.env.EAE_RUNNER ? { spawnTarget: opts.runner ?? process.env.EAE_RUNNER! } : {}),
    ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
    ...(upload ? { upload } : {}),
    reuse: process.env.EAE_REUSE === "1" || process.env.EAE_REUSE === "true",
    debug: process.env.GHA_DEBUG === "1" || process.env.GHA_DEBUG === "true",
  });
  try {
    const sum = await execute(plan, backend, targets ? { targets } : {});
    reportSummary(sum);
    if (!sum.ok) process.exitCode = 1;
    return sum.ok;
  } finally {
    await backend.finishAll();
  }
}

/** Print the run summary: effects, skipped tasks, probe-failed tasks, and the verdict. */
function reportSummary(sum: import("./engine.ts").RunSummary): void {
  if (sum.effects.length) {
    console.log("\neffects this run:");
    for (const e of sum.effects) console.log(`  ${e.guest}/${e.phase}/${e.step}: ${e.effect}`);
  }
  if (sum.skippedTasks.length) console.log(`\nskipped tasks: ${sum.skippedTasks.join(", ")}`);
  if (sum.failedTasks?.length) console.log(`\nprobe-failed tasks (runner never ready): ${sum.failedTasks.join(", ")}`);
  console.log(sum.ok ? "\nok" : "\nFAILED");
}


/**
 * Run a plan ON THE CURRENT MACHINE (the runner the workflow itself runs on), not by spawning children.
 * This is how a "resident" workflow works: `tsx ci.ts` on this runner executes the steps here in place —
 * including a foreground step (e.g. `run.resident`) that stays alive and is driven externally. No orchd,
 * no child runners. Use it for console/orch-fanout style workflows that ARE the runner.
 */
export async function runLocal(plan: Plan, opts: { targets?: string[]; log?: import("./log.ts").StepLogger } = {}): Promise<boolean> {
  const problems = validate(plan);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p.guest}/${p.phase}/${p.step}: ${p.message}`);
    process.exitCode = 1;
    return false;
  }
  const raw = opts.targets ? opts.targets.join(",") : (process.env.GHA_TARGETS ?? "");
  const names = raw && raw.trim() ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const resolved = resolveTargets(plan, names);
  const backend = new LocalBackend(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {});
  const sum = await execute(plan, backend, resolved ? { targets: resolved } : {});
  reportSummary(sum);
  if (!sum.ok) process.exitCode = 1;
  return sum.ok;
}

/** Resolve a list of target names (guest OR preset; "all" = the `all` preset if present, else every guest). */
function resolveTargets(plan: Plan, names: string[]): string[] | undefined {
  if (!names.length) return undefined;
  const out = new Set<string>();
  for (const n of names) {
    if (n === "all") {
      const preset = plan.presets["all"];
      if (preset) for (const g of preset) out.add(g);
      else for (const g of plan.guests) out.add(g.name);
    } else if (plan.presets[n]) for (const g of plan.presets[n]!) out.add(g);
    else out.add(n);
  }
  return [...out];
}

/**
 * Run a plan where it is EXECUTED: if GHA_CONTROL is set we are a child-driving orchestrator (runIfOrchestrated
 * semantics); otherwise we run ON THIS RUNNER (runLocal). This is the one entry a `ci.ts` needs: under
 * gha-runner orchestrate it drives children; under a plain `runs-on:` workflow it runs here. No-op under
 * check/plan (neither env is set — we still avoid running when only importing).
 */
export async function runPlan(plan: Plan, opts: RunOptions & { local?: boolean } = {}): Promise<boolean | undefined> {
  if (opts.control ?? process.env.GHA_CONTROL) return runIfOrchestrated(plan, opts);
  if (opts.local || process.env.EAE_LOCAL === "1") return runLocal(plan, opts);
  return undefined; // imported for check/plan only
}
