// Built-in plugin: start a background service (a docker container) and wait until it is healthy.
// Declares server.listen so the engine knows a port is taken and can clean it up. Outputs the URL.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "service.start",
  inputs: z.object({
    image: z.string(),
    port: z.number(), // container port exposed to the host
    env: z.record(z.string()).default({}),
    args: z.array(z.string()).default([]), // extra `docker run` args after the image
    health: z.string().optional(), // a host-side shell check (retried) e.g. "curl -fsS localhost:PORT"
    name: z.string().optional(),
  }),
  outputs: z.object({ url: z.string(), name: z.string() }),
  effects: (i) => [{ kind: "server.listen", port: i.port, proto: "http" as const }],
  requires: ["docker"],
  async run(ctx, i) {
    const name = i.name ?? `eae-svc-${Date.now()}`;
    ctx.log.step(`service ${i.image} :${i.port}`);
    if (ctx.dryRun) return { url: `http://localhost:${i.port}`, name };
    const envs = Object.entries(i.env ?? {}).map(([k, v]) => `-e ${shq(k)}=${shq(v)}`).join(" ");
    const extra = (i.args ?? []).map(shq).join(" ");
    const run = await ctx.sh(
      `docker run -d --rm --name ${shq(name)} -p ${i.port}:${i.port} ${envs} ${shq(i.image)} ${extra}`.trim(),
      { onLine: (l) => ctx.log.line(l) },
    );
    if (run.code !== 0) throw new Error(`service start failed (${run.code})`);
    // Wait for health (default: tcp port reachable) up to ~60s.
    const check = i.health ?? `curl -fsS http://localhost:${i.port}/ >/dev/null 2>&1 || (exec 3<>/dev/tcp/127.0.0.1/${i.port})`;
    const wait = await ctx.sh(
      `for n in $(seq 1 30); do ${check} && exit 0; sleep 2; done; echo "service not healthy" >&2; exit 1`,
      { onLine: (l) => ctx.log.line(l) },
    );
    if (wait.code !== 0) {
      await ctx.sh(`docker stop ${shq(name)} || true`);
      throw new Error(`service ${i.image} did not become healthy`);
    }
    ctx.log.done(`up on :${i.port}`);
    return { outputs: { url: `http://localhost:${i.port}`, name }, effects: [{ kind: "server.listen", port: i.port, proto: "http" }] };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
