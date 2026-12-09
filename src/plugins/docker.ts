// Built-in plugin: Docker — build an image, run a container, or push. Choose with `action`.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "docker.build",
  inputs: z.object({
    action: z.enum(["build", "run", "push", "pull"]),
    image: z.string().optional(),
    dir: z.string().optional(), // build context
    dockerfile: z.string().optional(),
    args: z.array(z.string()).default([]), // extra args
    detach: z.boolean().default(false),
  }),
  outputs: z.object({ code: z.number(), stdout: z.string() }),
  effects: (i) => {
    if (i.action === "push" && i.image) return [{ kind: "oci.push", ref: i.image }];
    if (i.action === "pull" && i.image) return [{ kind: "oci.pull", ref: i.image }];
    return [{ kind: "opaque", note: `docker ${i.action} ${i.image ?? i.dir ?? ""}` }];
  },
  requires: ["docker"],
  async run(ctx, i) {
    ctx.log.step(`docker ${i.action} ${i.image ?? i.dir ?? ""}`);
    if (ctx.dryRun) {
      ctx.log.line("(dry-run)");
      return { code: 0, stdout: "" };
    }
    const a = i.args ?? []; const extra = a.length ? " " + a.map(shq).join(" ") : "";
    let cmd: string;
    switch (i.action) {
      case "build": {
        if (!i.image) throw new Error("docker build needs image=");
        const df = i.dockerfile ? `-f ${shq(i.dockerfile)} ` : "";
        cmd = `docker build ${df}-t ${shq(i.image)}${extra} ${shq(i.dir ?? ".")}`;
        break;
      }
      case "run":
        if (!i.image) throw new Error("docker run needs image=");
        cmd = `docker run ${i.detach ? "-d " : "--rm "}${shq(i.image)}${extra}`;
        break;
      case "push":
        if (!i.image) throw new Error("docker push needs image=");
        cmd = `docker push ${shq(i.image)}`;
        break;
      case "pull":
        if (!i.image) throw new Error("docker pull needs image=");
        cmd = `docker pull ${shq(i.image)}`;
        break;
    }
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    const out = await r.stdout();
    ctx.log.done(`exit ${r.code}`);
    return { code: r.code, stdout: out };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
