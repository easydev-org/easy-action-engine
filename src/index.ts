// Public API of easy-action-engine. A plan file does:
//
//   import { plan, oci, boot, sh, use, defineStep } from "easy-action-engine";
//   import deploy from "./steps/deploy.ts";        // a plugin: one file
//
// `oci.push(...)`, `boot(...)`, `sh(...)` are the BUILT-IN plugins; a user plugin is any other file
// exporting `defineStep(...)`, imported directly or via `use("./steps/x.ts")`.

export { plan, Plan } from "./plan.ts";
export type { GuestSpec, Phase } from "./plan.ts";

export { defineStep } from "./step.ts";
export type { StepDef, StepInstance, Ref } from "./step.ts";

export type { EffectDecl, Effect } from "./effects.ts";
export { describeEffect, effectKey } from "./effects.ts";
export type { StepContext, Sh, Fs, Oci, Artifact, RunnerFacts } from "./context.ts";
export type { StepLogger } from "./log.ts";

import { builtin, use } from "./registry.ts";

// built-in plugins, grouped like the plan DSL uses them.
export const sh = builtin.sh;
export const boot = builtin.boot;
export const oci = { push: builtin["oci.push"], pull: builtin["oci.pull"] };

/** Load a user plugin by path (the "one file, no npm" mechanism). */
export { use };

export { validate, printPlan, execute } from "./engine.ts";
export type { Backend, RunSummary, Problem } from "./engine.ts";

export { Registry, parseRef } from "./oci.ts";
export type { Ref as OciRef } from "./oci.ts";
export { OrchdBackend } from "./backend/orchd.ts";
export type { OrchdOptions } from "./backend/orchd.ts";
