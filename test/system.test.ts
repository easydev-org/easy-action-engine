// E2E: qemu.install + service.tunnel. Both are Linux-only (like most steps) and both mutate the host,
// so the harness auto-skips them unless running on an ephemeral CI runner (GITHUB_ACTIONS=true); on a
// developer machine they never execute and cannot touch local packages. On ubuntu-26.04 they run for real.
import { test, check, summary } from "./harness.ts";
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
let publicUrl = "";
await test("service.tunnel opens a quick tunnel", service.tunnel, { port, host: "127.0.0.1", timeoutSec: 90 }, (o: any) => {
  pid = o?.pid ?? 0;
  publicUrl = o?.url ?? "";
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(publicUrl)) throw new Error(`bad tunnel url: ${publicUrl}`);
});
if (publicUrl) {
  await check("service.tunnel serves the upstream through the public URL", () => {
    // curl the PUBLIC https URL; retry for quick-tunnel DNS/route propagation. Must return our body.
    execSync(
      `for n in $(seq 1 20); do b=$(curl -fsS --max-time 10 ${JSON.stringify(publicUrl)} 2>/dev/null) && [ "$b" = tunnel-ok ] && exit 0; sleep 3; done; echo "public URL did not serve the upstream" >&2; exit 1`,
      { stdio: "inherit" },
    );
  });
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
