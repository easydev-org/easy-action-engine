// A PLUGIN — one file, no npm publish. To share it across repos, commit it to a repo and load it with
// `uses("owner/repo@ref:path/to/this.ts")`. It imports ONLY from the engine package, so it works from any
// repo that depends on easy-action-engine.
import { defineStep, z } from "easy-action-engine";

export default defineStep({
  type: "deploy",
  inputs: z.object({ dir: z.string(), namespace: z.string().default("default") }),
  outputs: z.object({ deployed: z.boolean() }),
  effects: (i) => [{ kind: "opaque", note: `kubectl apply -f ${i.dir}` }],
  requires: ["kubectl"],
  async run(ctx, i) {
    ctx.log.step(`deploy ${i.dir} → ns/${i.namespace}`);
    if (ctx.dryRun) {
      ctx.log.line("(dry-run: not applied)");
      return { deployed: true };
    }
    const r = await ctx.sh(`kubectl apply -n ${i.namespace} -f ${i.dir}`, {
      onLine: (l) => ctx.log.line(l),
    });
    ctx.log.done(r.code === 0 ? "deployed ✓" : `failed (exit ${r.code})`);
    return { deployed: r.code === 0 };
  },
});
