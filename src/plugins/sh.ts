// Built-in plugin: run a shell line on the runner, streamed. OPAQUE side effect (arbitrary code).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.sh",
  inputs: z.object({
    run: z.string(),
    cwd: z.string().optional(),
    env: z.record(z.string()).optional(),
  }),
  outputs: z.object({ code: z.number(), stdout: z.string() }),
  effects: (i) => [{ kind: "opaque", note: `sh: ${i.run.slice(0, 80)}` }],
  // bash exists on every GitHub runner (Linux/macOS natively; Windows via git-bash) — so a shell step can
  // run on any of them. This is what lets a plan target windows-*/macos-* runners too.
  platforms: ["linux", "macos", "windows"],
  async run(ctx, i) {
    ctx.log.step(i.run);
    if (ctx.dryRun) {
      ctx.log.line("(dry-run: not executed)");
      return { code: 0, stdout: "" };
    }
    const r = await ctx.sh(i.run, {
      ...(i.cwd !== undefined ? { cwd: i.cwd } : {}),
      ...(i.env !== undefined ? { env: i.env } : {}),
      onLine: (l) => ctx.log.line(l),
    });
    const out = await r.stdout();
    ctx.log.done(`exit ${r.code}`);
    return { code: r.code, stdout: out };
  },
});
