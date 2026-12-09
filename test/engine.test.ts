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
  /** If set, probeCaps throws this (simulates "runner never became ready"). */
  probeError?: string;
  /** Tracks peak concurrency across runStep calls. */
  live = 0;
  peak = 0;
  stepDelayMs = 0;
  constructor(private caps: Record<string, boolean>) {}
  async probeCaps(_g: GuestSpec): Promise<RunnerFacts> {
    if (this.probeError) throw new Error(this.probeError);
    return { os: "linux", arch: "amd64", caps: this.caps };
  }
  async runStep(_g: GuestSpec, _p: Phase, step: StepInstance): Promise<StepRun> {
    this.live += 1;
    this.peak = Math.max(this.peak, this.live);
    try {
      if (this.stepDelayMs) await new Promise((r) => setTimeout(r, this.stepDelayMs));
      const out = await step.def.run({} as StepContext, step.inputs as never);
      return { outputs: out as unknown };
    } finally {
      this.live -= 1;
    }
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

  // 4) DEFECT 1 (issue #18): a probe that FAILS (runner never ready) must FAIL the task, not skip it,
  //    and an all-skip run must NOT be green.
  {
    const b = new FakeBackend({ bash: true });
    b.probeError = "fetch failed";
    const p4 = plan("probe-fail");
    p4.guest("a", "ubuntu-26.04").build().step(needKvm({}));
    p4.guest("b", "ubuntu-26.04").build().step(needKvm({}));
    const s5 = await execute(p4, b);
    if (s5.ok) fail("a probe failure must make the run FAIL, not report ok (false green)");
    if (s5.skippedTasks.length !== 0) fail(`probe failures must NOT be in skippedTasks, got ${JSON.stringify(s5.skippedTasks)}`);
    if (s5.failedTasks.length !== 2) fail(`both tasks should be in failedTasks, got ${JSON.stringify(s5.failedTasks)}`);
    process.stdout.write(`PASS  probe failure -> task FAILED (failedTasks: ${s5.failedTasks.join(",")}), run not ok\n`);
  }

  // 5) DEFECT 1b: a run where EVERY task is skipped must not be green.
  {
    const p5 = plan("all-skip");
    p5.guest("a", "ubuntu-26.04").build().step(needKvm({}));
    p5.guest("b", "ubuntu-26.04").build().step(needKvm({}));
    const s6 = await execute(p5, new FakeBackend({ kvm: false, bash: true }));
    if (s6.ok) fail("an all-skipped run must NOT be ok (nothing ran)");
    process.stdout.write(`PASS  all-skipped run -> not ok (skipped: ${s6.skippedTasks.join(",")})\n`);
  }

  // 6) DEFECT 2 (issue #18): concurrency cap — never more than EAE_MAX_RUNNERS child runners at once.
  {
    const b = new FakeBackend({ bash: true });
    b.stepDelayMs = 30;
    const p6 = plan("cap");
    for (let i = 0; i < 10; i++) p6.guest(`g${i}`, "ubuntu-26.04").build().step(plain({}));
    const s7 = await execute(p6, b, { maxConcurrent: 3 });
    if (!s7.ok) fail("capped run should still succeed");
    if (b.peak > 3) fail(`peak concurrency ${b.peak} exceeded the cap of 3`);
    if (b.peak < 2) fail(`expected some parallelism, peak=${b.peak}`);
    process.stdout.write(`PASS  concurrency cap: peak=${b.peak} <= 3 across 10 guests\n`);
  }

  process.exit(failed ? 1 : 0);
}

void main();
