// Built-in plugin: .NET build/test via `dotnet` (the SDK is preinstalled on hosted runners).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "dotnet.build",
  inputs: z.object({
    dir: z.string().default("."),
    action: z.enum(["build", "test", "publish", "pack"]).default("build"),
    configuration: z.enum(["Debug", "Release"]).default("Release"),
    project: z.string().optional(),
    args: z.array(z.string()).default([]),
  }),
  outputs: z.object({ code: z.number() }),
  effects: (i) => [{ kind: "file.write", path: `${i.dir ?? "."}/bin` }],
  requires: ["dotnet"],
  async run(ctx, i) {
    ctx.log.step(`dotnet ${i.action} -c ${i.configuration}`);
    if (ctx.dryRun) return { code: 0 };
    const proj = i.project ? shq(i.project) : "";
    const args = (i.args ?? []).map(shq).join(" ");
    const r = await ctx.sh(
      `cd ${shq(i.dir ?? ".")} && dotnet ${i.action} -c ${i.configuration} ${proj} ${args}`.trim(),
      { onLine: (l) => ctx.log.line(l) },
    );
    if (r.code !== 0) throw new Error(`dotnet ${i.action} failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0 };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
