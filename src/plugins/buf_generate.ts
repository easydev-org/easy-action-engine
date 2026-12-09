// Built-in plugin: run `buf generate` (protobuf codegen). Declares file.write (the generated files) and
// network (buf may pull remote plugins/modules from the BSR).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "proto.buf_generate",
  inputs: z.object({
    template: z.string().default("buf.gen.yaml"),
    dir: z.string().default("."),
    lint: z.boolean().default(false), // run `buf lint` first
  }),
  outputs: z.object({ code: z.number(), generated: z.string() }),
  effects: (i) => [
    { kind: "file.write", path: `${i.dir}/**` },
    { kind: "net.egress", host: "buf.build" },
  ],
  requires: ["buf"],
  async run(ctx, i) {
    ctx.log.step(`buf generate (${i.template ?? "buf.gen.yaml"})`);
    if (ctx.dryRun) return { code: 0, generated: "" };
    const cd = `cd ${shq(i.dir ?? ".")} && `;
    if (i.lint) {
      const l = await ctx.sh(`${cd}buf lint`, { onLine: (x) => ctx.log.line(x) });
      if (l.code !== 0) throw new Error("buf lint failed");
    }
    const r = await ctx.sh(`${cd}buf generate --template ${shq(i.template ?? "buf.gen.yaml")}`, { onLine: (x) => ctx.log.line(x) });
    if (r.code !== 0) throw new Error(`buf generate failed (${r.code})`);
    // report which files changed in the working tree (what codegen produced)
    const st = await ctx.sh(`${cd}git status --porcelain`);
    const gen = (await st.stdout()).trim();
    ctx.log.done(gen ? `${gen.split("\n").length} file(s) generated` : "no changes");
    return { code: 0, generated: gen };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
