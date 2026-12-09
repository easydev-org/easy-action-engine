// Script execution, split by LANGUAGE NAMESPACE (python.script / node.script / bash.script). Each is
// the same engine with the interpreter and extension FIXED by its namespace, so a plan reads
// `python.script({ code })` and never passes a `lang`. Files with an explicit `file` run as-is.
// (No pwsh: we build for Linux only.)
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

function makeScript(type: string, interp: string, ext: string, platforms: import("../step.ts").Platform[] = ["linux"]) {
  return defineStep({
    type,
    inputs: z.object({
      code: z.string().optional(),
      file: z.string().optional(), // a script already on the runner; wins over `code`
      args: z.array(z.string()).default([]),
      cwd: z.string().optional(),
    }),
    outputs: z.object({ code: z.number(), stdout: z.string() }),
    effects: (i) => [{ kind: "opaque", note: `${type} ${i.file ?? "(inline)"}` }],
    platforms,
    async run(ctx, i) {
      if (!i.code && !i.file) throw new Error(`${type} needs code or file`);
      ctx.log.step(`${interp} ${i.file ?? "<inline>"}`);
      if (ctx.dryRun) {
        ctx.log.line("(dry-run: not executed)");
        return { code: 0, stdout: "" };
      }
      const args = (i.args ?? []).map(shq).join(" ");
      let cmd: string;
      if (i.file) {
        cmd = `${interp} ${shq(i.file)} ${args}`.trim();
      } else {
        const tmp = `${process.env.RUNNER_TEMP ?? "/tmp"}/eae-${Date.now()}.${ext}`;
        await ctx.fs.write(tmp, i.code!);
        cmd = `${interp} ${shq(tmp)} ${args}`.trim();
      }
      const r = await ctx.sh(cmd, { ...(i.cwd ? { cwd: i.cwd } : {}), onLine: (l) => ctx.log.line(l) });
      const out = await r.stdout();
      ctx.log.done(`exit ${r.code}`);
      return { code: r.code, stdout: out };
    },
  });
}

export const pythonScript = makeScript("python.script", "python3", "py", ["linux", "macos", "windows"]);
export const nodeScript = makeScript("node.script", "node", "js", ["linux", "macos", "windows"]);
export const bashScript = makeScript("bash.script", "bash", "sh", ["linux", "macos", "windows"]);

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
