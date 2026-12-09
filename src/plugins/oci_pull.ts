// Built-in plugin: fetch an OCI artifact to a path, streaming progress.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";
import { human } from "../util.ts";

export default defineStep({
  type: "oci.pull",
  inputs: z.object({
    ref: z.string(),
    dst: z.string(),
    tokenEnv: z.string().default("GITHUB_TOKEN"),
  }),
  outputs: z.object({ ref: z.string(), path: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "oci.pull", ref: i.ref }],
  requires: ["oci"],
  async run(ctx, i) {
    ctx.log.step(`pull ← ${i.ref}`);
    if (ctx.dryRun) {
      ctx.log.line(`(dry-run: would pull to ${i.dst})`);
      return { ref: i.ref, path: i.dst, bytes: 0 };
    }
    const r = await ctx.oci.pull(i.ref, i.dst, {
      onProgress: (p) => ctx.log.progress(p.ratio, p.rate, `${human(p.got)}/${human(p.total)}`),
    });
    ctx.log.done(`pulled (${human(r.bytes)})`);
    return { outputs: { ref: r.ref, path: r.path, bytes: r.bytes }, effects: [{ kind: "oci.pull", ref: r.ref, bytes: r.bytes }] };
  },
});
