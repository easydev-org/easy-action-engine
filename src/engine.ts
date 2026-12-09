// The ENGINE: validate a Plan, print a dry-run, or execute it — deriving order and parallelism itself.
//
// CONDITIONS LIVE ON TASKS (guests), not on steps. A step is an ordered unit of work on a runner; "does
// this whole task run?" is a task-level question, and a skipped task spawns no runner at all. A task's
// `when` may reference another task's step output (`git.changed` → `{changed, files}`); the engine adds
// a cross-task dependency and runs the dependent task AFTER the producer. Inside a task, steps run in
// order (build → smoke) and a `Ref` input is resolved from the producing step's outputs.

import type { Plan, Phase, GuestSpec } from "./plan.ts";
import type { StepInstance, Ref, Condition } from "./step.ts";
import { isRef, collectRefs } from "./step.ts";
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
      for (const s of g[phase]) {
        for (const d of declsOf(s)) {
          const k = effectKey(d);
          if (!k) continue;
          if (seen.has(k)) {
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

function condLabel(c: Condition | undefined): string {
  if (c === undefined) return "";
  if (typeof c === "boolean") return c ? "" : "  [never]";
  if (isRef(c)) return `  [if ${c.field}]`;
  const cc = c as Record<symbol, unknown>;
  if (cc[COND]) {
    const k = (c as { kind: string }).kind;
    if (k === "includes") return `  [if … includes ${(c as { needle: string }).needle}]`;
    if (k === "equals") return `  [if … == value]`;
    if (k === "not") return `  [if not …]`;
  }
  return "  [if …]";
}

/** Dry-run report: what this plan WOULD do, with no runners. */
export function printPlan(p: Plan, out = process.stdout): void {
  out.write(`\nplan ${p.name}\n`);
  for (const g of p.guests) {
    out.write(`  task ${g.name}  (${g.os})${condLabel(g.when)}\n`);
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

export interface StepRun {
  outputs?: unknown;
  effects?: { kind: string }[];
}

export interface Backend {
  runStep(guest: GuestSpec, phase: Phase, step: StepInstance, resolvedInputs: unknown, ctx: StepContext): Promise<StepRun | void>;
}

export interface RunSummary {
  ok: boolean;
  effects: { guest: string; phase: Phase; step: string; effect: string }[];
  skipped: { guest: string; phase: Phase; step: string }[];
  skippedTasks: string[];
}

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

function evalCondition(c: Condition | undefined, outputs: Map<string, unknown>): boolean {
  if (c === undefined) return true;
  if (typeof c === "boolean") return c;
  if (isRef(c)) return Boolean(resolveInputs(c, outputs));
  const cc = c as Record<symbol, unknown>;
  if (cc[COND]) {
    const kind = (c as { kind: string }).kind;
    if (kind === "equals") {
      const e = c as { ref: Ref<unknown>; value: unknown };
      return resolveInputs(e.ref, outputs) === e.value;
    }
    if (kind === "includes") {
      const e = c as { ref: Ref<unknown>; needle: string };
      const v = resolveInputs(e.ref, outputs);
      if (Array.isArray(v)) return v.map(String).includes(e.needle);
      return typeof v === "string" && v.includes(e.needle);
    }
    if (kind === "not") return !evalCondition((c as { inner: Condition }).inner, outputs);
  }
  return false;
}

function guestOfStep(guests: GuestSpec[], stepId: string): string | undefined {
  for (const g of guests) {
    for (const phase of ["build", "smoke"] as Phase[]) {
      for (const s of g[phase]) if (s.id === stepId) return g.name;
    }
  }
  return undefined;
}

/** Cross-task deps: any task whose step it references (in inputs, or in its task `when`). */
function guestDeps(g: GuestSpec, guests: GuestSpec[]): Set<string> {
  const refIds = new Set<string>();
  for (const phase of ["build", "smoke"] as Phase[]) {
    for (const s of g[phase]) collectRefs(s.inputs, refIds);
  }
  if (g.when) collectRefs(g.when, refIds);
  const deps = new Set<string>();
  for (const id of refIds) {
    const owner = guestOfStep(guests, id);
    if (owner && owner !== g.name) deps.add(owner);
  }
  return deps;
}

/** Execute: tasks form a DAG (parallel when independent, ordered by cross-task Refs). Within a task,
 *  steps run in order; a task whose `when` is false is skipped without spawning a runner. */
export async function execute(p: Plan, backend: Backend, opts: { targets?: string[]; log?: StepLogger } = {}): Promise<RunSummary> {
  const rootLog = opts.log ?? makeLogger("");
  const guests = opts.targets ? p.guests.filter((g) => opts.targets!.includes(g.name)) : p.guests;
  const effects: RunSummary["effects"] = [];
  const skipped: RunSummary["skipped"] = [];
  const skippedTasks: string[] = [];
  const outputs = new Map<string, unknown>();
  const done = new Map<string, boolean>();
  let ok = true;

  async function runGuest(g: GuestSpec): Promise<void> {
    if (!evalCondition(g.when, outputs)) {
      rootLog.step(`task ${g.name} — condition false, skipped`);
      skippedTasks.push(g.name);
      done.set(g.name, true);
      return;
    }
    let guestOk = true;
    for (const phase of ["build", "smoke"] as Phase[]) {
      if (g[phase].length === 0) continue;
      rootLog.step(`task ${g.name} ▸ ${phase}`);
      const stepLog = makeLogger("    ");
      for (const s of g[phase]) {
        const ctx = makeDryContext(stepLog);
        try {
          const resolved = resolveInputs(s.inputs, outputs);
          const res = await backend.runStep(g, phase, s, resolved, ctx);
          if (res?.outputs !== undefined) outputs.set(s.id, res.outputs);
          for (const e of res?.effects ?? []) effects.push({ guest: g.name, phase, step: s.type, effect: e.kind });
        } catch (err) {
          guestOk = false;
          ok = false;
          stepLog.line(`✗ ${s.type}: ${(err as Error).message}`);
        }
      }
    }
    done.set(g.name, guestOk);
  }

  const pending = new Set(guests.map((g) => g.name));
  const running = new Map<string, Promise<void>>();
  const byName = new Map(guests.map((g) => [g.name, g]));
  while (pending.size || running.size) {
    for (const name of [...pending]) {
      const g = byName.get(name)!;
      if ([...guestDeps(g, guests)].every((d) => done.has(d))) {
        pending.delete(name);
        running.set(name, runGuest(g).finally(() => running.delete(name)));
      }
    }
    if (running.size === 0) {
      for (const name of [...pending]) {
        pending.delete(name);
        await runGuest(byName.get(name)!);
      }
      break;
    }
    await Promise.race(running.values());
  }
  return { ok, effects, skipped, skippedTasks };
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
