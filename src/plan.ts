// The PLAN builder — the user-facing, strongly-typed DSL. FULLY CHAINABLE: every method returns the
// next builder, so a whole plan is one expression, one step per line.
//
//   // A "detect" task produces {changed, files}; later TASKS run only when relevant files changed.
//   const ch = git.changed({ paths: ["api/**/*.proto"] });      // reference its outputs
//   export default plan("proto")
//     .guest("detect").build().step(checkout({...})).step(ch)
//     .guest("gen-api").when(ch.ref("changed"))                  // whole TASK gated by a condition
//        .build().step(buf.generate({...})).step(git.commit({...})).step(pr.open({...}))
//   .preset("all", ["detect", "gen-api"]);
//
// Conditions live on the TASK (guest), not on individual steps: a step is just an ordered unit of work
// on a runner; "should this whole task run?" is a task-level decision, which also maps cleanly onto a
// separate runner (a skipped task spends no runner at all).

import type { StepInstance, Condition } from "./step.ts";

export type Phase = "build" | "smoke";

export interface GuestSpec {
  name: string;
  os: string; // runner label (ubuntu-26.04 or ubuntu-26.04-arm; default ubuntu-26.04)
  build: StepInstance[];
  smoke: StepInstance[];
  /** Run this task N times in PARALLEL (each on its own runner) — flakiness/matrix checks. */
  repeat?: number;
  /** Paths on the runner to pull back to the orchestrator when this task ends (small files). */
  download?: string[];
  /** TASK-level condition: the WHOLE guest runs only when this holds at runtime. It may reference
   *  another guest's step output (e.g. a `git.changed` result); the engine then orders this guest
   *  AFTER the producer. A false condition skips the entire task (no runner is spent on it). */
  when?: Condition;
  /** Explicit task-level dependencies: run THIS guest only after these named guests finish (DAG ordering
   *  independent of Refs). A false/failed dependency skips this guest (no runner). */
  after?: string[];
}

// Phase builder: inside a guest's `build` or `smoke`. `.step()` adds a step (chainable); `.smoke()`
// switches phase; `.guest()`/`.preset()` leave the guest.
export class PhaseBuilder {
  constructor(
    private readonly _plan: Plan,
    private readonly _guest: GuestSpec,
    private _phase: Phase,
  ) {}

  /** Add one or more steps to the current phase. Chainable. */
  step(...steps: StepInstance[]): this {
    this._guest[this._phase].push(...steps);
    return this;
  }

  /** Switch to the smoke phase (still inside this guest). */
  smoke(...steps: StepInstance[]): PhaseBuilder {
    this._phase = "smoke";
    if (steps.length) this._guest.smoke.push(...steps);
    return this;
  }

  /** Switch back to the build phase. */
  build(...steps: StepInstance[]): PhaseBuilder {
    this._phase = "build";
    if (steps.length) this._guest.build.push(...steps);
    return this;
  }

  /** Set the TASK-level condition (equivalent to `.guest(name).when(cond)`; here for convenience). */
  when(cond: Condition): this {
    this._guest.when = cond;
    return this;
  }

  /** Run this task only after these named tasks finish (explicit DAG edge, not via a Ref). */
  after(...tasks: string[]): this {
    this._guest.after = [...(this._guest.after ?? []), ...tasks];
    return this;
  }

  guest(name: string, os = "ubuntu-26.04"): GuestBuilder {
    return this._plan.guest(name, os);
  }

  preset(name: string, guests: string[]): Plan {
    return this._plan.preset(name, guests);
  }
}

export class GuestBuilder {
  constructor(
    private readonly _plan: Plan,
    private readonly _guest: GuestSpec,
  ) {}

  /** Run this ENTIRE task only when `cond` holds at runtime. `cond` may reference another task's step
   *  output (e.g. `changed.ref("changed")` or `includes(changed.ref("files"), "api/x.proto")`); the
   *  engine adds a cross-task dependency so this task runs after the producer. A false condition
   *  skips the task entirely — no runner is spawned for it. */
  when(cond: Condition): this {
    this._guest.when = cond;
    return this;
  }

  /** Run this task N times in parallel (each its own runner). `ok` requires ALL copies. */
  repeat(n: number): this {
    this._guest.repeat = Math.max(1, Math.floor(n));
    return this;
  }

  /** Run THIS task only after these named tasks finish (explicit DAG edge, independent of Refs). */
  after(...tasks: string[]): this {
    this._guest.after = [...(this._guest.after ?? []), ...tasks];
    return this;
  }

  /** Pull these runner paths back to the orchestrator (e.g. "./out/report.xml") after the task. */
  download(...paths: string[]): this {
    this._guest.download = [...(this._guest.download ?? []), ...paths];
    return this;
  }

  build(...steps: StepInstance[]): PhaseBuilder {
    const pb = new PhaseBuilder(this._plan, this._guest, "build");
    if (steps.length) pb.step(...steps);
    return pb;
  }

  smoke(...steps: StepInstance[]): PhaseBuilder {
    const pb = new PhaseBuilder(this._plan, this._guest, "smoke");
    if (steps.length) pb.step(...steps);
    return pb;
  }

  guest(name: string, os = "ubuntu-26.04"): GuestBuilder {
    return this._plan.guest(name, os);
  }

  preset(name: string, guests: string[]): Plan {
    return this._plan.preset(name, guests);
  }
}

export class Plan {
  readonly name: string;
  readonly guests: GuestSpec[] = [];
  presets: Record<string, string[]> = {};

  constructor(name: string) {
    this.name = name;
  }

  guest(name: string, os = "ubuntu-26.04"): GuestBuilder {
    if (this.guests.some((g) => g.name === name)) {
      throw new Error(`duplicate guest ${JSON.stringify(name)}`);
    }
    const g: GuestSpec = { name, os, build: [], smoke: [] };
    // Build only for Linux (ubuntu-26.04 / ubuntu-26.04-arm). A non-Linux label would place steps that
    // declare platforms:["linux"] onto an unsupported OS; reject it at plan build time.
    const want = os.toLowerCase();
    if (!(want.startsWith("ubuntu") || want.startsWith("linux"))) {
      throw new Error(`guest ${JSON.stringify(name)}: only Linux runners are supported (got ${os}); steps are Linux-only`);
    }
    this.guests.push(g);
    return new GuestBuilder(this, g);
  }

  preset(name: string, guests: string[]): this {
    for (const g of guests) {
      if (!this.guests.some((x) => x.name === g)) throw new Error(`preset ${name}: unknown guest ${g}`);
    }
    this.presets[name] = guests;
    return this;
  }
}

export function plan(name: string): Plan {
  return new Plan(name);
}
