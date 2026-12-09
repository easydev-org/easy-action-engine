// Built-in plugin: check out / clone source on the runner. Declares no destructive effect; network.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.checkout",
  inputs: z.object({
    repo: z.string(), // "owner/name" or a full URL
    ref: z.string().default("main"),
    dir: z.string().optional(),
    depth: z.number().default(1),
    token: z.string().optional(), // for private repos; else public https clone
  }),
  outputs: z.object({ dir: z.string() }),
  effects: () => [{ kind: "net.egress", host: "github.com" }],
  requires: ["git"],
  async run(ctx, i) {
    const dir = i.dir ?? i.repo.split("/").pop() ?? "repo";
    const url = i.repo.includes("://") ? i.repo : `https://github.com/${i.repo}.git`;
    const auth = i.token ? url.replace("https://", `https://x-access-token:${i.token}@`) : url;
    ctx.log.step(`clone ${i.repo}@${i.ref} → ${dir}`);
    if (ctx.dryRun) return { dir };
    const cmd = `git clone --depth ${(i.depth ?? 1)} --branch ${shq(i.ref ?? "main")} ${shq(auth)} ${shq(dir)}`;
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`checkout failed (${r.code})`);
    ctx.log.done(`done → ${dir}`);
    return { dir };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
