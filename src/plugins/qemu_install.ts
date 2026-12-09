// Built-in plugin: install QEMU (system emulators + img tools) on the runner via the platform package
// manager. Declares a file.write effect (packages into the system). Used before qemu.boot.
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
  async run(ctx, i) {
    ctx.log.step(`qemu install (${ctx.runner.os})`);
    if (ctx.dryRun) return { ok: true, version: "" };
    const pkgs = (i.packages ?? ["qemu-system-x86", "qemu-utils"]).map(shq).join(" ");
    let cmd: string;
    if (ctx.runner.os === "macos") {
      cmd = `brew install qemu`;
    } else if (ctx.runner.os === "windows") {
      cmd = `choco install -y qemu`;
    } else {
      const upd = i.aptUpdate !== false ? "apt-get update -qq && " : "";
      cmd = `sudo sh -c '${upd}DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkgs}'`;
    }
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`qemu install failed (${r.code})`);
    const v = await ctx.sh(`qemu-system-x86_64 --version | head -1`);
    const version = (await v.stdout()).trim();
    ctx.log.done(version || "installed");
    return { ok: true, version };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
