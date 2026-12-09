// Built-in plugin: boot a VM directly with qemu-system-x86_64 under KVM and assert on its serial console.
// NO external hypervisor helper — we drive qemu ourselves (`-accel kvm -nographic`). GitHub's Linux runners
// expose /dev/kvm; we `chmod 666` it first so the unprivileged runner user can open it. Booting consumes
// kvm/cpu and chmods a device, so it is opaque + hostMutation (only ever runs on a throwaway CI runner).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "qemu.boot",
  inputs: z.object({
    kernel: z.string(), // bzImage / vmlinuz to boot directly (-kernel)
    initrd: z.string().optional(), // optional initramfs (-initrd)
    append: z.string().default("console=ttyS0"),
    disk: z.string().optional(), // optional boot/root disk
    diskFormat: z.string().default("raw"),
    memoryMb: z.number().default(512),
    cpus: z.number().default(2),
    accel: z.enum(["kvm", "tcg"]).default("kvm"),
    // Console substrings that must ALL appear before we consider the boot successful (then qemu is killed).
    assert: z.array(z.string()).default([]),
    timeoutSec: z.number().default(180),
    // chmod 666 /dev/kvm first (the runner user is often not in the `kvm` group). Needs passwordless sudo.
    chmodKvm: z.boolean().default(true),
  }),
  outputs: z.object({ ok: z.boolean(), console: z.string() }),
  effects: () => [{ kind: "opaque", note: "boot a VM (kvm/cpu)" }],
  requires: ["kvm"],
  platforms: ["linux"],
  hostMutation: true,
  async run(ctx, i) {
    ctx.log.step(`qemu boot ${i.kernel}${i.accel === "kvm" ? " (kvm)" : " (tcg)"}`);
    if (ctx.dryRun) {
      for (const a of i.assert ?? []) ctx.log.line(`(dry-run: would wait for console "${a}")`);
      return { ok: true, console: "" };
    }
    const qemu =
      `qemu-system-x86_64 -accel ${i.accel ?? "kvm"} -m ${i.memoryMb ?? 512} -smp ${i.cpus ?? 2} ` +
      `-nographic -no-reboot ` +
      `-kernel ${shq(i.kernel)}` +
      (i.initrd ? ` -initrd ${shq(i.initrd)}` : "") +
      (i.disk ? ` -drive file=${shq(i.disk)},format=${shq(i.diskFormat ?? "raw")},if=virtio` : "") +
      ` -append ${shq(i.append ?? "console=ttyS0")}`;

    const asserts = i.assert ?? [];
    const timeout = i.timeoutSec ?? 180;
    // Each assert returns non-zero if missing; ok only when every one is present.
    const checks = asserts.map((a) => `grep -qF ${shq(a)} "$log" || ok=0;`).join(" ");
    const poll =
      asserts.length > 0
        ? `for n in $(seq 1 ${Math.max(1, timeout)}); do ok=1; ${checks} ` +
          `[ "$ok" = 1 ] && { rc=0; break; }; kill -0 $qpid 2>/dev/null || { rc=1; break; }; sleep 1; done`
        : // no asserts: prove it stays up for 10s, then success
          `sleep 10; if kill -0 $qpid 2>/dev/null; then rc=0; else rc=1; fi`;

    const script =
      `${i.chmodKvm ? "sudo chmod 666 /dev/kvm 2>/dev/null || true;" : ""} ` +
      `log=$(mktemp); ${qemu} > "$log" 2>&1 & qpid=$!; rc=1; ` +
      `${poll}; ` +
      `kill $qpid 2>/dev/null || true; wait $qpid 2>/dev/null || true; ` +
      `cat "$log"; rm -f "$log"; exit $rc`;

    const r = await ctx.sh(script, { onLine: (l) => ctx.log.line(`console: ${l}`) });
    const out = await r.stdout();
    const ok = r.code === 0;
    ctx.log.done(ok ? "booted ✓" : `boot failed (exit ${r.code})`);
    return { ok, console: out };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
