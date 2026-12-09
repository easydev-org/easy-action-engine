// Built-in plugin: boot a disk on the runner's hypervisor and assert on the console. Streams console
// lines. Booting is not a "listed" side effect but consumes kvm/cpu, so it is opaque.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "qemu.boot",
  inputs: z.object({
    kernel: z.string(),
    append: z.string(),
    disk: z.string().optional(),
    assert: z.array(z.string()).default([]),
    timeoutSec: z.number().default(180),
  }),
  outputs: z.object({ ok: z.boolean(), console: z.string() }),
  effects: () => [{ kind: "opaque", note: "boot a VM (kvm/cpu)" }],
  requires: ["kvm"],
  async run(ctx, i) {
    ctx.log.step(`boot ${i.kernel}`);
    if (ctx.dryRun) {
      for (const a of (i.assert ?? [])) ctx.log.line(`(dry-run: would wait for console "${a}")`);
      return { ok: true, console: "" };
    }
    const args = [
      "easy-hypervisor", "boot",
      "--kernel", i.kernel,
      "--append", i.append,
      ...(i.disk ? ["--disk", i.disk] : []),
      ...(i.assert ?? []).flatMap((a) => ["--wait", a]),
      "--timeout", String(i.timeoutSec),
    ].map(shellQuote).join(" ");
    const r = await ctx.sh(args, { onLine: (l) => ctx.log.line(`console: ${l}`) });
    const out = await r.stdout();
    ctx.log.done(r.code === 0 ? "booted ✓" : `boot failed (exit ${r.code})`);
    return { ok: r.code === 0, console: out };
  },
});

function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
