// PLUGIN REGISTRY. Built-ins and user plugins are THE SAME: a file exporting `defineStep(...)`.
//
// A user plugin is loaded by PATH — no npm publish. `use("./steps/x.ts")` dynamically imports it.
// Built-ins live in src/plugins/*.ts and are re-exported here, so `oci.push` is literally the same
// object shape a user's plugin exports — no special-casing in the engine.

import { pathToFileURL } from "node:url";
import path from "node:path";
import type { StepDef } from "./step.ts";

import shDef from "./plugins/sh.ts";
import scriptDef from "./plugins/script.ts";
import pushDef from "./plugins/oci_push.ts";
import pullDef from "./plugins/oci_pull.ts";
import bootDef from "./plugins/boot.ts";
import fileWriteDef from "./plugins/file_write.ts";
import dockerDef from "./plugins/docker.ts";
import checkoutDef from "./plugins/checkout.ts";
import downloadDef from "./plugins/download.ts";
import assertDef from "./plugins/assert.ts";
import gitChangedDef from "./plugins/git_changed.ts";
import gitCommitDef from "./plugins/git_commit.ts";
import prOpenDef from "./plugins/pr_open.ts";
import bufGenerateDef from "./plugins/buf_generate.ts";

export const builtin = {
  sh: shDef,
  script: scriptDef,
  "oci.push": pushDef,
  "oci.pull": pullDef,
  boot: bootDef,
  "file.write": fileWriteDef,
  docker: dockerDef,
  checkout: checkoutDef,
  download: downloadDef,
  assert: assertDef,
  "git.changed": gitChangedDef,
  "git.commit": gitCommitDef,
  "pr.open": prOpenDef,
  "buf.generate": bufGenerateDef,
} as const;

/** Load a plugin from a file path (relative to cwd or absolute). Returns its default StepDef. */
export async function use(file: string): Promise<StepDef> {
  const abs = path.resolve(file);
  const mod = await import(pathToFileURL(abs).href);
  const def = (mod.default ?? mod.step) as StepDef | undefined;
  if (!def || typeof def !== "function" || typeof def.type !== "string") {
    throw new Error(`${file}: must \`export default defineStep({...})\``);
  }
  return def;
}
