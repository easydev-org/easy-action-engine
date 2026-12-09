// Built-in plugin: upload/download a GitHub Release asset via `gh`. Declares artifact/network effects.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "github.release",
  inputs: z.object({
    action: z.enum(["upload", "download"]),
    repo: z.string().default(""), // owner/name; default: current repo (gh infers)
    tag: z.string(),
    files: z.array(z.string()).default([]), // upload: files/globs
    asset: z.string().optional(), // download: asset name (or glob)
    dir: z.string().default("."), // download: extract/place here
    tokenEnv: z.string().default("GH_TOKEN"),
    overwrite: z.boolean().default(true),
  }),
  outputs: z.object({ urls: z.array(z.string()) }),
  effects: (i) =>
    i.action === "upload"
      ? [{ kind: "artifact.put", name: `${i.tag}` }, { kind: "net.egress", host: "uploads.github.com" }, { kind: "secret.read", name: i.tokenEnv ?? "GH_TOKEN" }]
      : [{ kind: "artifact.get", name: `${i.tag}` }, { kind: "net.egress", host: "github.com" }, { kind: "secret.read", name: i.tokenEnv ?? "GH_TOKEN" }],
  requires: ["gh"],
  async run(ctx, i) {
    ctx.log.step(`release ${i.action} ${i.tag}`);
    if (ctx.dryRun) return { urls: [] };
    const repo = i.repo ? `--repo ${shq(i.repo)} ` : "";
    const tok = ctx.secret(i.tokenEnv ?? "GH_TOKEN");
    const env = `GH_TOKEN=${shq(tok)} `;
    let cmd: string;
    if (i.action === "upload") {
      if (!(i.files ?? []).length) throw new Error("release upload needs files");
      const ow = i.overwrite ? "--clobber " : "";
      cmd = `${env}gh release upload ${shq(i.tag ?? "latest")} ${(i.files ?? []).map(shq).join(" ")} ${ow}${repo}`.trim();
    } else {
      const pat = i.asset ? `--pattern ${shq(i.asset)} ` : "";
      cmd = `mkdir -p ${shq(i.dir ?? ".")} && ${env}gh release download ${shq(i.tag ?? "latest")} ${pat}--dir ${shq(i.dir ?? ".")} ${repo}`.trim();
    }
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`release ${i.action} failed (${r.code})`);
    ctx.log.done("ok");
    return { urls: [] };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
