// The Step CONTRACT — identical for built-in plugins and user plugins. A plugin is ONE file:
//
//   export default defineStep({ type, inputs, outputs, effects?, requires?, run })
//
// `defineStep` returns a CALLABLE definition: `oci.push({ src, ref })` mints a StepInstance (zod-validated,
// compile-time-typed inputs). Built-in steps (src/plugins/*.ts) use EXACTLY this shape; so does a
// user's `./steps/x.ts`. The engine treats them the same — no special-casing.

import type { ZodType } from "zod";
import type { Effect, EffectDecl } from "./effects.ts";
import type { StepContext } from "./context.ts";

// A Ref<T> is a typed placeholder for a value produced by an EARLIER step at runtime. The engine
// resolves refs before running a step (and, from that dependency, orders steps). You get one with
// `instance.ref("field")`.
const REF = Symbol.for("ghactrl.ref");
export type Ref<T> = { readonly [REF]: true; readonly step: string; readonly field: string; readonly __t?: T };
export function isRef(v: unknown): v is Ref<unknown> {
  return typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[REF] === true;
}

// A condition evaluated by the ENGINE at runtime (before a step runs). A `Ref<boolean>` or literal
// boolean is accepted; `equals(ref, v)` and `not(cond)` compose. "proto changed → run buf" is:
//   const ch = git.changed({ paths: ["**/*.proto"] });
//   ...step(ch).stepIf(ch.ref("changed"), buf.generate({...}))
export type Condition =
  | boolean
  | Ref<boolean>
  | { readonly [COND]: true; readonly kind: "equals"; ref: Ref<unknown>; value: unknown }
  | { readonly [COND]: true; readonly kind: "not"; inner: Condition };
const COND = Symbol.for("ghactrl.cond");

export function truthy(ref: Ref<unknown>): Condition {
  return ref as unknown as Condition;
}
export function equals(ref: Ref<unknown>, value: unknown): Condition {
  return { [COND]: true, kind: "equals", ref, value };
}
export function not(inner: Condition): Condition {
  return { [COND]: true, kind: "not", inner };
}

let SEQ = 0;

/** A minted step: a definition + concrete inputs + a unique id (for refs/outputs). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface StepInstance<I = unknown, O = unknown> {
  readonly def: StepDef<any, any>;
  readonly type: string;
  readonly inputs: I;
  readonly id: string;
  /** A typed ref to one output FIELD of this step, usable as a later step's input or in a condition. */
  ref<K extends keyof O>(field: K): Ref<O[K]>;
}

/** A callable step definition. Calling it with inputs yields a StepInstance. */
export interface StepDef<I = unknown, O = unknown> {
  (inputs: I): StepInstance<I, O>;
  readonly type: string;
  readonly inputsSchema: ZodType<I>;
  readonly outputsSchema: ZodType<O>;
  readonly effects?: (i: I) => EffectDecl[];
  readonly requires?: string[];
  readonly run: (ctx: StepContext, i: I) => Promise<O | { outputs: O; effects: Effect[] }>;
}

export function defineStep<I, O>(spec: {
  type: string;
  inputs: ZodType<I>;
  outputs: ZodType<O>;
  effects?: (i: I) => EffectDecl[];
  requires?: string[];
  run: (ctx: StepContext, i: I) => Promise<O | { outputs: O; effects: Effect[] }>;
}): StepDef<I, O> {
  const def = ((inputs: I): StepInstance<I, O> => {
    const parsed = spec.inputs.parse(inputs) as I; // runtime validation, one source = the zod schema
    const id = `${spec.type}#${++SEQ}`;
    const inst: StepInstance<I, O> = {
      def: def as unknown as StepDef<I, O>,
      type: spec.type,
      inputs: parsed,
      id,
      ref: <K extends keyof O>(field: K) => ({ [REF]: true, step: id, field: String(field) }) as Ref<O[K]>,
    };
    return inst;
  }) as StepDef<I, O>;
  (def as { type: string }).type = spec.type;
  (def as { inputsSchema: ZodType<I> }).inputsSchema = spec.inputs;
  (def as { outputsSchema: ZodType<O> }).outputsSchema = spec.outputs;
  if (spec.effects) (def as { effects?: (i: I) => EffectDecl[] }).effects = spec.effects;
  if (spec.requires) (def as { requires?: string[] }).requires = spec.requires;
  (def as { run: (ctx: StepContext, i: I) => Promise<unknown> }).run = spec.run;
  return def;
}
