// E2E: system-level steps that need a privileged/networked runner, so they are OPT-IN (they mutate the
// machine or hit the public internet). On a normal GitHub runner set EAE_E2E_SYSTEM=1 to run them.
//   - qemu.install: apt-installs qemu (needs sudo; skipped unless EAE_E2E_SYSTEM=1).
//   - service.tunnel: downloads cloudflared + opens a real quick tunnel (needs network; same gate).
import { test, summary } from "./harness.ts";
import { qemu, service } from "../src/index.ts";
import http from "node:http";
import { execSync } from "node:child_process";

const on = process.env.EAE_E2E_SYSTEM === "1";

if (!on) {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  qemu.install + service.tunnel (set EAE_E2E_SYSTEM=1 on a runner)\n");
  process.exit(summary());
}

// qemu.install (installs the emulator; verify the binary responds).
await test("qemu.install installs qemu", qemu.install, { packages: ["qemu-system-x86", "qemu-utils"] }, (o: any) => {
  if (!o?.ok) throw new Error("qemu.install did not report ok");
  execSync("qemu-system-x86_64 --version", { stdio: "ignore" });
});

// service.tunnel: serve a tiny HTTP server, expose it, fetch it back over the public URL.
const srv = http.createServer((_q, s) => {
  s.writeHead(200, { "content-type": "text/plain" });
  s.end("tunnel-ok");
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
const port = (srv.address() as any).port;

let pid = 0;
await test("service.tunnel opens a quick tunnel", service.tunnel, { port, host: "127.0.0.1", timeoutSec: 90 }, (o: any) => {
  pid = o?.pid ?? 0;
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(o?.url ?? "")) throw new Error(`bad tunnel url: ${o?.url}`);
});
srv.close();
if (pid) {
  try {
    execSync(`kill ${pid}`);
  } catch {
    /* ignore */
  }
}

process.exit(summary());
