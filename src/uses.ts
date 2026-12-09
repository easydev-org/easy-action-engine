// `uses()` — reuse a step DEFINED IN ANOTHER REPO, like a GitHub Action's `uses: owner/repo@ref`.
//
//   import { plan, uses, usesStep } from "easy-action-engine";
//
//   const p = plan("x")
//     .guest("a", "ubuntu-26.04")
//       .build()
//         .step(await usesStep("easydev-org/my-steps@v1", { dir: "infra" }))  // default path: action.ts
//         .step(await usesStep("easydev-org/my-steps@v1:steps/terraform.ts", { … })); // explicit path
//
// The step file writes `import { defineStep, z } from "easy-action-engine"` (the engine is a dependency
// of THIS repo), so it type-checks and runs here with no extra setup. The file is fetched over
// raw.githubusercontent.com at the given ref (tag / branch / sha), cached under .eae/steps/<hash>/, then
// imported. Inputs are validated by the step's own zod schema, exactly like a built-in step.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import type { StepDef, StepInstance } from "./step.ts";

const DEFAULT_PATH = "action.ts";
const CACHE_DIR = ".eae/steps";

export interface UseRef {
  owner: string;
  repo: string;
  ref: string;
  path: string;
  /** a repo-qualified "uses" string that can be shown in logs / effects */
  spec: string;
}

/** Parse `owner/repo@ref[:path]`. `path` defaults to action.ts. */
export function parseUse(spec: string): UseRef {
  const at = spec.lastIndexOf("@");
  if (at < 0) throw new Error(`uses(${spec}): expected "owner/repo@ref[:path]"`);
  const ownerRepo = spec.slice(0, at).split("/");
  if (ownerRepo.length !== 2) throw new Error(`uses(${spec}): repo must be "owner/repo"`);
  const refAndPath = spec.slice(at + 1);
  const colon = refAndPath.indexOf(":");
  const ref = colon >= 0 ? refAndPath.slice(0, colon) : refAndPath;
  const path = colon >= 0 ? refAndPath.slice(colon + 1) : DEFAULT_PATH;
  if (!ref) throw new Error(`uses(${spec}): missing @ref`);
  if (!path) throw new Error(`uses(${spec}): empty path after ':'`);
  return { owner: ownerRepo[0]!, repo: ownerRepo[1]!, ref, path, spec };
}

async function fetchRaw(u: UseRef, path: string, token?: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${u.owner}/${u.repo}/${u.ref}/${path}`;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`uses(${u.spec}): fetch ${url} -> HTTP ${r.status}`);
  return r.text();
}

/** Download+import the step DEFINED AT `spec`, returning its StepDef so it can be called with inputs. */
export async function uses(spec: string, opts: { token?: string } = {}): Promise<StepDef> {
  const u = parseUse(spec);
  const token = opts.token ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const src = await fetchRaw(u, u.path, token);
  const hash = createHash("sha256").update(`${u.spec}\0${src}`).digest("hex").slice(0, 16);
  const dir = join(CACHE_DIR, hash);
  await mkdir(dir, { recursive: true });
  const file = join(dir, u.path.split("/").pop() || "step.ts");
  await writeFile(file, src);
  await writeFile(join(dir, "SOURCE"), `${u.spec}\n`);
  const mod = (await import(pathToFileURL(join(process.cwd(), file)).href + `?v=${hash}`)) as {
    default?: StepDef;
    step?: StepDef;
  };
  const def = mod.default ?? mod.step;
  if (!def || typeof def !== "function" || typeof def.type !== "string") {
    throw new Error(`uses(${u.spec}): ${u.path} must \`export default defineStep({...})\``);
  }
  return def;
}

/** Resolve an AUXILIARY file shipped next to a cross-repo step (a script/config it needs on the runner).
 *  Returns the local cached path; feed it to a step input so the engine uploads it. */
export async function useFile(spec: string, remotePath: string, opts: { token?: string } = {}): Promise<string> {
  const u = parseUse(spec);
  const token = opts.token ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const src = await fetchRaw(u, remotePath, token);
  const hash = createHash("sha256").update(`${u.spec}:${remotePath}\0${src}`).digest("hex").slice(0, 16);
  const dir = join(CACHE_DIR, hash);
  await mkdir(dir, { recursive: true });
  const file = join(dir, remotePath.split("/").pop() || "file");
  await writeFile(file, src);
  return file;
}

/** Convenience: a CALLABLE step instance from a spec, so `.step()` reads naturally at a call site. */
export async function usesStep(spec: string, inputs: unknown = {}, opts: { token?: string } = {}): Promise<StepInstance> {
  const def = await uses(spec, opts);
  return def(inputs as never);
}
