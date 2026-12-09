// Unit test for the ENGINE-level capability pre-check (no real runner needed; a fake Backend). A task whose
// steps `requires` a capability the target lacks (kvm, docker, …) must be SKIPPED — "condition not met" —
// and its steps must NOT run. This is the same mechanism that gates qemu.boot on /dev/kvm.
import { plan } from "../src/plan.ts";
import { defineStep } from "../src/step.ts";
import { z } from "../src/zod.ts";
import { execute } from "../src/engine.ts";
import type { Backend, StepRun } from "../src/engine.ts";
import type { RunnerFacts } from "../src/context.ts";
import type { GuestSpec } from "../src/plan.ts";
import type { Phase } from "../src/plan.ts";
import type { StepInstance } from "../src/step.ts";
import type { StepContext } from "../src/context.ts";

const ran: string[] = [];

// A trivial step that REQUIRES kvm (like qemu.boot). If it runs, it records that.
const needKvm = defineStep({
  type: "test.need_kvm",
  inputs: z.object({}),
  outputs: z.object({ ok: z.boolean() }),
  effects: () => [],
  requires: ["kvm"],
  platforms: ["linux"],
  async run() {
    ran.push("needKvm");
    return { ok: true };
  },
});

// A trivial step with no requirements: must run.
const plain = defineStep({
  type: "test.plain",
  inputs: z.object({}),
  outputs: z.object({ ok: z.boolean() }),
  effects: () => [],
  async run() {
    ran.push("plain");
    return { ok: true };
  },
});

class FakeBackend implements Backend {
  constructor(private caps: Record<string, boolean>) {}
  async probeCaps(_g: GuestSpec): Promise<RunnerFacts> {
    return { os: "linux", arch: "amd64", caps: this.caps };
  }
  async runStep(_g: GuestSpec, _p: Phase, step: StepInstance): Promise<StepRun> {
    const out = await step.def.run({} as StepContext, step.inputs as never);
    return { outputs: out as unknown };
  }
}

async function main() {
  let failed = false;
  const fail = (m: string) => {
    failed = true;
    process.stderr.write(`FAIL: ${m}\n`);
  };

  // 1) Runner WITHOUT kvm: the kvm task is skipped, its step never runs, run is still ok.
  ran.length = 0;
  const p1 = plan("caps-missing");
  p1.guest("needs-kvm", "ubuntu-26.04").build().step(needKvm({}));
  p1.guest("plain", "ubuntu-26.04").build().step(plain({}));
  const s1 = await execute(p1, new FakeBackend({ kvm: false, bash: true }));
  if (!s1.ok) fail("run with a missing cap should still be ok (task skipped, not failed)");
  if (!s1.skippedTasks.includes("needs-kvm")) fail(`needs-kvm should be in skippedTasks, got ${JSON.stringify(s1.skippedTasks)}`);
  if (ran.includes("needKvm")) fail("needKvm step must NOT run when kvm is absent");
  if (!ran.includes("plain")) fail("plain step should have run");
  process.stdout.write(`PASS  missing kvm -> task skipped, step not run (skipped: ${s1.skippedTasks.join(",")})\n`);

  // 2) Runner WITH kvm: the kvm task runs.
  ran.length = 0;
  const s2 = await execute(p1, new FakeBackend({ kvm: true, bash: true }));
  if (!s2.ok) fail("run with kvm present should be ok");
  if (s2.skippedTasks.includes("needs-kvm")) fail("needs-kvm should NOT be skipped when kvm present");
  if (!ran.includes("needKvm")) fail("needKvm step should run when kvm is present");
  process.stdout.write(`PASS  kvm present -> task runs (ran: ${ran.join(",")})\n`);

  process.exit(failed ? 1 : 0);
}

void main();
