// E2E test harness. Runs ONE step through the LocalBackend (real shell, real fs, native oci) so we test
// the actual behaviour, not a mock.
//
// HARD RULE: the e2e suite runs ONLY on a GitHub Actions runner. Importing this module off a CI runner
// aborts immediately (process.exit) — a developer machine must never execute a step, even a harmless one,
// because a step can touch the host. There is no override flag: enforce it, don't rely on discipline.

import { LocalBackend } from "../src/backend/local.ts";
import type { StepDef, StepInstance } from "../src/step.ts";
import type { GuestSpec } from "../src/plan.ts";
import type { StepContext } from "../src/context.ts";

if (process.env.GITHUB_ACTIONS !== "true") {
  process.stderr.write(
    "\n\x1b[31mREFUSING TO RUN E2E ON THIS HOST\x1b[0m\n" +
      "The step e2e suite executes real steps (shell, apt, docker, tunnels). It runs ONLY on a GitHub\n" +
      "Actions runner (GITHUB_ACTIONS=true). Nothing was executed on this machine.\n" +
      "Run it via CI: push/pull-request, or `gh workflow run ci.yml`.\n\n",
  );
  process.exit(2);
}

export interface Result {
  status: "pass" | "fail" | "skip";
  ms: number;
  error?: string;
  outputs?: unknown;
}

const backend = new LocalBackend();
const guest: GuestSpec = { name: "e2e", os: "linux", build: [], smoke: [] };

/** Run a step definition with inputs; returns pass/fail/skip. Skips if a `requires` cap is absent or the
 *  step does not support this host's platform. */
export async function runStep(def: StepDef, inputs: unknown): Promise<Result> {
  const t0 = Date.now();
  const inst = def(inputs as never) as StepInstance;
  // Engine-style capability pre-check (same as execute()): a step whose required caps (kvm, docker, …)
  // are absent on this host is SKIPPED — a "condition not met", not a failure.
  try {
    const facts = await backend.probeCaps!(guest);
    const plat = facts.os;
    const want = def.platforms ?? ["linux"];
    if (!want.includes(plat as never)) {
      return { status: "skip", ms: Date.now() - t0, error: `runs only on ${want.join("/")}; host is ${plat}` };
    }
    const missing = (def.requires ?? []).filter((r) => facts.caps[r] === false);
    if (missing.length) {
      return { status: "skip", ms: Date.now() - t0, error: `host lacks ${missing.join(", ")}` };
    }
  } catch {
    /* fall through to the normal run below */
  }
  try {
    const res = await backend.runStep(guest, "build", inst, inst.inputs, {} as StepContext);
    return { status: "pass", ms: Date.now() - t0, outputs: res?.outputs };
  } catch (e) {
    const msg = (e as Error).message;
    // A missing local capability / platform surfaces here -> SKIP, not fail.
    if (/lacks capability/.test(msg) || /not supported by LocalBackend/.test(msg) || /runs only on/.test(msg)) {
      return { status: "skip", ms: Date.now() - t0, error: msg };
    }
    return { status: "fail", ms: Date.now() - t0, error: msg };
  }
}

let passN = 0,
  failN = 0,
  skipN = 0;
const failures: { name: string; error?: string }[] = [];

export async function test(name: string, def: StepDef, inputs: unknown, check?: (out: unknown) => void): Promise<void> {
  const r = await runStep(def, inputs);
  if (r.status === "pass" && check) {
    try {
      check(r.outputs);
    } catch (e) {
      r.status = "fail";
      r.error = (e as Error).message;
    }
  }
  const tag = r.status === "pass" ? "\x1b[32mPASS\x1b[0m" : r.status === "skip" ? "\x1b[33mSKIP\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
  if (r.status === "pass") passN++;
  else if (r.status === "skip") skipN++;
  else {
    failN++;
    failures.push({ name, error: r.error });
  }
  const extra = r.status === "skip" ? ` — ${r.error}` : r.status === "fail" ? ` — ${r.error}` : "";
  process.stdout.write(`${tag}  ${name}  (${r.ms}ms)${extra}\n`);
}

/** A standalone PASS/FAIL check that does not run a step (e.g. curl a live public URL). */
export async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  const t0 = Date.now();
  let err: string | undefined;
  try {
    await fn();
  } catch (e) {
    err = (e as Error).message;
  }
  const status = err ? "fail" : "pass";
  const tag = err ? "\x1b[31mFAIL\x1b[0m" : "\x1b[32mPASS\x1b[0m";
  if (err) {
    failN++;
    failures.push({ name, error: err });
  } else passN++;
  process.stdout.write(`${tag}  ${name}  (${Date.now() - t0}ms)${err ? ` — ${err}` : ""}\n`);
}

export function summary(): number {
  process.stdout.write(`\n${passN} passed, ${failN} failed, ${skipN} skipped\n`);
  if (failN) {
    for (const f of failures) process.stdout.write(`  FAIL ${f.name}: ${f.error}\n`);
  }
  return failN === 0 ? 0 : 1;
}
