// Built-in plugin: create a branch from the current working tree, commit, and push. Declares git.push
// (the engine can delete that branch on failure). Idempotent: forces the branch, and if nothing changed
// it reports `committed:false` and does NOT push (so `.stepIf(...)` can chain off it).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "git.commit",
  inputs: z.object({
    branch: z.string(),
    message: z.string(),
    dir: z.string().default("."),
    user: z.string().default("ci@easydev.org"),
    paths: z.array(z.string()).optional(), // git add these (default: -A)
    tokenEnv: z.string().default("GH_TOKEN"),
  }),
  outputs: z.object({ branch: z.string(), committed: z.boolean() }),
  effects: (i) => [{ kind: "git.push", branch: i.branch }, { kind: "secret.read", name: i.tokenEnv ?? "GH_TOKEN" }],
  requires: ["git"],
  async run(ctx, i) {
    ctx.log.step(`commit → ${i.branch}`);
    if (ctx.dryRun) return { branch: i.branch, committed: true };
    const cd = `cd ${shq(i.dir ?? ".")} && `;
    const add = i.paths?.length ? i.paths.map(shq).join(" ") : "-A";
    // Stage, and check whether anything is actually staged.
    await ctx.sh(`${cd}git add ${add}`);
    const diff = await ctx.sh(`${cd}git diff --cached --quiet; echo $?`);
    const staged = (await diff.stdout()).trim() !== "0";
    if (!staged) {
      ctx.log.done("nothing to commit");
      return { branch: i.branch, committed: false };
    }
    await ctx.sh(`${cd}git checkout -B ${shq(i.branch)}`);
    const r = await ctx.sh(
      `${cd}git -c user.name=ci -c user.email=${shq(i.user ?? "ci@easydev.org")} commit -m ${shq(i.message)}`,
      { onLine: (l) => ctx.log.line(l) },
    );
    if (r.code !== 0) throw new Error(`commit failed (${r.code})`);
    // Resolve owner/repo from origin, then push with the token in the URL (no helper needed).
    const urlOut = await ctx.sh(`${cd}git remote get-url origin`);
    const origin = (await urlOut.stdout()).trim();
    const m = origin.match(/github\.com[:/]([^/]+)\/([^/.\s]+)/);
    if (!m) throw new Error(`cannot parse origin: ${origin}`);
    const tok = ctx.secret(i.tokenEnv ?? "GH_TOKEN");
    const pushUrl = `https://x-access-token:${tok}@github.com/${m[1]}/${m[2]}.git`;
    const push = await ctx.sh(`${cd}git push -f ${shq(pushUrl)} HEAD:${shq(i.branch)}`, {
      onLine: (l) => ctx.log.line(l),
    });
    if (push.code !== 0) throw new Error(`push failed (${push.code})`);
    ctx.log.done(`pushed ${i.branch}`);
    return { outputs: { branch: i.branch, committed: true }, effects: [{ kind: "git.push", branch: i.branch }] };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
