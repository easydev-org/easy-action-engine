// Built-in plugin: pull an artifact from GHCR specifically (sugar over oci.pull, registry fixed to ghcr.io).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";
import { human } from "../util.ts";

function ghcrRef(image: string, tag: string): string {
  let img = image.replace(/^ghcr\.io\//, "");
  if (!img.includes("/")) {
    const repo = process.env.GITHUB_REPOSITORY ?? "owner/repo";
    img = `${repo.split("/")[0]}/${img}`;
  }
  return `ghcr.io/${img}:${tag}`;
}

export default defineStep({
  type: "ghcr.pull",
  inputs: z.object({
    image: z.string(),
    tag: z.string(),
    dst: z.string(),
    tokenEnv: z.string().default("GITHUB_TOKEN"),
  }),
  outputs: z.object({ ref: z.string(), path: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "oci.pull", ref: ghcrRef(i.image, i.tag) }],
  requires: ["oci"],
  async run(ctx, i) {
    const ref = ghcrRef(i.image, i.tag ?? "latest");
    ctx.log.step(`ghcr pull ← ${ref}`);
    if (ctx.dryRun) return { ref, path: i.dst, bytes: 0 };
    const r = await ctx.oci.pull(ref, i.dst, {
      onProgress: (p) => ctx.log.progress(p.ratio, p.rate, `${human(p.got)}/${human(p.total)}`),
    });
    ctx.log.done(`pulled (${human(r.bytes)})`);
    return { outputs: { ref: r.ref, path: r.path, bytes: r.bytes }, effects: [{ kind: "oci.pull", ref: r.ref, bytes: r.bytes }] };
  },
});
