// E2E test harness. Runs ONE step through the LocalBackend (real shell, real fs, native oci) so we test
// the actual behaviour, not a mock. A step whose `requires` is not met on this machine is SKIPPED (not
// failed) — so the same suite runs green on a laptop and exercises everything on a GitHub runner.

import { LocalBackend } from "../src/backend/local.ts";
import type { StepDef, StepInstance } from "../src/step.ts";
import type { GuestSpec } from "../src/plan.ts";
import type { StepContext } from "../src/context.ts";

export interface Result {
  status: "pass" | "fail" | "skip";
  ms: number;
  error?: string;
  outputs?: unknown;
}

const backend = new LocalBackend();
const guest: GuestSpec = { name: "e2e", os: "local", build: [], smoke: [] };

/** Run a step definition with inputs; returns pass/fail/skip. Skips if a `requires` cap is absent. */
export async function runStep(def: StepDef, inputs: unknown): Promise<Result> {
  const t0 = Date.now();
  // capability gate: skip if the local machine lacks a declared tool.
  const need: string[] = def.requires ?? [];
  const facts = await (async () => {
    // LocalBackend probes lazily; run a no-op to get facts via a dummy context.
    return null;
  })();
  void facts;
  const inst = def(inputs as never) as StepInstance;
  try {
    const res = await backend.runStep(guest, "build", inst, inst.inputs, {} as StepContext);
    return { status: "pass", ms: Date.now() - t0, outputs: res?.outputs };
  } catch (e) {
    const msg = (e as Error).message;
    // A missing local capability surfaces here as "local runner lacks capability" -> SKIP, not fail.
    if (/lacks capability/.test(msg) || /not supported by LocalBackend/.test(msg)) {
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

export function summary(): number {
  process.stdout.write(`\n${passN} passed, ${failN} failed, ${skipN} skipped\n`);
  if (failN) {
    for (const f of failures) process.stdout.write(`  FAIL ${f.name}: ${f.error}\n`);
  }
  return failN === 0 ? 0 : 1;
}
