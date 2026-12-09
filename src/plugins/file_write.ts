// Built-in plugin: write a file (or several) on the runner, content inlined in the plan. Declares
// file.write effects so the engine knows what it drops.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.file_write",
  inputs: z.object({
    path: z.string(),
    content: z.string(),
    mode: z.number().default(0o644),
  }),
  outputs: z.object({ path: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "file.write", path: i.path }],
  async run(ctx, i) {
    ctx.log.step(`write ${i.path} (${i.content.length} bytes)`);
    if (ctx.dryRun) return { path: i.path, bytes: i.content.length };
    await ctx.fs.write(i.path, i.content);
    if ((i.mode ?? 0o644) !== 0o644) await ctx.sh(`chmod ${(i.mode ?? 0o644).toString(8)} ${i.path}`);
    ctx.log.done(`wrote ${i.path}`);
    return { outputs: { path: i.path, bytes: i.content.length }, effects: [{ kind: "file.write", path: i.path, bytes: i.content.length }] };
  },
});
