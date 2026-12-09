// The PLAN builder — the user-facing, strongly-typed DSL. FULLY CHAINABLE: every method returns the
// next builder, so a whole plan is one expression, one step per line.
//
//   export default plan("easy-vm")
//     .guest("alpine-minimal")
//       .build()
//         .step(checkout({ repo: "me/proto" }))
//         .step(git.changed({ paths: ["**/*.proto"] }))           // -> outputs {changed}
//         .stepIf(git.changed.ref("changed"), buf.generate({...})) // run ONLY if protos changed
//       .smoke().step(boot({...}))
//     .preset("linux", ["alpine-minimal"]);
//
// The builder does NOT describe runners, DAG edges, or parallelism — the ENGINE derives those (build
// before smoke; each guest independent → parallel; a step consuming a ref depends on its producer).

import type { StepInstance, Condition } from "./step.ts";

export type Phase = "build" | "smoke";

/** One planned step with an optional runtime condition (`.stepIf`). */
export interface PlannedStep {
  step: StepInstance;
  when?: Condition;
}

export interface GuestSpec {
  name: string;
  os: string; // runner label for this guest (default ubuntu-latest)
  build: PlannedStep[];
  smoke: PlannedStep[];
}

function toPlanned(steps: StepInstance[]): PlannedStep[] {
  return steps.map((s) => ({ step: s }));
}

// Phase builder: you are inside a guest's `build` or `smoke`. `.step()`/`.stepIf()` add steps (chainable);
// `.smoke()` switches to smoke; `.guest()`/`.preset()` leave the guest.
export class PhaseBuilder {
  constructor(
    private readonly _plan: Plan,
    private readonly _guest: GuestSpec,
    private _phase: Phase,
  ) {}

  /** Add one or more steps to the current phase. Chainable. */
  step(...steps: StepInstance[]): this {
    this._guest[this._phase].push(...toPlanned(steps));
    return this;
  }

  /** Add steps that run ONLY when `cond` is true at runtime (e.g. `git.changed.ref("changed")`). */
  stepIf(cond: Condition, ...steps: StepInstance[]): this {
    for (const step of steps) this._guest[this._phase].push({ step, when: cond });
    return this;
  }

  /** Switch to the smoke phase (still inside this guest). */
  smoke(...steps: StepInstance[]): PhaseBuilder {
    this._phase = "smoke";
    if (steps.length) this._guest.smoke.push(...toPlanned(steps));
    return this;
  }

  /** Switch back to the build phase. */
  build(...steps: StepInstance[]): PhaseBuilder {
    this._phase = "build";
    if (steps.length) this._guest.build.push(...toPlanned(steps));
    return this;
  }

  guest(name: string, os = "ubuntu-latest"): GuestBuilder {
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

  guest(name: string, os = "ubuntu-latest"): GuestBuilder {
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

  guest(name: string, os = "ubuntu-latest"): GuestBuilder {
    if (this.guests.some((g) => g.name === name)) {
      throw new Error(`duplicate guest ${JSON.stringify(name)}`);
    }
    const g: GuestSpec = { name, os, build: [], smoke: [] };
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
