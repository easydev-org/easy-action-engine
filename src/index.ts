// Public API of easy-action-engine. A plan file does:
//
//   import { plan, core, python, node, go, rust, java, docker, oci, service, git, pr, release,
//            proto, vm, toolchain, changed, ciBranch, use, defineStep } from "easy-action-engine";
//   import tf from "./steps/terraform.ts";   // a user plugin: one file
//
// Steps are NAMESPACED: `python.pip_install(...)`, `oci.push(...)`, `git.changed(...)`. A user plugin
// picks any namespace (e.g. `myco.terraform`) and is imported directly or via `use("./steps/x.ts")`.

export { plan, Plan, PhaseBuilder, GuestBuilder } from "./plan.ts";
export type { GuestSpec, Phase } from "./plan.ts";

export { defineStep, equals, includes, changed, not, isRef, collectRefs } from "./step.ts";
export type { StepDef, StepInstance, Ref, Condition } from "./step.ts";

export type { EffectDecl, Effect } from "./effects.ts";
export { describeEffect, effectKey } from "./effects.ts";
export type { StepContext, Sh, Fs, Oci, Artifact, RunnerFacts } from "./context.ts";
export type { StepLogger } from "./log.ts";

import { builtin, use } from "./registry.ts";

// ---- namespaced built-in plugins (the DSL) ----
export const core = {
  sh: builtin["core.sh"],
  script: builtin["core.script"],
  file_write: builtin["core.file_write"],
  checkout: builtin["core.checkout"],
  download: builtin["core.download"],
  assert: builtin["core.assert"],
  http: builtin["core.http"],
  cache: builtin["core.cache"],
};
export const oci = { push: builtin["oci.push"], pull: builtin["oci.pull"] };
export const docker = { build: builtin["docker.build"] };
export const proto = { buf_generate: builtin["proto.buf_generate"] };
export const git = { changed: builtin["git.changed"], commit: builtin["git.commit"] };
export const pr = { open: builtin["pr.open"] };
export const python = { pip_install: builtin["python.pip_install"] };
export const node = { npm: builtin["node.npm"] };
export const release = { asset: builtin["release.asset"] };
export const service = { start: builtin["service.start"] };
export const toolchain = { setup: builtin["toolchain.setup"] };
export const vm = { boot: builtin["vm.boot"] };

// ---- handful of flat aliases kept for readability at call sites ----
export const sh = core.sh;
export const script = core.script;
export const boot = vm.boot;
export const assert = core.assert;

/** Load a user plugin by path (the "one file, no npm" mechanism). */
export { use };

export { validate, printPlan, execute } from "./engine.ts";
export type { Backend, RunSummary, StepRun, Problem } from "./engine.ts";

export { ciBranch, isCiBranch, sourceOf, currentBranch, CI_BRANCH_PREFIX } from "./conventions.ts";
export { Registry, parseRef } from "./oci.ts";
export type { Ref as OciRef } from "./oci.ts";
export { OrchdBackend } from "./backend/orchd.ts";
export type { OrchdOptions } from "./backend/orchd.ts";
