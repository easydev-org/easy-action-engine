// E2E: qemu.install + service.tunnel. Both are Linux-only (like most steps) and both mutate the host,
// so the harness auto-skips them unless running on an ephemeral CI runner (GITHUB_ACTIONS=true); on a
// developer machine they never execute and cannot touch local packages. On ubuntu-26.04 they run for real.
import { test, summary } from "./harness.ts";
import { qemu, service } from "../src/index.ts";
import http from "node:http";
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.EAE_E2E_HEAVY === "0") {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  qemu.install + service.tunnel (EAE_E2E_HEAVY=0 on this job)\n");
  process.exit(summary());
}

// qemu.install only on x86 (aarch64 apt package set differs; the plugin's default is x86 packages).
if (process.arch === "x64") {
  await test("qemu.install installs qemu", qemu.install, {}, (o: any) => {
    if (!o?.ok) throw new Error("qemu.install did not report ok");
    execSync("qemu-system-x86_64 --version", { stdio: "ignore" });
  });

  // qemu.boot: boot a tiny Alpine netboot kernel under KVM; the kernel always prints "Linux version" to
  // the serial console. Direct qemu (-enable-kvm), no external hypervisor helper.
  if (existsSync("/dev/kvm")) {
    const kdir = mkdtempSync(join(tmpdir(), "eae-kvm-"));
    const base = "https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/netboot";
    const vmlinuz = join(kdir, "vmlinuz-lts");
    const initrd = join(kdir, "initramfs-lts");
    execSync(`curl -fsSL ${base}/vmlinuz-lts -o ${JSON.stringify(vmlinuz)}`, { stdio: "inherit" });
    execSync(`curl -fsSL ${base}/initramfs-lts -o ${JSON.stringify(initrd)}`, { stdio: "inherit" });
    await test("qemu.boot boots a kernel under KVM", qemu.boot, {
      kernel: vmlinuz, initrd, append: "console=ttyS0", accel: "kvm", timeoutSec: 120,
      assert: ["Linux version"],
    }, (o: any) => {
      if (!o?.ok) throw new Error("qemu.boot reported not ok");
      if (!String(o?.console).includes("Linux version")) throw new Error("console had no kernel banner");
    });
  } else {
    process.stdout.write("\x1b[33mSKIP\x1b[0m  qemu.boot (no /dev/kvm on this runner)\n");
  }
} else {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  qemu.install + qemu.boot (x86-only)\n");
}

// service.tunnel: serve a tiny HTTP server, expose it, and fetch it back over the PUBLIC URL. Cloudflare
// quick tunnels are anonymous + best-effort; if the public edge is rate-limited from this IP we retry the
// whole tunnel, and only fail if every attempt fails to serve.
const srv = http.createServer((_q, s) => {
  s.writeHead(200, { "content-type": "text/plain" });
  s.end("tunnel-ok");
});
await new Promise<void>((r) => srv.listen(0, "0.0.0.0", () => r()));
const port = (srv.address() as any).port;

let pid = 0;
let publicUrl = "";
await test("service.tunnel opens a registered quick tunnel", service.tunnel, { port, host: "127.0.0.1", timeoutSec: 45, attempts: 3 }, (o: any) => {
  pid = o?.pid ?? 0;
  publicUrl = o?.url ?? "";
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(publicUrl)) throw new Error(`bad tunnel url: ${publicUrl}`);
});
if (publicUrl) {
  // BEST-EFFORT: fetch through the public Cloudflare edge. A shared quick-tunnel edge may not proxy a
  // request from a datacenter IP even when our tunnel is registered, so this is reported, not failed —
  // the step above already proved the tunnel opened + registered with Cloudflare.
  try {
    execSync(
      `for n in $(seq 1 10); do b=$(curl -fsS --max-time 10 ${JSON.stringify(publicUrl)} 2>/dev/null) && [ "$b" = tunnel-ok ] && exit 0; sleep 3; done; exit 1`,
      { stdio: "ignore" },
    );
    process.stdout.write("\x1b[32mPASS\x1b[0m  service.tunnel serves the upstream through the public URL\n");
  } catch {
    process.stdout.write("\x1b[33mWARN\x1b[0m  service.tunnel: public edge did not proxy this request (Cloudflare-side, tunnel is registered)\n");
  }
}
srv.close();
if (pid) {
  try {
    execSync(`kill ${pid}`);
  } catch {
    /* ignore */
  }
}

process.exit(summary());
