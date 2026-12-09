// Built-in plugin: Go build/test via the runner's `go` (the runner's go).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "go.build",
  inputs: z.object({
    dir: z.string().default("."),
    action: z.enum(["build", "test", "vet", "install"]).default("build"),
    packages: z.string().default("./..."),
    output: z.string().optional(),
    tags: z.array(z.string()).default([]),
  }),
  outputs: z.object({ code: z.number() }),
  effects: (i) => (i.output ? [{ kind: "file.write", path: i.output }] : []),
  requires: ["go"],
  async run(ctx, i) {
    ctx.log.step(`go ${i.action} ${i.packages} (${i.dir ?? "."})`);
    if (ctx.dryRun) return { code: 0 };
    const cd = `cd ${shq(i.dir ?? ".")} && `;
    const tags = (i.tags ?? []).length ? `-tags ${shq((i.tags ?? []).join(","))} ` : "";
    const out = i.action === "build" && i.output ? `-o ${shq(i.output)} ` : "";
    const r = await ctx.sh(`${cd}go ${i.action} ${tags}${out}${i.packages}`, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`go ${i.action} failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0 };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
