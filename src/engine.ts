// The ENGINE: validate a Plan, print a dry-run, or execute it — deriving order and parallelism itself.
// Steps run sequentially within a phase; a `Ref` input is resolved from the outputs of the step that
// produced it (which also orders them), and `.stepIf(cond)` skips a step when its condition is false.

import type { Plan, Phase, GuestSpec, PlannedStep } from "./plan.ts";
import type { StepInstance, Ref, Condition } from "./step.ts";
import { isRef } from "./step.ts";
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

// Conditions carry a private symbol; re-declare the shape we check (kept in sync with step.ts).
const COND = Symbol.for("ghactrl.cond");

function declsOf(s: StepInstance): EffectDecl[] {
  const fx = s.def.effects;
  if (!fx) return [];
  try {
    return fx(s.inputs);
  } catch {
    return [];
  }
}

/** Static validation: effect conflicts (same oci tag / port / artifact / branch produced twice). */
export function validate(p: Plan): Problem[] {
  const problems: Problem[] = [];
  for (const g of p.guests) {
    for (const phase of ["build", "smoke"] as Phase[]) {
      const seen = new Map<string, string>();
      for (const ps of g[phase]) {
        for (const d of declsOf(ps.step)) {
          const k = effectKey(d);
          if (!k) continue;
          if (seen.has(k)) {
            problems.push({ guest: g.name, phase, step: ps.step.type, message: `effect conflict: ${describeEffect(d)} already produced above` });
          } else {
            seen.set(k, ps.step.type);
          }
        }
      }
    }
  }
  return problems;
}

function condLabel(c: Condition | undefined): string {
  if (c === undefined) return "";
  if (typeof c === "boolean") return c ? "" : "  [never]";
  if (isRef(c)) return `  [if ${c.field}]`;
  const cc = c as Record<symbol, unknown>;
  if (cc[COND]) {
    const k = (c as { kind: string }).kind;
    if (k === "not") return `  [if not …]`;
    if (k === "equals") return `  [if … == value]`;
  }
  return "  [if …]";
}

/** Dry-run report: what this plan WOULD do, with no runners. */
export function printPlan(p: Plan, out = process.stdout): void {
  out.write(`\nplan ${p.name}\n`);
  for (const g of p.guests) {
    out.write(`  guest ${g.name}  (${g.os})\n`);
    for (const phase of ["build", "smoke"] as Phase[]) {
      if (g[phase].length === 0) continue;
      out.write(`    ${phase}:\n`);
      for (const ps of g[phase]) {
        out.write(`      • ${ps.step.type}${condLabel(ps.when)}\n`);
        for (const d of declsOf(ps.step)) out.write(`          ↳ ${describeEffect(d)}\n`);
      }
    }
  }
  if (Object.keys(p.presets).length) out.write(`  presets: ${Object.keys(p.presets).join(", ")}\n`);
  out.write("\n");
}

export interface StepRun {
  outputs?: unknown;
  effects?: { kind: string }[];
}

export interface Backend {
  /** Run ONE step with RESOLVED inputs. Returns its outputs/effects (or throws on failure). */
  runStep(guest: GuestSpec, phase: Phase, step: StepInstance, resolvedInputs: unknown, ctx: StepContext): Promise<StepRun | void>;
}

export interface RunSummary {
  ok: boolean;
  effects: { guest: string; phase: Phase; step: string; effect: string }[];
  skipped: { guest: string; phase: Phase; step: string }[];
}

/** Deep-resolve Refs inside a step's inputs against the per-guest output store. */
function resolveInputs(value: unknown, outputs: Map<string, unknown>): unknown {
  if (isRef(value)) {
    if (!outputs.has(value.step)) throw new Error(`ref to unproduced step ${value.step}.${value.field}`);
    const out = outputs.get(value.step) as Record<string, unknown> | undefined;
    return out ? out[value.field] : undefined;
  }
  if (Array.isArray(value)) return value.map((v) => resolveInputs(v, outputs));
  if (value && typeof value === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) o[k] = resolveInputs(v, outputs);
    return o;
  }
  return value;
}

/** Is a condition true given the outputs so far? */
function evalCondition(c: Condition | undefined, outputs: Map<string, unknown>): boolean {
  if (c === undefined) return true;
  if (typeof c === "boolean") return c;
  if (isRef(c)) {
    const v = resolveInputs(c, outputs);
    return Boolean(v);
  }
  const cc = c as Record<symbol, unknown>;
  if (cc[COND]) {
    const kind = (c as { kind: string }).kind;
    if (kind === "equals") {
      const e = c as { ref: Ref<unknown>; value: unknown };
      return resolveInputs(e.ref, outputs) === e.value;
    }
    if (kind === "not") {
      const e = c as { inner: Condition };
      return !evalCondition(e.inner, outputs);
    }
  }
  return false;
}

/** Execute a plan: guests in parallel, steps in order within a guest's build→smoke. */
export async function execute(p: Plan, backend: Backend, opts: { targets?: string[]; log?: StepLogger } = {}): Promise<RunSummary> {
  const rootLog = opts.log ?? makeLogger("");
  const guests = opts.targets ? p.guests.filter((g) => opts.targets!.includes(g.name)) : p.guests;
  const effects: RunSummary["effects"] = [];
  const skipped: RunSummary["skipped"] = [];
  let ok = true;

  await Promise.all(
    guests.map(async (g) => {
      const outputs = new Map<string, unknown>(); // stepId -> its outputs
      for (const phase of ["build", "smoke"] as Phase[]) {
        if (g[phase].length === 0) continue;
        rootLog.step(`${g.name} ▸ ${phase}`);
        const stepLog = makeLogger("    ");
        for (const ps of g[phase] as PlannedStep[]) {
          const ctx = makeDryContext(stepLog);
          if (!evalCondition(ps.when, outputs)) {
            stepLog.line(`⤼ ${ps.step.type} (condition false, skipped)`);
            skipped.push({ guest: g.name, phase, step: ps.step.type });
            continue;
          }
          try {
            const resolved = resolveInputs(ps.step.inputs, outputs);
            const res = await backend.runStep(g, phase, ps.step, resolved, ctx);
            if (res?.outputs !== undefined) outputs.set(ps.step.id, res.outputs);
            for (const e of (res?.effects ?? [])) effects.push({ guest: g.name, phase, step: ps.step.type, effect: e.kind });
          } catch (err) {
            ok = false;
            stepLog.line(`✗ ${ps.step.type}: ${(err as Error).message}`);
          }
        }
      }
    }),
  );
  return { ok, effects, skipped };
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
