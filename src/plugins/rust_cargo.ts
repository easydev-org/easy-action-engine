// Built-in plugin: Rust via cargo.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "rust.cargo",
  inputs: z.object({
    dir: z.string().default("."),
    action: z.enum(["build", "test", "clippy", "fmt", "run"]).default("build"),
    release: z.boolean().default(false),
    args: z.array(z.string()).default([]),
  }),
  outputs: z.object({ code: z.number() }),
  effects: (i) => [{ kind: "file.write", path: `${i.dir ?? "."}/target` }],
  requires: ["cargo"],
  async run(ctx, i) {
    ctx.log.step(`cargo ${i.action} ${i.release ? "--release" : ""} (${i.dir ?? "."})`);
    if (ctx.dryRun) return { code: 0 };
    const rel = i.release ? "--release " : "";
    const args = (i.args ?? []).map(shq).join(" ");
    const r = await ctx.sh(`cd ${shq(i.dir ?? ".")} && cargo ${i.action} ${rel}${args}`.trim(), {
      onLine: (l) => ctx.log.line(l),
    });
    if (r.code !== 0) throw new Error(`cargo ${i.action} failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0 };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
