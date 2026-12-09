// The Step CONTRACT — identical for built-in plugins and user plugins. A plugin is ONE file:
//
//   export default defineStep({ type, inputs, outputs, effects?, requires?, run })
//
// `defineStep` returns a CALLABLE definition:  `oci.push({ src, ref })` mints a StepInstance (with the
// zod-validated, compile-time-typed inputs). Built-in steps (src/plugins/*.ts) use EXACTLY this shape;
// so does a user's `./steps/deploy.ts`. The engine treats them the same — there is no special-casing.

import type { ZodType } from "zod";
import type { Effect, EffectDecl } from "./effects.ts";
import type { StepContext } from "./context.ts";

// A Ref<T> is a typed placeholder for a value produced by an EARLIER step at runtime; the engine
// resolves it before running (and, by that dependency, orders steps).
const REF = Symbol.for("ghactrl.ref");
export type Ref<T> = { readonly [REF]: true; readonly step: string; readonly field: string; readonly __t?: T };
export function isRef(v: unknown): v is Ref<unknown> {
  return typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[REF] === true;
}

/** A minted step: a definition + concrete inputs. This is what a plan stores and the engine runs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface StepInstance<I = unknown> {
  readonly def: StepDef<any, any>;
  readonly type: string;
  readonly inputs: I;
}

/** A callable step definition. Calling it with inputs yields a StepInstance. */
export interface StepDef<I = unknown, O = unknown> {
  (inputs: I): StepInstance<I>;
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
  const def = ((inputs: I): StepInstance<I> => {
    const parsed = spec.inputs.parse(inputs) as I; // runtime validation, one source = the zod schema
    return { def, type: spec.type, inputs: parsed } as unknown as StepInstance<I>;
  }) as StepDef<I, O>;
  (def as { type: string }).type = spec.type;
  (def as { inputsSchema: ZodType<I> }).inputsSchema = spec.inputs;
  (def as { outputsSchema: ZodType<O> }).outputsSchema = spec.outputs;
  if (spec.effects) (def as { effects?: (i: I) => EffectDecl[] }).effects = spec.effects;
  if (spec.requires) (def as { requires?: string[] }).requires = spec.requires;
  (def as { run: (ctx: StepContext, i: I) => Promise<unknown> }).run = spec.run;
  return def;
}

export function makeRef<T>(step: string, field: string): Ref<T> {
  return { [REF]: true, step, field } as Ref<T>;
}
