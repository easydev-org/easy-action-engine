// Built-in plugin: which paths changed? Outputs `changed` (bool) + `files` (string[]). Precise enough
// to gate on ONE file: `.stepIf(includes(ch.ref("files"), "api/user.proto"), …)` or paths:["api/user.proto"].
//
// Read-only: unions the diffs against a base ref, the staged/unstaged working tree, and untracked files,
// so it sees committed, staged, modified AND brand-new files (a fresh .proto has no "diff").
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "git.changed",
  inputs: z.object({
    paths: z.array(z.string()).default(["**/*.proto"]), // git pathspecs (a single file is fine)
    // "event" (default) = diff since the triggering event (push BEFORE/PR merge-base/HEAD^);
    // or an explicit ref like "origin/main", "HEAD~3", a tag.
    against: z.string().default("event"),
  }),
  outputs: z.object({ changed: z.boolean(), files: z.array(z.string()) }),
  effects: () => [],
  requires: ["git"],
  async run(ctx, i) {
    const specs = (i.paths ?? ["**/*.proto"]).map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(" ");
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
    let base = i.against ?? "event";
    if (base === "event") {
      const ev = env.GITHUB_EVENT_NAME ?? "";
      if (ev === "pull_request" || ev === "pull_request_target") {
        const b = env.GITHUB_BASE_REF || "main";
        base = `$(git merge-base origin/${b} HEAD 2>/dev/null || echo origin/${b})`;
      } else if (ev === "push" && env.GITHUB_EVENT_BEFORE && !/^0+$/.test(env.GITHUB_EVENT_BEFORE)) {
        base = env.GITHUB_EVENT_BEFORE;
      } else {
        base = "$(git rev-parse HEAD^ 2>/dev/null || echo HEAD)";
      }
    }
    ctx.log.step(`git changed? ${specs} (vs ${base})`);
    if (ctx.dryRun) return { changed: true, files: [] };
    // Union of diffs; `|| true` so a missing base ref (shallow clone / root commit) does not abort.
    const cmd =
      `L=${base}; { git diff --name-only $L..HEAD -- ${specs} 2>/dev/null || true; ` +
      `git diff --name-only -- ${specs} 2>/dev/null || true; ` +
      `git diff --cached --name-only -- ${specs} 2>/dev/null || true; ` +
      `git ls-files --others --exclude-standard -- ${specs} 2>/dev/null || true; } | sort -u`;
    const r = await ctx.sh(cmd, { onLine: (l) => l && ctx.log.line(l) });
    const files = (await r.stdout()).trim().split("\n").filter(Boolean);
    const changed = files.length > 0;
    ctx.log.done(changed ? `${files.length} file(s) changed` : "no changes");
    return { changed, files };
  },
});
