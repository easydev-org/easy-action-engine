// The PLAN builder — the user-facing, strongly-typed DSL. FULLY CHAINABLE: every method returns the
// next builder, so a whole plan is one expression, one step per line.
//
//   export default plan("easy-vm")
//     .guest("alpine-minimal")
//       .build()
//         .step(disk({ distro: "alpine" }))
//         .step(oci.push({ src: "evm/alpine.raw.zst", ref: "ghcr.io/me/vm:alpine-disk" }))
//       .smoke()
//         .step(boot({ kernel: "microvm-bzImage", append: "...", assert: ["vda"] }))
//     .guest("nixos-minimal").build().step(...).smoke().step(...)
//     .preset("linux", ["alpine-minimal", "nixos-minimal"]);
//
// The builder does NOT describe runners, DAG edges, or parallelism — the ENGINE derives those (build
// before smoke; each guest independent → parallel). `.build(...)`/`.smoke(...)` still accept steps
// inline (array form) as a shorthand for `.build().step(a).step(b)`.

import type { StepInstance } from "./step.ts";

export type Phase = "build" | "smoke";

export interface GuestSpec {
  name: string;
  os: string; // runner label for this guest (default ubuntu-latest)
  build: StepInstance[];
  smoke: StepInstance[];
}

// Phase builder: you are inside a guest's `build` or `smoke`. `.step()` adds a step (chainable);
// `.smoke()` switches to smoke; `.guest()`/`.preset()` leave the guest.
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

  /** Switch back to the build phase (rare; lets you interleave). */
  build(...steps: StepInstance[]): PhaseBuilder {
    this._phase = "build";
    if (steps.length) this._guest.build.push(...steps);
    return this;
  }

  /** Start another guest (leaves this one). */
  guest(name: string, os = "ubuntu-latest"): GuestBuilder {
    return this._plan.guest(name, os);
  }

  /** Define a preset (leaves this guest). */
  preset(name: string, guests: string[]): Plan {
    return this._plan.preset(name, guests);
  }
}

// Guest builder: you have named a guest but not chosen a phase. `.build()`/`.smoke()` open a phase.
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
