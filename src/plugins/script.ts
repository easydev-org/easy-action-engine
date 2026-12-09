// Built-in plugin: run a COMPLETE script (not a shell line) with a named interpreter on the runner.
// The runner agent selects the interpreter; this writes the script to a temp file and executes it.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.script",
  inputs: z.object({
    lang: z.enum(["python3", "python", "node", "bash", "sh", "pwsh", "powershell"]),
    code: z.string().optional(),
    file: z.string().optional(), // path to a script already on the runner; wins over `code`
    args: z.array(z.string()).default([]),
    cwd: z.string().optional(),
  }),
  outputs: z.object({ code: z.number(), stdout: z.string() }),
  effects: (i) => [{ kind: "opaque", note: `script ${i.lang} ${i.file ?? "(inline)"}` }],
  async run(ctx, i) {
    if (!i.code && !i.file) throw new Error("script needs code or file");
    ctx.log.step(`${i.lang} ${i.file ?? "<inline>"}`);
    if (ctx.dryRun) {
      ctx.log.line("(dry-run: not executed)");
      return { code: 0, stdout: "" };
    }
    let cmd: string;
    if (i.file) {
      cmd = `${i.lang} ${i.file} ${(i.args ?? []).map(shq).join(" ")}`.trim();
    } else {
      // materialize the inline code into a temp file, then run it
      const ext = i.lang === "node" ? "js" : i.lang.startsWith("python") ? "py" : "sh";
      const tmp = `$RUNNER_TEMP/eae-${Date.now()}.${ext}`;
      await ctx.fs.write(tmp, i.code!);
      cmd = `${i.lang} ${tmp} ${(i.args ?? []).map(shq).join(" ")}`.trim();
    }
    const r = await ctx.sh(cmd, {
      ...(i.cwd ? { cwd: i.cwd } : {}),
      onLine: (l) => ctx.log.line(l),
    });
    const out = await r.stdout();
    ctx.log.done(`exit ${r.code}`);
    return { code: r.code, stdout: out };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
