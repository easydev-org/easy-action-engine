// Built-in plugin: install Python packages (pip). Prefers `uv` if present, else python -m pip.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "python.pip_install",
  inputs: z.object({
    packages: z.array(z.string()).default([]),
    requirements: z.string().optional(), // path to requirements.txt
    upgrade: z.boolean().default(false),
    venv: z.string().optional(), // create a venv at this path and install into it
    indexUrl: z.string().optional(),
  }),
  outputs: z.object({ code: z.number() }),
  effects: () => [{ kind: "net.egress", host: "pypi.org" }],
  requires: ["python"],
  async run(ctx, i) {
    const pkgs = (i.packages ?? []).join(" ");
    ctx.log.step(`pip install ${i.requirements ?? pkgs}`);
    if (ctx.dryRun) return { code: 0 };
    const py = i.venv ? `${i.venv}/bin/python` : "python3";
    const pre = i.venv ? `python3 -m venv ${shq(i.venv)} && ` : "";
    const idx = i.indexUrl ? `-i ${shq(i.indexUrl)}` : "";
    const up = i.upgrade ? "--upgrade" : "";
    const target = i.requirements ? `-r ${shq(i.requirements)}` : pkgs;
    // prefer uv when available (fast); otherwise fall back to pip (the linux runner always has pip).
    const cmd =
      `${pre}(command -v uv >/dev/null 2>&1 && uv pip install --system ${target} 2>/dev/null) || ` +
      `${py} -m pip install --quiet --break-system-packages ${up} ${idx} ${target} || ` +
      `${py} -m pip install --quiet --user ${up} ${idx} ${target}`;
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`pip install failed (${r.code})`);
    ctx.log.done("installed");
    return { code: 0 };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
