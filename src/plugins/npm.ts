// Built-in plugin: install npm packages / run npm ci. Uses the runner's node.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "node.npm",
  inputs: z.object({
    dir: z.string().default("."),
    ci: z.boolean().default(true), // npm ci when a lockfile exists, else npm install
    install: z.array(z.string()).default([]), // extra global-ish packages (npm i <pkgs>)
    script: z.string().optional(), // run an npm script (npm run <script>)
  }),
  outputs: z.object({ code: z.number() }),
  effects: () => [{ kind: "net.egress", host: "registry.npmjs.org" }],
  requires: ["node"],
  async run(ctx, i) {
    ctx.log.step(`npm ${i.script ? "run " + i.script : "install"} in ${i.dir ?? "."}`);
    if (ctx.dryRun) return { code: 0 };
    const cd = `cd ${shq(i.dir ?? ".")} && `;
    let cmd: string;
    if (i.script) {
      cmd = `${cd}npm run ${shq(i.script ?? "")}`;
    } else if ((i.install ?? []).length) {
      cmd = `${cd}npm install ${(i.install ?? []).map(shq).join(" ")}`;
    } else if (i.ci) {
      cmd = `${cd}( [ -f package-lock.json ] && npm ci || npm install ) --no-audit --no-fund`;
    } else {
      cmd = `${cd}npm install --no-audit --no-fund`;
    }
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`npm failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0 };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
