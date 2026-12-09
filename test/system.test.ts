// E2E: qemu.install + service.tunnel. Both are Linux-only (like most steps) and both mutate the host,
// so the harness auto-skips them unless running on an ephemeral CI runner (GITHUB_ACTIONS=true); on a
// developer machine they never execute and cannot touch local packages. On ubuntu-26.04 they run for real.
import { test, summary } from "./harness.ts";
import { qemu, service } from "../src/index.ts";
import http from "node:http";
import { execSync } from "node:child_process";

// qemu.install (apt-installs the emulator; verify the binary responds).
await test("qemu.install installs qemu", qemu.install, {}, (o: any) => {
  if (!o?.ok) throw new Error("qemu.install did not report ok");
  execSync("qemu-system-x86_64 --version", { stdio: "ignore" });
});

// service.tunnel: serve a tiny HTTP server, expose it, verify the public URL has the quick-tunnel shape.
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
