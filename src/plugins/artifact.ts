// Built-in plugin: move files into / out of the run's artifact store (ctx.artifact), so a later task or a
// later step can consume what an earlier one produced. Backed by the backend: on a runner this pulls the
// files back over the agent into ./artifacts/<name>/, and restores them to the runner from there.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.artifact",
  inputs: z.object({
    action: z.enum(["put", "get"]),
    name: z.string(), // the artifact bundle name
    paths: z.array(z.string()).default([]), // put: runner paths to store
    dst: z.string().default("."), // get: where on the runner to restore
  }),
  outputs: z.object({ name: z.string(), bytes: z.number() }),
  effects: (i) =>
    i.action === "put"
      ? [{ kind: "artifact.put", name: i.name }]
      : [{ kind: "artifact.get", name: i.name }],
  async run(ctx, i) {
    ctx.log.step(`artifact ${i.action} ${i.name}`);
    if (ctx.dryRun) return { name: i.name, bytes: 0 };
    if (i.action === "put") {
      if (!(i.paths ?? []).length) throw new Error("core.artifact put needs paths");
      const r = await ctx.artifact.put(i.name, i.paths ?? []);
      ctx.log.done(`${r.bytes} bytes`);
      return { name: r.name, bytes: r.bytes };
    }
    const r = await ctx.artifact.get(i.name, i.dst ?? ".");
    ctx.log.done(`→ ${r.path}`);
    return { name: r.name, bytes: 0 };
  },
});
