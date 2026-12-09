// Built-in plugin: publish an OCI artifact to a registry, streaming byte progress.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";
import type { Effect } from "../effects.ts";
import { human } from "../util.ts";

export default defineStep({
  type: "oci.push",
  inputs: z.object({
    src: z.string(),
    ref: z.string(),
    tokenEnv: z.string().default("GITHUB_TOKEN"),
  }),
  outputs: z.object({ ref: z.string(), digest: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "oci.push", ref: i.ref }],
  requires: ["oci"],
  async run(ctx, i) {
    ctx.log.step(`push → ${i.ref}`);
    if (ctx.dryRun) {
      ctx.log.line(`(dry-run: would push ${i.src})`);
      return { ref: i.ref, digest: "", bytes: 0 };
    }
    const r = await ctx.oci.push(i.src, i.ref, {
      onProgress: (p) => ctx.log.progress(p.ratio, p.rate, `${human(p.sent)}/${human(p.total)}`),
    });
    const eff: Effect = { kind: "oci.push", ref: r.ref, digest: r.digest, bytes: r.bytes };
    ctx.log.done(`pushed ${r.digest.slice(0, 19)} (${human(r.bytes)})`);
    return { outputs: { ref: r.ref, digest: r.digest, bytes: r.bytes }, effects: [eff] };
  },
});
