// PLUGIN REGISTRY. Built-ins and user plugins are THE SAME: a file exporting `defineStep(...)`.
//
// A user plugin is loaded by PATH — no npm publish, no registry entry. `use("./steps/deploy.ts")`
// dynamically imports the file and returns its default StepDef. The plan file can also just
// `import deploy from "./steps/deploy.ts"` (Node/tsx resolve it directly); `use()` is for dynamic,
// data-driven cases (e.g. `uses:` strings from a config).
//
// Built-in plugins live in src/plugins/*.ts and are re-exported here, so `oci.push` is literally the
// same object shape a user's plugin exports.

import { pathToFileURL } from "node:url";
import path from "node:path";
import type { StepDef } from "./step.ts";

import shDef from "./plugins/sh.ts";
import pushDef from "./plugins/oci_push.ts";
import pullDef from "./plugins/oci_pull.ts";
import bootDef from "./plugins/boot.ts";

export const builtin = {
  sh: shDef,
  "oci.push": pushDef,
  "oci.pull": pullDef,
  boot: bootDef,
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
