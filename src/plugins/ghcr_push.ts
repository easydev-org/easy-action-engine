// Built-in plugin: push an artifact to GHCR specifically (sugar over oci.push, registry fixed to ghcr.io).
// `image` is "owner/name" (or bare "name" -> owner/name from GITHUB_REPOSITORY); `tag` is the tag.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";
import type { Effect } from "../effects.ts";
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
  type: "ghcr.push",
  inputs: z.object({
    src: z.string(),
    image: z.string(),
    tag: z.string(),
    tokenEnv: z.string().default("GITHUB_TOKEN"),
  }),
  outputs: z.object({ ref: z.string(), digest: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "oci.push", ref: ghcrRef(i.image, i.tag) }],
  requires: ["oci"],
  async run(ctx, i) {
    const ref = ghcrRef(i.image, i.tag ?? "latest");
    ctx.log.step(`ghcr push → ${ref}`);
    if (ctx.dryRun) return { ref, digest: "", bytes: 0 };
    const r = await ctx.oci.push(i.src, ref, {
      onProgress: (p) => ctx.log.progress(p.ratio, p.rate, `${human(p.sent)}/${human(p.total)}`),
    });
    const eff: Effect = { kind: "oci.push", ref: r.ref, digest: r.digest, bytes: r.bytes };
    ctx.log.done(`pushed ${r.digest.slice(0, 19)} (${human(r.bytes)})`);
    return { outputs: { ref: r.ref, digest: r.digest, bytes: r.bytes }, effects: [eff] };
  },
});
