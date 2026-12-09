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

/** The OS a step may run on. Most steps are Linux-only by design (bash/apt/docker/systemd…), so
 *  `["linux"]` is the DEFAULT; a step opts into more only if it genuinely supports them. */
export type Platform = "linux" | "macos" | "windows";

// A Ref<T> is a typed placeholder for a value produced by an EARLIER step at runtime. The engine
// resolves refs before running a step (and, from that dependency, orders steps). You get one with
// `instance.ref("field")`.
const REF = Symbol.for("ghactrl.ref");
export type Ref<T> = { readonly [REF]: true; readonly step: string; readonly field: string; readonly __t?: T };
export function isRef(v: unknown): v is Ref<unknown> {
  return typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[REF] === true;
}

// A condition evaluated by the ENGINE at runtime (before a step or a whole Task runs). A
// `Ref<boolean>`/literal, plus combinators: equals(ref,v), not(c), includes(ref, needle).
export type Condition =
  | boolean
  | Ref<boolean>
  | { readonly [COND]: true; readonly kind: "equals"; ref: Ref<unknown>; value: unknown }
  | { readonly [COND]: true; readonly kind: "includes"; ref: Ref<unknown>; needle: string }
  | { readonly [COND]: true; readonly kind: "changed"; paths: string[]; base?: string; since?: string }
  | { readonly [COND]: true; readonly kind: "not"; inner: Condition };
const COND = Symbol.for("ghactrl.cond");

/** Condition machinery is read by the engine; export the symbol so both agree. */
export const CONDITION = COND;

/** LOCAL predicate: did any of `paths` change? Evaluated by the ENGINE in the orchestrator's working
 *  tree (where the repo is checked out) - NO runner, NO detect task. `changed(["api/proto/**"])`
 *  in a `.when(...)` gates the whole task on the proto diff. */
/** LOCAL predicate: did any of `paths` change "since the event that triggered this run"?
 *  Evaluated by the ENGINE in the orchestrator's working tree - NO runner, NO detect task. The diff
 *  range is chosen by the GitHub event (override with `base`/`since`):
 *    push              -> GITHUB_EVENT_BEFORE..GITHUB_SHA (or HEAD^..HEAD)
 *    pull_request      -> merge-base(origin/base, HEAD)..HEAD
 *    tag               -> previous tag..HEAD
 *    workflow_dispatch -> HEAD^..HEAD (or `since`)
 *  `changed(["api/proto/**"])` in `.when(...)` gates the whole task on that diff. */
export function changed(
  paths: string[] = ["**/*.proto"],
  opts: { base?: string; since?: string } = {},
): Condition {
  return {
    [COND]: true,
    kind: "changed",
    paths,
    ...(opts.base !== undefined ? { base: opts.base } : {}),
    ...(opts.since !== undefined ? { since: opts.since } : {}),
  };
}

export function truthy(ref: Ref<unknown>): Condition {
  return ref as unknown as Condition;
}
export function equals(ref: Ref<unknown>, value: unknown): Condition {
  return { [COND]: true, kind: "equals", ref, value };
}
/** True when the ref (a string or string[]) CONTAINS `needle` (substring or exact array element). */
export function includes(ref: Ref<unknown>, needle: string): Condition {
  return { [COND]: true, kind: "includes", ref, needle };
}
export function not(inner: Condition): Condition {
  return { [COND]: true, kind: "not", inner };
}

/** Collect every step id referenced by a value (inputs or a Condition), for dependency ordering. */
export function collectRefs(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (isRef(value)) {
    into.add(value.step);
    return into;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectRefs(v, into);
    return into;
  }
  if (value && typeof value === "object") {
    const cc = value as Record<symbol, unknown>;
    if (cc[COND]) {
      const c = value as { kind: string; ref?: Ref<unknown>; inner?: Condition };
      if (c.ref) collectRefs(c.ref, into);
      if (c.inner) collectRefs(c.inner, into);
      return into;
    }
    for (const v of Object.values(value)) collectRefs(v, into);
  }
  return into;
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
  /** Condition: this step's BOOLEAN field is true (e.g. `ch.isTrue("changed")`). Field is keyof-checked. */
  isTrue<K extends Extract<keyof O, string>>(field: O[K] extends boolean ? K : never): Condition;
  /** Condition: this step's array/string field CONTAINS `needle`
   *  (e.g. `ch.contains("files", "api/user.proto")`). Field is keyof-checked. */
  contains<K extends Extract<keyof O, string>>(field: O[K] extends readonly unknown[] | string ? K : never, needle: string): Condition;
}

/** A callable step definition. Calling it with inputs yields a StepInstance. */
export interface StepDef<I = unknown, O = unknown> {
  (inputs: I): StepInstance<I, O>;
  readonly type: string;
  readonly inputsSchema: ZodType<I>;
  readonly outputsSchema: ZodType<O>;
  readonly effects?: (i: I) => EffectDecl[];
  readonly requires?: string[];
  /** OSes this step can run on. Default ["linux"] — we build for Linux (ubuntu-26.04 / ubuntu-26.04-arm);
   *  the engine/backend rejects a step whose guest OS is not in this list. */
  readonly platforms?: Platform[];
  /** This step mutates the HOST (apt-installs system packages, writes /usr, opens a public tunnel…).
   *  Such a step must never run on a developer machine through the local test harness — only on an
   *  EPHEMERAL CI runner. The harness auto-skips it unless GITHUB_ACTIONS=true. Not a manual opt-in. */
  readonly hostMutation?: boolean;
  /** How many times to retry a failing run (default 0 = no retry). */
  readonly retries?: number;
  /** Per-run timeout in seconds (0/none = no engine cap; the runner/backend still bounds it). */
  readonly timeoutSec?: number;
  readonly run: (ctx: StepContext, i: I) => Promise<O | { outputs: O; effects: Effect[] }>;
}

export function defineStep<I, O>(spec: {
  type: string;
  inputs: ZodType<I>;
  outputs: ZodType<O>;
  effects?: (i: I) => EffectDecl[];
  requires?: string[];
  platforms?: Platform[];
  hostMutation?: boolean;
  retries?: number;
  timeoutSec?: number;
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
      isTrue: (field: string) =>
        ({ [COND]: true, kind: "equals", ref: { [REF]: true, step: id, field } as Ref<unknown>, value: true }) as Condition,
      contains: (field: string, needle: string) =>
        ({ [COND]: true, kind: "includes", ref: { [REF]: true, step: id, field } as Ref<unknown>, needle }) as Condition,
    };
    return inst;
  }) as StepDef<I, O>;
  (def as { type: string }).type = spec.type;
  (def as { inputsSchema: ZodType<I> }).inputsSchema = spec.inputs;
  (def as { outputsSchema: ZodType<O> }).outputsSchema = spec.outputs;
  if (spec.effects) (def as { effects?: (i: I) => EffectDecl[] }).effects = spec.effects;
  if (spec.requires) (def as { requires?: string[] }).requires = spec.requires;
  (def as { platforms: Platform[] }).platforms = spec.platforms ?? ["linux"];
  if (spec.hostMutation) (def as { hostMutation?: boolean }).hostMutation = true;
  if (spec.retries) (def as { retries?: number }).retries = spec.retries;
  if (spec.timeoutSec) (def as { timeoutSec?: number }).timeoutSec = spec.timeoutSec;
  (def as { run: (ctx: StepContext, i: I) => Promise<unknown> }).run = spec.run;
  return def;
}
