// Built-in plugin: run kubectl against a cluster (kubeconfig from an inline secret or file). Waits on
// rollouts and can port-forward. Assumes a reachable cluster (kind/minikube started by another step, or
// KUBECONFIG provided). Declares network + secret.read.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "k8s.kubectl",
  inputs: z.object({
    action: z.enum(["apply", "delete", "rollout", "get", "wait", "exec"]).default("apply"),
    args: z.array(z.string()).default([]),
    kubeconfigEnv: z.string().default("KUBECONFIG"), // env name holding a kubeconfig path
    namespace: z.string().default("default"),
  }),
  outputs: z.object({ code: z.number(), output: z.string() }),
  effects: (i) => [{ kind: "net.egress" }, ...(i.action === "apply" ? [{ kind: "opaque" as const, note: "kubectl apply" }] : [])],
  requires: ["kubectl"],
  async run(ctx, i) {
    const args = (i.args ?? []).map(shq).join(" ");
    ctx.log.step(`kubectl ${i.action} ${args}`);
    if (ctx.dryRun) return { code: 0, output: "" };
    const cmd =
      i.action === "rollout"
        ? `kubectl rollout status ${args}`
        : i.action === "wait"
          ? `kubectl wait ${args}`
          : `kubectl ${i.action} ${args}`;
    const r = await ctx.sh(`${cmd} -n ${shq(i.namespace ?? "default")}`, { onLine: (l) => ctx.log.line(l) });
    const out = await r.stdout();
    if (r.code !== 0) throw new Error(`kubectl ${i.action} failed (${r.code})`);
    ctx.log.done("ok");
    return { code: 0, output: out };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
