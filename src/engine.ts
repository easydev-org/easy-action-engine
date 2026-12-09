// The ENGINE: validate a Plan, print a dry-run, or execute it — deriving order and parallelism itself.
// A step instance carries its definition and its zod-validated inputs, so static validation can read
// the DECLARED effects directly (no guessing).

import type { Plan, Phase, GuestSpec } from "./plan.ts";
import type { StepInstance } from "./step.ts";
import { effectKey, describeEffect } from "./effects.ts";
import type { EffectDecl } from "./effects.ts";
import type { StepContext } from "./context.ts";
import type { StepLogger } from "./log.ts";
import { makeLogger } from "./logger.ts";

export interface Problem {
  guest: string;
  phase: Phase;
  step: string;
  message: string;
}

function declsOf(s: StepInstance): EffectDecl[] {
  const fx = s.def.effects;
  if (!fx) return [];
  try {
    return fx(s.inputs);
  } catch {
    return [];
  }
}

/** Static validation: effect conflicts (same oci tag / port / artifact produced twice in a phase). */
export function validate(p: Plan): Problem[] {
  const problems: Problem[] = [];
  for (const g of p.guests) {
    for (const phase of ["build", "smoke"] as Phase[]) {
      const seen = new Map<string, string>();
      for (const s of g[phase]) {
        for (const d of declsOf(s)) {
          const k = effectKey(d);
          if (!k) continue;
          const prev = seen.get(k);
          if (prev !== undefined) {
            problems.push({ guest: g.name, phase, step: s.type, message: `effect conflict: ${describeEffect(d)} already produced above` });
          } else {
            seen.set(k, s.type);
          }
        }
      }
    }
  }
  return problems;
}

/** Dry-run report: what this plan WOULD do, with no runners. */
export function printPlan(p: Plan, out = process.stdout): void {
  out.write(`\nplan ${p.name}\n`);
  for (const g of p.guests) {
    out.write(`  guest ${g.name}\n`);
    for (const phase of ["build", "smoke"] as Phase[]) {
      if (g[phase].length === 0) continue;
      out.write(`    ${phase}:\n`);
      for (const s of g[phase]) {
        out.write(`      • ${s.type}\n`);
        for (const d of declsOf(s)) out.write(`          ↳ ${describeEffect(d)}\n`);
      }
    }
  }
  if (Object.keys(p.presets).length) out.write(`  presets: ${Object.keys(p.presets).join(", ")}\n`);
  out.write("\n");
}

export interface Backend {
  runStep(guest: GuestSpec, phase: Phase, step: StepInstance, ctx: StepContext): Promise<unknown>;
}

export interface RunSummary {
  ok: boolean;
  effects: { guest: string; phase: Phase; step: string; effect: string }[];
}

/** Execute a plan: guests in parallel, build then smoke within a guest. The backend places steps on
 *  runners (orchd REST); a dry-run backend just reports. */
export async function execute(p: Plan, backend: Backend, opts: { targets?: string[]; log?: StepLogger } = {}): Promise<RunSummary> {
  const rootLog = opts.log ?? makeLogger("");
  const guests = opts.targets ? p.guests.filter((g) => opts.targets!.includes(g.name)) : p.guests;
  const effects: RunSummary["effects"] = [];
  let ok = true;

  await Promise.all(
    guests.map(async (g) => {
      for (const phase of ["build", "smoke"] as Phase[]) {
        if (g[phase].length === 0) continue;
        rootLog.step(`${g.name} ▸ ${phase}`);
        const stepLog = makeLogger("    ");
        for (const s of g[phase]) {
          const ctx = makeDryContext(stepLog);
          try {
            const res = await backend.runStep(g, phase, s, ctx);
            const effs = (res as { effects?: { kind: string }[] } | undefined)?.effects ?? [];
            for (const e of effs) effects.push({ guest: g.name, phase, step: s.type, effect: e.kind });
          } catch (err) {
            ok = false;
            stepLog.line(`✗ ${s.type}: ${(err as Error).message}`);
          }
        }
      }
    }),
  );
  return { ok, effects };
}

function makeDryContext(log: StepLogger): StepContext {
  const noop = async () => {
    throw new Error("no backend: dry context");
  };
  return {
    log,
    dryRun: true,
    work: ".",
    runner: { os: "linux", arch: "amd64", caps: {} },
    sh: async () => ({ code: 0, stdout: async () => "" }),
    fs: { read: async () => Buffer.alloc(0), write: noop, exists: async () => false, list: async () => [] },
    oci: { push: noop as never, pull: noop as never },
    artifact: { put: noop as never, get: noop as never },
    secret: () => "",
  };
}
