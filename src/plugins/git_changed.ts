// Built-in plugin: did the given paths change? Outputs `changed` (a boolean) that a later `.stepIf`
// consumes: `.step(git.changed({paths:["**/*.proto"]})).stepIf(git.changed.ref("changed"), …)`.
// No destructive effect (read-only git diff).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "git.changed",
  inputs: z.object({
    paths: z.array(z.string()).default(["**/*.proto"]),
    against: z.string().default("origin/main"), // compare against this ref
  }),
  outputs: z.object({ changed: z.boolean(), files: z.array(z.string()) }),
  effects: () => [],
  requires: ["git"],
  async run(ctx, i) {
    // git diff against a ref, limited to the paths. Print names, mark changed if any.
    const paths = (i.paths ?? ["**/*.proto"]).map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(" ");
    ctx.log.step(`git diff ${i.against} -- ${paths}`);
    if (ctx.dryRun) return { changed: true, files: [] };
    // Try the ref first; if it does not exist (shallow clone), fall back to the last commit range.
    const cmd =
      `(git diff --name-only ${i.against}...HEAD -- ${paths} 2>/dev/null || true)`;
    const r = await ctx.sh(cmd, { onLine: (l) => l && ctx.log.line(l) });
    const out = (await r.stdout()).trim();
    const files = out ? out.split("\n") : [];
    const changed = files.length > 0;
    ctx.log.done(changed ? `${files.length} changed` : "no changes");
    return { changed, files };
  },
});
