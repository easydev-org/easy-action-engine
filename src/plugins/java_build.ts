// Built-in plugin: Java build via gradle or maven (choose with tool).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "java.build",
  inputs: z.object({
    tool: z.enum(["gradle", "maven"]).default("gradle"),
    dir: z.string().default("."),
    tasks: z.array(z.string()).default(["build"]),
    wrapper: z.boolean().default(true), // prefer ./gradlew / ./mvnw when present
  }),
  outputs: z.object({ code: z.number() }),
  effects: (i) => [{ kind: "file.write", path: `${i.dir ?? "."}/build` }],
  requires: [], // checked per tool below (mvn vs gradle)
  async run(ctx, i) {
    ctx.log.step(`${i.tool} ${(i.tasks ?? []).join(" ")} (${i.dir ?? "."})`);
    if (ctx.dryRun) return { code: 0 };
    // Capability: fail clearly (and let the test harness SKIP) if the chosen tool is absent.
    const bin = i.tool === "gradle" ? "gradle" : "mvn";
    const have = await ctx.sh(`command -v ${bin} >/dev/null 2>&1`);
    if (have.code !== 0) throw new Error(`local runner lacks capability: ${bin} (step java.build)`);
    const t = (i.tasks ?? ["build"]).map(shq).join(" ");
    const cmd =
      i.tool === "gradle"
        ? `( [ -x ./gradlew ] && ./gradlew ${t} || gradle ${t} )`
        : `( [ -x ./mvnw ] && ./mvnw ${t} || mvn ${t} )`;
    const r = await ctx.sh(`cd ${shq(i.dir ?? ".")} && ${cmd}`, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`${i.tool} failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0 };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
