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

  // 3) .after() explicit dependency: child runs only after parent; a FAILED parent skips the child.
  {
    const order: string[] = [];
    const mk = (type: string, willFail = false) =>
      defineStep({
        type, inputs: z.object({}), outputs: z.object({ ok: z.boolean() }), effects: () => [],
        async run() {
          order.push(type);
          if (willFail) throw new Error("boom");
          return { ok: true };
        },
      });
    const good = mk("t.good");
    const bad = mk("t.bad", true);
    const child = mk("t.child");
    // child after a FAILED parent -> child is skipped, run fails (parent failed), child never runs.
    const p2 = plan("after");
    p2.guest("parent", "ubuntu-26.04").build().step(bad({}));
    p2.guest("kid", "ubuntu-26.04").after("parent").build().step(child({}));
    const s3 = await execute(p2, new FakeBackend({ bash: true }));
    if (s3.ok) fail("failed parent should make the run fail");
    if (order.includes("t.child")) fail("child must NOT run when its `after` parent failed");
    if (!s3.skippedTasks.includes("kid")) fail(`kid should be skipped, got ${JSON.stringify(s3.skippedTasks)}`);
    process.stdout.write(`PASS  .after(): failed parent -> child skipped (skipped: ${s3.skippedTasks.join(",")})\n`);

    // child after a SUCCESSFUL parent -> ordered, child runs.
    order.length = 0;
    const p3 = plan("after-ok");
    p3.guest("parent", "ubuntu-26.04").build().step(good({}));
    p3.guest("kid", "ubuntu-26.04").after("parent").build().step(child({}));
    const s4 = await execute(p3, new FakeBackend({ bash: true }));
    if (!s4.ok) fail("after-ok should succeed");
    if (order.indexOf("t.good") > order.indexOf("t.child")) fail(`parent must run before child, got ${order.join(",")}`);
    if (!order.includes("t.child")) fail("child should run after a successful parent");
    process.stdout.write(`PASS  .after(): successful parent -> child runs in order (${order.join(",")})\n`);
  }

  process.exit(failed ? 1 : 0);
}

void main();
