// Built-in plugin: expose a local service to the internet with a Cloudflare QUICK tunnel
// (`cloudflared tunnel --url …`) and return the public https://<random>.trycloudflare.com URL.
// No Cloudflare account or token is needed — quick tunnels are anonymous and throwaway. Useful to
// smoke-test a service that a real GitHub runner starts. Declares net.egress + server.listen (the
// tunnel process keeps a long-lived outbound connection) and writes the pid/log under the work dir so
// a later step (or run cleanup) can stop it.
//
// Quick tunnels are best-effort and can be rate-limited from a datacenter IP (`429`), so we retry a few
// times (each attempt restarts cloudflared) before giving up.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "service.tunnel",
  inputs: z.object({
    port: z.number(), // local port to expose (http)
    proto: z.enum(["http", "https"]).default("http"),
    host: z.string().default("localhost"),
    // Download cloudflared from GitHub releases when it is not on PATH (Linux; needs sudo for /usr/local/bin).
    install: z.boolean().default(true),
    bin: z.string().default("cloudflared"),
    name: z.string().optional(), // pid/log file stem, default eae-tunnel-<ts>
    timeoutSec: z.number().default(60), // per attempt
    attempts: z.number().default(3),
  }),
  outputs: z.object({
    url: z.string(), // public https://<random>.trycloudflare.com
    pid: z.number(),
    pidFile: z.string(),
    log: z.string(),
  }),
  effects: (i) => [{ kind: "server.listen", port: i.port, proto: "http" as const }, { kind: "net.egress", host: "*.trycloudflare.com" }],
  platforms: ["linux"],
  hostMutation: true,
  async run(ctx, i) {
    const name = i.name ?? `eae-tunnel-${Date.now()}`;
    const pidFile = `${ctx.work}/${name}.pid`;
    const logFile = `${ctx.work}/${name}.log`;
    const upstream = `${i.proto}://${i.host}:${i.port}`;
    ctx.log.step(`quick tunnel for ${upstream}`);
    if (ctx.dryRun) return { url: "https://<random>.trycloudflare.com", pid: 0, pidFile, log: logFile };

    // 1) Resolve cloudflared to an ABSOLUTE path (a freshly downloaded binary may not be on PATH).
    const which = await ctx.sh(`command -v ${shq(i.bin ?? "cloudflared")} 2>/dev/null`);
    let bin = (await which.stdout()).trim();
    if (!bin) {
      if (!i.install) throw new Error(`local runner lacks capability: cloudflared (step service.tunnel)`);
      const arch = ctx.runner.arch === "arm64" ? "arm64" : "amd64";
      const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
      const dest = `${ctx.work}/cloudflared`;
      ctx.log.line(`cloudflared not found; downloading ${url}`);
      const dl = await ctx.sh(`curl -fsSL ${shq(url)} -o ${shq(dest)} && chmod +x ${shq(dest)}`, {
        onLine: (l) => ctx.log.line(l),
      });
      if (dl.code !== 0) throw new Error(`cloudflared download failed (${dl.code})`);
      bin = dest;
    }
    ctx.log.line(`cloudflared: ${bin}`);

    const perAttempt = Math.max(15, Math.floor(i.timeoutSec ?? 60));
    let last = "";
    let pid = 0;
    for (let attempt = 1; attempt <= Math.max(1, i.attempts ?? 3); attempt++) {
      // 2) Start it detached; cloudflared prints the public URL on stderr shortly after start.
      const start = await ctx.sh(`nohup ${shq(bin)} tunnel --no-autoupdate --url ${shq(upstream)} > ${shq(logFile)} 2>&1 & echo $!`);
      pid = Number((await start.stdout()).trim().split("\n").pop());
      if (!pid || Number.isNaN(pid)) throw new Error("failed to start cloudflared");
      await ctx.sh(`echo ${pid} > ${shq(pidFile)}`);

      // 3) Poll for the assigned trycloudflare URL. cloudflared logs benign warnings at startup
      //    (e.g. "failed to sufficiently increase receive buffer size"), so we NEVER treat a bare
      //    "failed" as fatal; we bail only on an unmistakable fatal line, else wait out the timeout.
      const wait = await ctx.sh(
        `for n in $(seq 1 ${perAttempt}); do ` +
          `u=$(grep -oE 'https://[a-z0-9-]+\\.trycloudflare\\.com' ${shq(logFile)} | head -1); ` +
          `[ -n "$u" ] && { echo "$u"; exit 0; }; ` +
          `grep -qiE 'Failed to request quick Tunnel|status code: 4[0-9][0-9]|failed to request' ${shq(logFile)} && exit 2; ` +
          `sleep 1; done; ` +
          `exit 1`,
      );
      if (wait.code === 0) {
        const url = (await wait.stdout()).trim().split("\n").pop() ?? "";
        // Beyond a URL, require cloudflared to have REGISTERED a connection with Cloudflare's edge — that
        // is the real proof our tunnel machinery works. (Whether the shared quick-tunnel edge proxies a
        // request from a particular cloud IP is Cloudflare's side, not ours.)
        const reg = await ctx.sh(
          `for n in $(seq 1 ${perAttempt}); do grep -qiE 'Registered tunnel connection|Connection .*registered' ${shq(logFile)} && exit 0; sleep 1; done; exit 1`,
        );
        if (reg.code !== 0) {
          last = (await (await ctx.sh(`cat ${shq(logFile)} 2>/dev/null`)).stdout()).trim();
          await ctx.sh(`kill ${pid} 2>/dev/null || true`);
          ctx.log.line(`attempt ${attempt}: got URL but no connection registration; retrying…`);
          continue;
        }
        ctx.log.done(`public ${url} (registered)`);
        return {
          outputs: { url, pid, pidFile, log: logFile },
          effects: [
            { kind: "server.listen", port: i.port, proto: "http" as const, url },
            { kind: "net.egress", host: "*.trycloudflare.com" },
          ],
        };
      }
      last = (await (await ctx.sh(`cat ${shq(logFile)} 2>/dev/null`)).stdout()).trim();
      await ctx.sh(`kill ${pid} 2>/dev/null || true`);
      ctx.log.line(`attempt ${attempt} failed (exit ${wait.code}); retrying…`);
    }
    throw new Error(`cloudflared did not produce a URL after ${i.attempts ?? 3} attempts; last log:\n${last.slice(-800)}`);
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+*-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
