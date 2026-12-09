// Built-in plugin: make an HTTP request with retries; assert on the status/body. Useful as a smoke test
// after `service`. Declares network egress.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.http",
  inputs: z.object({
    url: z.string(),
    method: z.enum(["GET", "POST", "PUT", "DELETE", "HEAD"]).default("GET"),
    body: z.string().optional(),
    headers: z.record(z.string()).default({}),
    expectStatus: z.number().default(200),
    expectContains: z.string().optional(),
    retries: z.number().default(10),
    intervalMs: z.number().default(2000),
    timeoutSec: z.number().default(10),
  }),
  outputs: z.object({ status: z.number(), body: z.string() }),
  effects: (i) => { const h = safeHost(i.url); return [ { kind: "net.egress", ...(h ? { host: h } : {}) } ]; },
  async run(ctx, i) {
    ctx.log.step(`${i.method ?? "GET"} ${i.url}`);
    if (ctx.dryRun) return { status: 0, body: "" };
    const tries = (i.retries ?? 10) + 1;
    for (let n = 1; n <= tries; n++) {
      const hdr = Object.entries(i.headers ?? {}).map(([k, v]) => `-H ${shq(k + ": " + v)}`).join(" ");
      const body = i.body ? `--data ${shq(i.body)}` : "";
      const cmd =
        `curl -sS -X ${i.method ?? "GET"} --max-time ${i.timeoutSec ?? 10} -w '\\n%{http_code}' ${hdr} ${body} ${shq(i.url)}`;
      const r = await ctx.sh(cmd);
      const out = await r.stdout();
      const nl = out.lastIndexOf("\n");
      const status = Number(out.slice(nl + 1).trim()) || 0;
      const respBody = nl >= 0 ? out.slice(0, nl) : "";
      const ok = status === (i.expectStatus ?? 200) && (!i.expectContains || respBody.includes(i.expectContains));
      if (ok) {
        ctx.log.done(`${status} ok`);
        return { status, body: respBody };
      }
      if (n < tries) {
        ctx.log.line(`attempt ${n}/${tries}: status ${status}; retrying in ${i.intervalMs}ms`);
        await new Promise((res) => setTimeout(res, i.intervalMs ?? 2000));
      } else {
        throw new Error(`HTTP ${i.method ?? "GET"} ${i.url}: status ${status}, expected ${i.expectStatus}` +
          (i.expectContains ? ` containing ${JSON.stringify(i.expectContains)}` : ""));
      }
    }
    throw new Error("unreachable");
  },
});

function safeHost(u: string): string | undefined {
  try {
    return new URL(u).host;
  } catch {
    return undefined;
  }
}
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
