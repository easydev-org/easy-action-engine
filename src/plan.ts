// The PLAN builder — the user-facing, strongly-typed DSL.
//
//   export default plan("easy-vm")
//     .guest("alpine-minimal")
//       .build(disk({distro:"alpine"}), oci.push(...))
//       .smoke(boot({...}))
//     .guest("nixos-minimal").build(...).smoke(...)
//
// The builder collects guests, each with a `build` and `smoke` phase (each a list of steps). It does
// NOT describe runners, DAG edges, or parallelism — the ENGINE derives those (build before smoke; each
// guest independent → parallel).

import type { StepInstance } from "./step.ts";

export type Phase = "build" | "smoke";

export interface GuestSpec {
  name: string;
  build: StepInstance[];
  smoke: StepInstance[];
}

export class Plan {
  readonly name: string;
  readonly guests: GuestSpec[] = [];
  private _current: GuestSpec | null = null;

  constructor(name: string) {
    this.name = name;
  }

  guest(name: string): this {
    if (this.guests.some((g) => g.name === name)) {
      throw new Error(`duplicate guest ${JSON.stringify(name)}`);
    }
    const g: GuestSpec = { name, build: [], smoke: [] };
    this.guests.push(g);
    this._current = g;
    return this;
  }

  build(...steps: StepInstance[]): this {
    if (!this._current) throw new Error("call .guest(name) before .build(...)");
    this._current.build.push(...steps);
    return this;
  }

  smoke(...steps: StepInstance[]): this {
    if (!this._current) throw new Error("call .guest(name) before .smoke(...)");
    this._current.smoke.push(...steps);
    return this;
  }

  /** A named subset of guests to run together. */
  presets: Record<string, string[]> = {};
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
