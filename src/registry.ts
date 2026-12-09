// PLUGIN REGISTRY — built-ins and user plugins are THE SAME (a file exporting defineStep(...)).
//
// Steps are NAMESPACED by `type` = "<namespace>.<action>" (e.g. "python.pip_install", "oci.push").
// The namespace is the category; the index groups exports the same way so a plan reads `python.pip_install(...)`,
// `oci.push(...)`, `git.changed(...)`. A user plugin picks ANY namespace (e.g. "myco.terraform") and is
// loaded by path; the engine keys everything on the type string, so there is no special-casing.

import { pathToFileURL } from "node:url";
import path from "node:path";
import type { StepDef } from "./step.ts";

import shDef from "./plugins/sh.ts";
import { pythonScript, nodeScript, bashScript } from "./plugins/script.ts";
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
import pipDef from "./plugins/pip.ts";
import npmDef from "./plugins/npm.ts";
import releaseDef from "./plugins/release.ts";
import cacheDef from "./plugins/cache.ts";
import artifactDef from "./plugins/artifact.ts";
import serviceDef from "./plugins/service.ts";
import serviceTunnelDef from "./plugins/service_tunnel.ts";
import httpDef from "./plugins/http.ts";
import goBuildDef from "./plugins/go_build.ts";
import rustCargoDef from "./plugins/rust_cargo.ts";
import ghcrPushDef from "./plugins/ghcr_push.ts";
import ghcrPullDef from "./plugins/ghcr_pull.ts";
import javaBuildDef from "./plugins/java_build.ts";
import dotnetBuildDef from "./plugins/dotnet_build.ts";
import androidGradleDef from "./plugins/android_gradle.ts";
import k8sKubectlDef from "./plugins/k8s_kubectl.ts";
import qemuInstallDef from "./plugins/qemu_install.ts";
import residentDef from "./plugins/resident.ts";

/** Every built-in plugin, keyed by its namespaced `type`. */
export const builtin = {
  "core.sh": shDef,
  "python.script": pythonScript,
  "node.script": nodeScript,
  "bash.script": bashScript,
  "core.file_write": fileWriteDef,
  "core.checkout": checkoutDef,
  "core.download": downloadDef,
  "core.assert": assertDef,
  "core.http": httpDef,
  "core.cache": cacheDef,
  "core.artifact": artifactDef,
  "oci.push": pushDef,
  "oci.pull": pullDef,
  "docker.build": dockerDef,
  "proto.buf_generate": bufGenerateDef,
  "git.changed": gitChangedDef,
  "git.commit": gitCommitDef,
  "github.pr_open": prOpenDef,
  "python.pip_install": pipDef,
  "node.npm": npmDef,
  "github.release": releaseDef,
  "service.start": serviceDef,
  "service.tunnel": serviceTunnelDef,
  "go.build": goBuildDef,
  "rust.cargo": rustCargoDef,
  "ghcr.push": ghcrPushDef,
  "ghcr.pull": ghcrPullDef,
  "java.build": javaBuildDef,
  "dotnet.build": dotnetBuildDef,
  "android.gradle": androidGradleDef,
  "k8s.kubectl": k8sKubectlDef,
  "qemu.install": qemuInstallDef,
  "run.resident": residentDef,
  "qemu.boot": bootDef,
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
