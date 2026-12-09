// Public API of easy-action-engine. A plan file does:
//
//   import { plan, core, python, node, go, rust, java, docker, oci, service, git, pr, release,
//            proto, qemu, changed, ciBranch, use, uses, usesStep, defineStep, z } from "easy-action-engine";
//   import tf from "./steps/terraform.ts";   // a user plugin: one file
//   await usesStep("owner/repo@v1:steps/x.ts", {…});  // a step DEFINED IN ANOTHER REPO, like `uses:`
//
// Steps are NAMESPACED: `python.pip_install(...)`, `oci.push(...)`, `git.changed(...)`. A user plugin
// picks any namespace (e.g. `myco.terraform`) and is imported directly or via `use("./steps/x.ts")`.

export { plan, Plan, PhaseBuilder, GuestBuilder } from "./plan.ts";
export type { GuestSpec, Phase } from "./plan.ts";

export { defineStep, equals, includes, changed, not, isRef, collectRefs } from "./step.ts";
export type { StepDef, StepInstance, Ref, Condition, Platform } from "./step.ts";
// Re-export zod's `z` from the MAIN entry so a plugin file needs only `import { defineStep, z } from
// "easy-action-engine"` — no separate dependency, works from any repo (the engine is a dependency there).
export { z } from "./zod.ts";

export type { EffectDecl, Effect } from "./effects.ts";
export { describeEffect, effectKey } from "./effects.ts";
export type { StepContext, Sh, Fs, Oci, Artifact, RunnerFacts } from "./context.ts";
export type { StepLogger } from "./log.ts";

import { builtin, use } from "./registry.ts";

// ---- namespaced built-in plugins (the DSL) ----
export const core = {
  sh: builtin["core.sh"],
  file_write: builtin["core.file_write"],
  checkout: builtin["core.checkout"],
  download: builtin["core.download"],
  assert: builtin["core.assert"],
  http: builtin["core.http"],
  cache: builtin["core.cache"],
  artifact: builtin["core.artifact"],
};
export const oci = { push: builtin["oci.push"], pull: builtin["oci.pull"] };
export const ghcr = { push: builtin["ghcr.push"], pull: builtin["ghcr.pull"] };
export const docker = { build: builtin["docker.build"] };
export const proto = { buf_generate: builtin["proto.buf_generate"] };
export const git = { changed: builtin["git.changed"], commit: builtin["git.commit"] };
export const python = { pip_install: builtin["python.pip_install"], script: builtin["python.script"] };
export const node = { npm: builtin["node.npm"], script: builtin["node.script"] };
export const github = { pr_open: builtin["github.pr_open"], release: builtin["github.release"] };
export const service = { start: builtin["service.start"], tunnel: builtin["service.tunnel"] };
export const go = { build: builtin["go.build"] };
export const rust = { cargo: builtin["rust.cargo"] };
export const java = { build: builtin["java.build"] };
export const dotnet = { build: builtin["dotnet.build"] };
export const android = { gradle: builtin["android.gradle"] };
export const k8s = { kubectl: builtin["k8s.kubectl"] };
export const qemu = { install: builtin["qemu.install"], boot: builtin["qemu.boot"] };
export const run = { resident: builtin["run.resident"] };

export const bash = { script: builtin["bash.script"] };

// ---- handful of flat aliases kept for readability at call sites ----
export const sh = core.sh;
export const boot = qemu.boot;
export const assert = core.assert;

/** Load a user plugin by path (the "one file, no npm" mechanism). */
export { use };
/** Reuse a step DEFINED IN ANOTHER REPO, like `uses: owner/repo@ref` (fetched from GitHub, cached, imported). */
export { uses, usesStep, useFile, parseUse } from "./uses.ts";
export type { UseRef } from "./uses.ts";

export { validate, printPlan, execute } from "./engine.ts";
export { runIfOrchestrated, runLocal, runPlan } from "./run.ts";
export type { RunOptions } from "./run.ts";
export type { Backend, RunSummary, StepRun, Problem } from "./engine.ts";

export { ciBranch, isCiBranch, sourceOf, currentBranch, CI_BRANCH_PREFIX } from "./conventions.ts";
export { Registry, parseRef } from "./oci.ts";
export type { Ref as OciRef } from "./oci.ts";
export { OrchdBackend } from "./backend/orchd.ts";
export { LocalBackend } from "./backend/local.ts";
export type { LocalOptions } from "./backend/local.ts";
export type { OrchdOptions } from "./backend/orchd.ts";
