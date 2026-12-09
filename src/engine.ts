// The ENGINE: validate a Plan, print a dry-run, or execute it — deriving order and parallelism itself.
import { spawnSync } from "node:child_process";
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
import type { StepContext, RunnerFacts } from "./context.ts";
import type { StepLogger } from "./log.ts";
import { makeLogger } from "./logger.ts";

export interface Problem {
  guest: string;
  phase: Phase;
  step: string;
  message: string;
}

const COND = Symbol.for("ghactrl.cond");

/** The platform a guest's runner label implies. We only build for Linux (ubuntu-*), but the mapping
 *  keeps the door open for a future macos/windows label without touching every step. */
export function platformOf(label: string): "linux" | "macos" | "windows" | undefined {
  const l = label.toLowerCase();
  if (l.startsWith("ubuntu") || l.startsWith("linux")) return "linux";
  if (l.startsWith("macos") || l.startsWith("darwin")) return "macos";
  if (l.startsWith("windows") || l.startsWith("win")) return "windows";
  return undefined;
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

/** Static validation: effect conflicts (same oci tag / port / artifact / branch produced twice). */
export function validate(p: Plan): Problem[] {
  const problems: Problem[] = [];
  const names = new Set(p.guests.map((g) => g.name));
  for (const g of p.guests) {
    // `after` must reference existing tasks (a typo would silently drop an edge).
    for (const a of g.after ?? []) {
      if (!names.has(a)) problems.push({ guest: g.name, phase: "build", step: "(after)", message: `after refers to unknown task ${JSON.stringify(a)}` });
    }
    const plat = platformOf(g.os);
    for (const phase of ["build", "smoke"] as Phase[]) {
      for (const s of g[phase]) {
        const w = s.def.platforms ?? ["linux"];
        if (plat && !w.includes(plat)) {
          problems.push({
            guest: g.name,
            phase,
            step: s.type,
            message: `step ${s.type} runs only on ${w.join("/")}, but task ${g.name} is ${g.os} (${plat})`,
          });
        }
      }
    }
  }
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
    if (k === "changed") return `  [if changed: ${(c as { paths: string[] }).paths.join(" ")}]`;
    if (k === "equals") {
      const e = c as { ref: Ref<unknown>; value: unknown };
      if (e.value === true) return `  [if ${e.ref.field}]`;
      return `  [if ${e.ref.field} == ${JSON.stringify(e.value)}]`;
    }
    if (k === "not") return `  [if not …]`;
  }
  return "  [if …]";
}

/** Dry-run report: what this plan WOULD do, with no runners. */
export function printPlan(p: Plan, out = process.stdout): void {
  out.write(`\nplan ${p.name}\n`);
  for (const g of p.guests) {
    const extra: string[] = [];
    if (g.repeat && g.repeat > 1) extra.push(`x${g.repeat}`);
    if (g.download?.length) extra.push(`↓${g.download.join(",")}`);
    if (g.after?.length) extra.push(`after ${g.after.join(",")}`);
    out.write(`  task ${g.name}  (${g.os})${extra.length ? " " + extra.join(" ") : ""}${condLabel(g.when)}\n`);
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
  /** Pre-flight: probe the target's capabilities for this task (spawns/reuses a runner as needed).
   *  The engine uses this BEFORE running steps to SKIP a task whose required caps (kvm, docker, …) are
   *  missing — a "condition not met", not a failure. Optional: a backend that cannot probe omits it. */
  probeCaps?(guest: GuestSpec): Promise<RunnerFacts>;
  /** Optional: pull a task's declared `download` paths back after it finishes. Returns local paths. */
  afterTask?(guest: GuestSpec): Promise<string[]>;
  /** Optional: a task finished (ok or not). The backend decides to finish, release to the idle pool,
   *  or (debug) keep a FAILED runner alive+idle for inspection. */
  taskDone?(guest: GuestSpec, ok: boolean): Promise<void>;
}

export interface RunSummary {
  ok: boolean;
  effects: { guest: string; phase: Phase; step: string; effect: string }[];
  skipped: { guest: string; phase: Phase; step: string }[];
  skippedTasks: string[];
  /** Tasks that failed because a capability probe could not complete (runner never ready / infra), as
   *  opposed to `skippedTasks` where the capability was genuinely absent. */
  failedTasks: string[];
  downloads: string[];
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

async function evalCondition(c: Condition | undefined, outputs: Map<string, unknown>): Promise<boolean> {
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
    if (kind === "changed") {
      const e = c as { paths: string[]; base?: string; since?: string };
      return gitPathsChanged(e.paths, e.base, e.since);
    }
    if (kind === "not") return !(await evalCondition((c as { inner: Condition }).inner, outputs));
  }
  return false;
}

/** Local git check in the orchestrator's working tree: did any path change since the EVENT? Read-only,
 *  no runner. Picks ONE diff range by GITHUB_EVENT_NAME unless base/since is given. */
function gitPathsChanged(paths: string[], base?: string, since?: string): boolean {

  const run = (cmd: string) => {
    const r = spawnSync("bash", ["-lc", cmd], { encoding: "utf8" });
    return { out: (r.stdout ?? "").trim(), ok: r.status === 0 };
  };
  const spec = paths.map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(" ");
  const env = process.env;
  const ev = env.GITHUB_EVENT_NAME ?? "";

  // Resolve the diff RANGE (from..to). `from` empty means "the root commit".
  let from = "";
  let to = "HEAD";
  if (since) {
    from = since;
  } else if (base) {
    // PR-style: diff against the merge base of the base ref and HEAD.
    const mb = run(`git merge-base origin/${base} HEAD 2>/dev/null || git merge-base ${base} HEAD 2>/dev/null`);
    from = mb.ok && mb.out ? mb.out : base;
  } else if (ev === "pull_request" || ev === "pull_request_target") {
    const b = env.GITHUB_BASE_REF || "main";
    const mb = run(`git merge-base origin/${b} HEAD 2>/dev/null || git merge-base ${b} HEAD 2>/dev/null`);
    from = mb.ok && mb.out ? mb.out : `origin/${b}`;
  } else if (ev === "push") {
    const before = env.GITHUB_EVENT_BEFORE;
    if (before && !/^0+$/.test(before)) {
      from = before; // exact pushed range
    } else {
      // new branch or unknown before: compare to parent of HEAD
      const p = run("git rev-parse HEAD^ 2>/dev/null");
      from = p.ok && p.out ? p.out : "";
    }
    to = env.GITHUB_SHA || "HEAD";
  } else if (ev === "create" || ev === "workflow_dispatch" || ev === "") {
    // manual / new branch: HEAD^..HEAD, or root..HEAD if first commit
    const p = run("git rev-parse HEAD^ 2>/dev/null");
    from = p.ok && p.out ? p.out : "";
  }

  // Build the diff command; handle the root-commit case and a possibly-missing `from`.
  let range: string;
  if (from) {
    range = `${from}..${to}`;
  } else {
    range = `--root ${to}`; // diff the root commit against nothing
  }
  let { out, ok } = run(`git diff --name-only ${range} -- ${spec} 2>/dev/null`);
  if (!ok) {
    // Fallback: shallow clone may lack `from`; compare the working tree + staged + untracked instead.
    const a = run(`git diff --name-only -- ${spec} 2>/dev/null || true`).out;
    const b = run(`git diff --cached --name-only -- ${spec} 2>/dev/null || true`).out;
    const c = run(`git ls-files --others --exclude-standard -- ${spec} 2>/dev/null || true`).out;
    out = [a, b, c].filter(Boolean).join("\n");
  }
  return out.length > 0;
}

function guestOfStep(guests: GuestSpec[], stepId: string): string | undefined {
  for (const g of guests) {
    for (const phase of ["build", "smoke"] as Phase[]) {
      for (const s of g[phase]) if (s.id === stepId) return g.name;
    }
  }
  return undefined;
}

/** Cross-task deps: any task whose step it references (in inputs, or in its task `when`), plus explicit
 *  `after(...)` edges. */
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
  for (const a of g.after ?? []) if (a !== g.name) deps.add(a);
  // Only keep deps that are actually IN this run (a smoke-only preset selects only `X-smoke`, not
  // `X-prepare`; the prepare is assumed already done, so it must not block or be awaited).
  const present = new Set(guests.map((x) => x.name));
  for (const d of [...deps]) if (!present.has(d)) deps.delete(d);
  return deps;
}

/** Execute: tasks form a DAG (parallel when independent, ordered by cross-task Refs). Within a task,
 *  steps run in order; a task whose `when` is false is skipped without spawning a runner. */
export async function execute(
  p: Plan,
  backend: Backend,
  opts: { targets?: string[]; log?: StepLogger; maxConcurrent?: number } = {},
): Promise<RunSummary> {
  const rootLog = opts.log ?? makeLogger("");
  // CONCURRENCY CAP: never spawn more than this many child runners at once (GitHub runner quota is small;
  // a 79-guest plan that spawns all at once queues them and they never become ready). Env EAE_MAX_RUNNERS,
  // else opts.maxConcurrent, else 0 = unlimited.
  const envMax = Number(process.env.EAE_MAX_RUNNERS ?? "");
  const maxConcurrent = opts.maxConcurrent ?? (Number.isFinite(envMax) && envMax > 0 ? envMax : 0);
  const guests = opts.targets ? p.guests.filter((g) => opts.targets!.includes(g.name)) : p.guests;
  const effects: RunSummary["effects"] = [];
  const skipped: RunSummary["skipped"] = [];
  const skippedTasks: string[] = [];
  const failedTasks: string[] = [];
  // A run where every task was skipped (nothing actually ran) must not report ok — that is a false green.
  let anyRan = false;
  const downloads: string[] = [];
  const outputs = new Map<string, unknown>();
  const done = new Map<string, boolean>();
  let ok = true;

  async function runGuest(g: GuestSpec, copy = 1): Promise<boolean> {
    const gname = copy > 1 ? `${g.name}#${copy}` : g.name;
    if (!(await evalCondition(g.when, outputs))) {
      rootLog.step(`task ${g.name} — condition false, skipped`);
      skippedTasks.push(g.name);
      done.set(g.name, true);
      return true;
    }
    // CAPABILITY PRE-CHECK (engine layer): if the target lacks a cap the task's steps require (kvm, docker,
    // python, …), the whole task is "condition not met" and is SKIPPED — no step runs, not a failure.
    // This is the same idea as probing for python/node: a task that cannot possibly run is skipped.
    // BUT: a probe that FAILS (runner never became ready, fetch failed, quota) is a transient INFRA
    // condition, NOT "capability absent" — that must FAIL the task, never silently skip it (false green).
    if (backend.probeCaps) {
      const need = new Set<string>();
      for (const phase of ["build", "smoke"] as Phase[]) {
        for (const s of g[phase]) for (const r of s.def.requires ?? []) need.add(r);
      }
      if (need.size) {
        let facts: RunnerFacts;
        try {
          facts = await backend.probeCaps(g);
        } catch (e) {
          rootLog.step(`task ${g.name} — capability probe FAILED: ${(e as Error).message}; task failed`);
          failedTasks.push(g.name);
          done.set(g.name, false);
          ok = false;
          return false;
        }
        const missing = [...need].filter((r) => facts.caps[r] === false);
        if (missing.length) {
          rootLog.step(`task ${g.name} — condition not met: runner lacks ${missing.join(", ")}; skipped`);
          skippedTasks.push(g.name);
          done.set(g.name, true);
          return true;
        }
      }
    }
    anyRan = true;
    let guestOk = true;
    // A shallow clone with a distinct name so the backend gives THIS copy its own runner.
    const gc: GuestSpec = { ...g, name: gname };
    const plat = platformOf(g.os);
    for (const phase of ["build", "smoke"] as Phase[]) {
      if (gc[phase].length === 0) continue;
      // Fail fast: a step that declares only some platforms must not run on another OS task.
      for (const s of gc[phase]) {
        const w = s.def.platforms ?? ["linux"];
        if (plat && !w.includes(plat)) {
          guestOk = false;
          rootLog.step(`task ${gname} ▸ ${phase} — step ${s.type} is ${w.join("/")}-only, task is ${g.os}`);
          break;
        }
      }
      if (!guestOk) break;
      rootLog.step(`task ${gname} ▸ ${phase}`);
      const stepLog = makeLogger("    ");
      for (const s of gc[phase]) {
        const ctx = makeDryContext(stepLog);
        const resolved = resolveInputs(s.inputs, outputs);
        const tries = (s.def.retries ?? 0) + 1;
        let attempt = 0;
        for (;;) {
          attempt++;
          try {
            const res = await runWithTimeout(backend.runStep(gc, phase, s, resolved, ctx), s.def.timeoutSec);
            if (res?.outputs !== undefined) outputs.set(s.id, res.outputs);
            for (const e of res?.effects ?? []) effects.push({ guest: gname, phase, step: s.type, effect: e.kind });
            break;
          } catch (err) {
            if (attempt < tries) {
              stepLog.line(`↻ ${s.type} failed (attempt ${attempt}/${tries}): ${(err as Error).message}; retrying`);
              await sleep(Math.min(2000 * attempt, 10000));
              continue;
            }
            guestOk = false;
            ok = false;
            stepLog.line(`✗ ${s.type}: ${(err as Error).message}`);
            break;
          }
        }
      }
    }
    if (guestOk && gc.download?.length && backend.afterTask) {
      try {
        for (const p of await backend.afterTask(gc)) downloads.push(p);
      } catch (e) {
        rootLog.step(`task ${g.name} — download failed: ${(e as Error).message}`);
      }
    }
    if (backend.taskDone) {
      try {
        await backend.taskDone(gc, guestOk);
      } catch (e) {
        rootLog.step(`task ${gname} — taskDone: ${(e as Error).message}`);
      }
    }
    done.set(g.name, guestOk);
    return guestOk;
  }

  const pending = new Set(guests.map((g) => g.name));
  const running = new Map<string, Promise<unknown>>();
  const byName = new Map(guests.map((g) => [g.name, g]));
  // Live count of child runners currently in flight (repeat copies count individually) for the cap.
  let inFlight = 0;
  const launch = (name: string, g: GuestSpec): void => {
    const copies = Math.max(1, g.repeat ?? 1);
    inFlight += copies;
    if (copies === 1) {
      running.set(
        name,
        runGuest(g).finally(() => {
          inFlight -= 1;
          running.delete(name);
        }),
      );
    } else {
      const p = Promise.all(Array.from({ length: copies }, (_, i) => runGuest(g, i + 1))).then((rs) => {
        if (rs.some((r) => !r)) ok = false;
      });
      running.set(
        name,
        p.finally(() => {
          inFlight -= copies;
          running.delete(name);
        }),
      );
    }
  };

  while (pending.size || running.size) {
    // Launch every ready guest whose deps are satisfied, up to the concurrency cap.
    for (const name of [...pending]) {
      if (maxConcurrent > 0 && inFlight >= maxConcurrent) break;
      const g = byName.get(name)!;
      if (![...guestDeps(g, guests)].every((d) => done.has(d))) continue;
      pending.delete(name);
      // Skip if an explicit `after` dependency finished but did NOT succeed (mirrors `needs` semantics:
      // a failed prerequisite skips the dependent task instead of running it).
      const failedDep = (g.after ?? []).some((d) => done.get(d) === false);
      if (failedDep) {
        rootLog.step(`task ${g.name} — skipped: a dependency (${(g.after ?? []).filter((d) => done.get(d) === false).join(", ")}) failed`);
        skippedTasks.push(g.name);
        done.set(g.name, false);
        continue;
      }
      launch(name, g);
    }
    if (running.size === 0) {
      // No runnable head (a cycle or an unreachable dep): force the remaining ones in a serial wave so
      // the run terminates instead of hanging. Respect the cap per launch.
      for (const name of [...pending]) {
        pending.delete(name);
        while (maxConcurrent > 0 && inFlight >= maxConcurrent) await Promise.race(running.values());
        await runGuest(byName.get(name)!);
      }
      break;
    }
    await Promise.race(running.values());
  }
  // FALSE-GREEN GUARD: if every selected task was skipped (and none actually ran), the run is NOT ok —
  // nothing ran. A genuine all-skip (all `when` false, or an all-capability-missing selection) is still a
  // real condition, but a workflow that "succeeds" while doing nothing is exactly the bug being guarded.
  // We only fail when nothing ran AND at least one task was skipped (not an empty selection).
  if (!anyRan && guests.length > 0 && skippedTasks.length > 0) {
    rootLog.step(`all ${guests.length} task(s) were skipped — nothing ran; treating as FAILED (not a green run)`);
    ok = false;
  }
  return { ok, effects, skipped, skippedTasks, failedTasks, downloads };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Await a promise, rejecting if it takes longer than `secs` (secs<=0/undefined = no cap). */
function runWithTimeout<T>(p: Promise<T>, secs: number | undefined): Promise<T> {
  if (!secs || secs <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${secs}s`)), secs * 1000);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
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
