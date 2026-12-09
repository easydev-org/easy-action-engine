// Built-in plugin: open (or reuse) a pull request via `gh`. Idempotent: if a PR for the head branch
// exists, it returns that PR's URL instead of failing "already exists".
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "github.pr_open",
  inputs: z.object({
    base: z.string().default("main"),
    head: z.string(),
    title: z.string(),
    body: z.string().default("Automated by easy-action-engine."),
    draft: z.boolean().default(false),
    dir: z.string().default("."),
    tokenEnv: z.string().default("GH_TOKEN"),
  }),
  outputs: z.object({ url: z.string(), number: z.number() }),
  effects: (i) => [
    { kind: "pr.open", head: i.head, base: i.base ?? "main" },
    { kind: "net.egress", host: "api.github.com" },
    { kind: "secret.read", name: i.tokenEnv ?? "GH_TOKEN" },
  ],
  requires: ["gh", "git"],
  async run(ctx, i) {
    ctx.log.step(`PR ${i.head} → ${i.base}`);
    if (ctx.dryRun) return { url: "", number: 0 };
    const cd = `cd ${shq(i.dir ?? ".")} && `;
    const tok = ctx.secret(i.tokenEnv ?? "GH_TOKEN");
    const env = `GH_TOKEN=${shq(tok)}`;
    const draft = (i.draft ?? false) ? "--draft " : "";
    const create =
      `${cd}${env} gh pr create --base ${shq(i.base ?? "main")} --head ${shq(i.head)} --title ${shq(i.title)} --body ${shq(i.body ?? "")} ${draft}`.trim();
    // Create, or if it already exists, read it back.
    const view = `${cd}${env} gh pr view ${shq(i.head)} --json url,number`;
    const r = await ctx.sh(`${create} 2>/dev/null || ${view}`, { onLine: (l) => l && ctx.log.line(l) });
    const out = (await r.stdout()).trim();
    let url = "";
    let number = 0;
    // `gh pr create` prints the URL; `gh pr view --json` prints JSON — handle both.
    const brace = out.indexOf("{");
    if (brace >= 0) {
      try {
        const j = JSON.parse(out.slice(brace)) as { url?: string; number?: number };
        url = j.url ?? "";
        number = j.number ?? 0;
      } catch {
        /* fall through */
      }
    } else {
      url = out.split("\n").pop() ?? "";
    }
    if (!url) throw new Error(`could not open/find PR for ${i.head}`);
    ctx.log.done(`PR ${number ? "#" + number : ""} ${url}`);
    return { outputs: { url, number }, effects: [{ kind: "pr.open", head: i.head, base: i.base ?? "main", url }] };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
