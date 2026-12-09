// Built-in plugin: download a URL to a file on the runner (with progress from Content-Length).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";
import { human, shellQ } from "../util.ts";

export default defineStep({
  type: "core.download",
  inputs: z.object({
    url: z.string().url(),
    dst: z.string(),
    sha256: z.string().optional(),
  }),
  outputs: z.object({ path: z.string(), bytes: z.number() }),
  effects: (i) => [{ kind: "net.egress", host: new URL(i.url).host }],
  async run(ctx, i) {
    ctx.log.step(`download ${i.url}`);
    if (ctx.dryRun) return { path: i.dst, bytes: 0 };
    // curl -L --retry, print its own progress to stderr; we summarize on completion.
    const sum = i.sha256 ? ` && echo ${shellQ(i.sha256 + "  " + i.dst)} | sha256sum -c -` : "";
    const r = await ctx.sh(`curl -fL --retry 3 -o ${shellQ(i.dst)} ${shellQ(i.url)}${sum}`, {
      onLine: (l) => ctx.log.line(l),
    });
    if (r.code !== 0) throw new Error(`download failed (${r.code})`);
    const st = await ctx.sh(`stat -c %s ${shellQ(i.dst)} 2>/dev/null || wc -c < ${shellQ(i.dst)}`);
    const bytes = Number((await st.stdout()).trim()) || 0;
    ctx.log.done(`saved ${human(bytes)}`);
    return { path: i.dst, bytes };
  },
});
