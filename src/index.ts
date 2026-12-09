// Public API of easy-action-engine. A plan file does:
//
//   import { plan, oci, boot, sh, git, pr, buf, step, use, defineStep } from "easy-action-engine";
//   import deploy from "./steps/deploy.ts";        // a plugin: one file
//
// `oci.push(...)`, `boot(...)`, `git.commit(...)`, `buf.generate(...)` … are the BUILT-IN plugins; a
// user plugin is any other file exporting `defineStep(...)`, imported directly or via `use("./steps/x.ts")`.

export { plan, Plan, PhaseBuilder, GuestBuilder } from "./plan.ts";
export type { GuestSpec, Phase } from "./plan.ts";

export { defineStep, equals, includes, changed, not, isRef, collectRefs } from "./step.ts";
export type { StepDef, StepInstance, Ref, Condition } from "./step.ts";

export type { EffectDecl, Effect } from "./effects.ts";
export { describeEffect, effectKey } from "./effects.ts";
export type { StepContext, Sh, Fs, Oci, Artifact, RunnerFacts } from "./context.ts";
export type { StepLogger } from "./log.ts";

import { builtin, use } from "./registry.ts";

// built-in plugins — every one is the SAME shape as a user plugin file.
export const sh = builtin.sh;
export const script = builtin.script;
export const boot = builtin.boot;
export const docker = builtin.docker;
export const checkout = builtin.checkout;
export const download = builtin.download;
export const assert = builtin.assert;
export const file = { write: builtin["file.write"] };
export const oci = { push: builtin["oci.push"], pull: builtin["oci.pull"] };
export const git = { changed: builtin["git.changed"], commit: builtin["git.commit"] };
export const pr = { open: builtin["pr.open"] };
export const buf = { generate: builtin["buf.generate"] };

/** Load a user plugin by path (the "one file, no npm" mechanism). */
export { use };

export { validate, printPlan, execute } from "./engine.ts";
export type { Backend, RunSummary, StepRun, Problem } from "./engine.ts";

export { ciBranch, isCiBranch, sourceOf, currentBranch, CI_BRANCH_PREFIX } from "./conventions.ts";
export { Registry, parseRef } from "./oci.ts";
export type { Ref as OciRef } from "./oci.ts";
export { OrchdBackend } from "./backend/orchd.ts";
export type { OrchdOptions } from "./backend/orchd.ts";
