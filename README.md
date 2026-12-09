# easy-action-engine

Typed, **plugin-first** CI orchestration on top of [ghactrl](https://github.com/easydev-org/ghactrl).
You write ONE `ci.ts`; the engine works out the DAG, the parallelism, and the runners.

- **Strongly typed** — `Step`s are generic over their (zod) inputs/outputs, so a wrong field is a
  *compile* error, not a runtime surprise.
- **Every step logs for itself** — an upload streams `███░░ 73% 34 MiB/s`, a boot tails `console: …`,
  a shell streams its lines. One uniform `▸ / ✓` tree.
- **Side effects are declared** — each step states what it *may* do (`oci.push`, `server.listen`,
  `file.write`, `secret.read`, `opaque`). The engine can dry-run, detect conflicts (two steps pushing
  the same tag), and (next) clean up exactly what a run did.
- **A plugin is one file** — no npm publish. `export default defineStep({...})`, then
  `import x from "./steps/x.ts"`. Built-in steps (`oci.push`, `boot`, `sh`) are **the same shape**.

## Write a plan — that's the whole file

```ts
import { plan, oci, boot, sh } from "easy-action-engine";
import deploy from "./steps/deploy.ts";          // a plugin: one file

export default plan("easy-vm")
  .guest("alpine-minimal")
    .build()
      .step(oci.pull({ ref: "ghcr.io/me/kernels:microvm-bzImage", dst: "evm/" }))
      .step(sh({ run: "python3 microvm/build.py --distro alpine --out evm/alpine.raw.zst" }))
      .step(oci.push({ src: "evm/alpine.raw.zst", ref: "ghcr.io/me/easy-vm:rootfs-alpine-disk" }))
    .smoke()
      .step(boot({ kernel: "evm/microvm-bzImage", append: "console=ttyS0 root=/dev/vda rw", assert: ["vda"] }))
  .preset("linux", ["alpine-minimal"]);
```

**Fully chainable** — every call returns the next builder, one step per line. No runners, no DAG edges, no shell plumbing: you list steps; the engine orders and parallelises them.

## Write a plugin — one file

```ts
// steps/deploy.ts
import { defineStep } from "easy-action-engine";
import { z } from "easy-action-engine/zod";

export default defineStep({
  type: "deploy",
  inputs: z.object({ dir: z.string(), namespace: z.string().default("default") }),
  outputs: z.object({ deployed: z.boolean() }),
  effects: (i) => [{ kind: "opaque", note: `kubectl apply -f ${i.dir}` }],
  requires: ["kubectl"],
  async run(ctx, i) {
    ctx.log.step(`deploy ${i.dir}`);
    const r = await ctx.sh(`kubectl apply -n ${i.namespace} -f ${i.dir}`, { onLine: (l) => ctx.log.line(l) });
    return { deployed: r.code === 0 };
  },
});
```

A step only ever touches the **context** (`ctx.log / sh / fs / oci / artifact / secret`), never the raw
process/network — so it stays portable and, later, sandboxable.

## CLI

```sh
npx tsx bin/easy-action-engine.ts check ci.ts                 # static validation (type + effect conflicts)
npx tsx bin/easy-action-engine.ts plan  ci.ts                 # dry-run: print what WOULD run, no runners
npx tsx bin/easy-action-engine.ts run   ci.ts --targets=linux # execute (orchd REST backend — wiring next)
```

`check` and `plan` need no runner and no network.

## Status

Skeleton, working today: `plan`/`check`, built-in plugins (`sh`, `oci.push`, `oci.pull`, `boot`),
user plugins by file, typed `defineStep`, declared effects + conflict detection, `--plan` dry-run.
Next: the orchd REST backend (real runners), effect-based cleanup, `requires` capability probing,
and the `gha-runner` orchestrate workflow entry `ci.ts` (via `tsx`).
