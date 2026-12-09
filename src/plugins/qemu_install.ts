// Built-in plugin: install QEMU (system emulators + img tools) on a Linux runner via apt. Linux-only by
// design — we build exclusively for ubuntu-26.04 / ubuntu-26.04-arm, so there is NO brew/choco path (and
// in particular Homebrew no longer builds QEMU bottles for Intel macOS, so that route was never viable).
// Declares a file.write effect (packages into the system). Used before qemu.boot.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "qemu.install",
  inputs: z.object({
    packages: z.array(z.string()).default(["qemu-system-x86", "qemu-utils"]),
    aptUpdate: z.boolean().default(true),
  }),
  outputs: z.object({ ok: z.boolean(), version: z.string() }),
  effects: () => [{ kind: "file.write", path: "/usr (system packages)" }, { kind: "net.egress" }],
  platforms: ["linux"],
  hostMutation: true,
  async run(ctx, i) {
    ctx.log.step(`qemu install (apt, ${ctx.runner.os}/${ctx.runner.arch})`);
    if (ctx.dryRun) return { ok: true, version: "" };
    // apt needs root. On the GitHub runner sudo is passwordless; elsewhere we surface a capability
    // miss (the test harness turns this into a SKIP) rather than hanging on a sudo password prompt.
    const sudo = await ctx.sh(`sudo -n true 2>/dev/null`);
    if (sudo.code !== 0) throw new Error(`local runner lacks capability: passwordless sudo (step qemu.install)`);
    const pkgs = (i.packages ?? ["qemu-system-x86", "qemu-utils"]).map(shq).join(" ");
    const upd = i.aptUpdate !== false ? "apt-get update -qq && " : "";
    const cmd = `sudo sh -c '${upd}DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkgs}'`;
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`qemu install failed (exit ${r.code})`);
    const v = await ctx.sh(`qemu-system-x86_64 --version 2>/dev/null | head -1`);
    const version = (await v.stdout()).trim();
    ctx.log.done(version || "installed");
    return { ok: true, version };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
