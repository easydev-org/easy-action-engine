// Built-in plugin: run a RESIDENT (foreground, long-lived) process on THIS runner — the step IS the
// console/service. Unlike a normal step that returns, this blocks: the runner stays occupied while the
// process serves (e.g. a ghactrl agent that an outside operator drives, or a daemon). It streams output,
// optionally publishes a local port (server.listen), and ends when the process exits OR `maxSeconds`
// elapses OR the runner receives SIGTERM (job cancel). This is what makes "resident runner" expressible.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "run.resident",
  inputs: z.object({
    // The command to keep running in the foreground (shell line). It is killed when this step ends.
    run: z.string(),
    cwd: z.string().optional(),
    env: z.record(z.string()).default({}),
    // Stop after this many seconds (0 = no cap; the runner/job timeout still bounds it). Mirrors an
    // action's `max-runtime`/`max-seconds`.
    maxSeconds: z.number().default(0),
    // A local port this process serves — declared so the engine knows the runner publishes it.
    port: z.number().optional(),
    proto: z.enum(["http", "tcp"]).default("http"),
    // Grace period between SIGTERM and SIGKILL when stopping.
    killGraceSec: z.number().default(10),
  }),
  outputs: z.object({ code: z.number(), seconds: z.number() }),
  effects: (i) => [
    { kind: "opaque", note: `resident: ${i.run.slice(0, 60)}` },
    ...(i.port ? [{ kind: "server.listen" as const, port: i.port, proto: i.proto ?? "http" }] : []),
  ],
  hostMutation: true, // occupies the runner + may open a port; only ever runs on a throwaway runner
  // Generous: a console legitimately stays for the whole job. The job's timeout-minutes is the real cap.
  timeoutSec: 0,
  async run(ctx, i) {
    ctx.log.step(`resident: ${i.run}` + (i.maxSeconds ? ` (max ${i.maxSeconds}s)` : ""));
    if (ctx.dryRun) {
      ctx.log.line("(dry-run: would run in the foreground until exit/maxSeconds)");
      return { code: 0, seconds: 0 };
    }
    const envPrefix = Object.entries(i.env ?? {})
      .map(([k, v]) => `${shq(k)}=${shq(v)}`)
      .join(" ");
    const cd = i.cwd ? `cd ${shq(i.cwd)} && ` : "";
    // Run the command in the foreground; wrap with `timeout` when a cap is set so it self-terminates.
    const core = `${envPrefix ? envPrefix + " " : ""}${i.run}`;
    // IMPORTANT: wrap the WHOLE command in `bash -c` so `timeout` controls the entire process group
    // (otherwise a `;` in the command escapes the timeout). -k sends KILL after a grace period.
    const grace = Math.max(1, i.killGraceSec ?? 10);
    const runExpr =
      i.maxSeconds && i.maxSeconds > 0
        ? `timeout -k ${grace} -s TERM ${i.maxSeconds} bash -c ${shq(core)}`
        : `bash -c ${shq(core)}`;
    // 124 = `timeout` fired (expected when maxSeconds reached); 143/137 = SIGTERM/SIGKILL (job cancel).
    const script = `${cd}${runExpr}; rc=$?; exit $rc`;
    const t0 = Date.now();
    const r = await ctx.sh(script, { onLine: (l) => ctx.log.line(l) });
    const seconds = Math.round((Date.now() - t0) / 1000);
    // 124 (timeout reached) and 143 (SIGTERM) are clean stops, not failures.
    const ok = r.code === 0 || r.code === 124 || r.code === 143 || r.code === 137;
    ctx.log.done(`resident ended (exit ${r.code}, ${seconds}s)`);
    return { code: r.code, seconds };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+*-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
