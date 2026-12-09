// Built-in plugin: assert a condition on the runner; FAILS the plan if it does not hold. Useful as the
// final gate of a smoke phase (e.g. "the service answers", "this file exists").
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.assert",
  inputs: z.object({
    run: z.string(), // a shell line that must exit 0
    message: z.string().default("assertion failed"),
  }),
  outputs: z.object({ ok: z.boolean() }),
  effects: (i) => [{ kind: "opaque", note: `assert: ${i.run.slice(0, 80)}` }],
  async run(ctx, i) {
    ctx.log.step(`assert ${i.run}`);
    if (ctx.dryRun) return { ok: true };
    const r = await ctx.sh(i.run, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) {
      const out = await r.stdout();
      throw new Error(`${i.message} (exit ${r.code})${out ? "\n" + out.slice(-800) : ""}`);
    }
    ctx.log.done("ok");
    return { ok: true };
  },
});
