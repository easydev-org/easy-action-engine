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
import { defineStep, z } from "easy-action-engine";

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

## Reuse a step from ANOTHER repo — like `uses: owner/repo@ref`

A step is just a file in a git repo. **One repo defines it, another consumes it by ref** — the equivalent
of a GitHub Action's `uses:`. This is verified end-to-end by three real repos:

| role | repo | what it holds |
|---|---|---|
| **A — define** | [`eae-example-steps`](https://github.com/easydev-org/eae-example-steps) | `steps/greet.ts`, tagged `v1` |
| **B — engine** | [`easy-action-engine`](https://github.com/easydev-org/easy-action-engine) (this repo) | `usesStep()` + the `uses.test.ts` e2e that loads A live |
| **C — consume** | [`eae-demo-consumer`](https://github.com/easydev-org/eae-demo-consumer) | only `ci.ts` + a workflow; runs A's step on a real runner |

```ts
// repo A: steps/greet.ts — imports ONLY from the engine package
import { defineStep, z } from "easy-action-engine";
export default defineStep({
  type: "example.greet",
  inputs: z.object({ who: z.string(), outFile: z.string().optional() }),
  outputs: z.object({ greeting: z.string() }),
  async run(ctx, i) {
    const greeting = `Hello, ${i.who}!`;
    if (i.outFile) await ctx.fs.write(i.outFile, greeting + "\n");
    return { greeting };
  },
});
```

```ts
// repo C: ci.ts — consumes repo A's step by ref (tag / branch / sha); `:path` defaults to action.ts
import { plan, core, usesStep, runIfOrchestrated } from "easy-action-engine";
const GREET = "easydev-org/eae-example-steps@v1:steps/greet.ts";

const p = plan("demo")
  .guest("demo", "ubuntu-26.04").build()
    .step(core.sh({ run: "echo hi from the consumer" }))
    .step(await usesStep(GREET, { who: "consumer", outFile: "greeting.txt" }))  // ← defined elsewhere
    .step(core.assert({ run: "test -s greeting.txt" }));

export default p;
await runIfOrchestrated(p);
```

`eae-demo-consumer` runs this on real GitHub Actions; the log shows
`✓ Hello, eae-demo-consumer! (from eae-example-steps)` from the cross-repo step, then `greeting.txt` proven.

How it works:
- `uses("owner/repo@ref[:path]")` fetches the file over raw.githubusercontent.com at that ref, caches it
  under `.eae/steps/<hash>/`, and imports it — inputs are validated by the step's own zod schema.
- The step imports `{ defineStep, z } from "easy-action-engine"` (the consumer repo already depends on it),
  so it compiles and runs anywhere with no extra setup. `z` is exported from the main entry for this.
- `useFile(spec, "scripts/run.sh")` resolves an auxiliary file the step ships, for upload to the runner.

## Built-in steps (namespaced)

Every step is `<namespace>.<action>`; a user plugin picks any namespace and is loaded by file. Each step
declares the **platforms** it runs on (default `["linux"]` — we target `ubuntu-26.04` / `ubuntu-26.04-arm`;
there is no Windows/macOS path).

```
core.sh   core.file_write   core.checkout   core.download   core.assert   core.http   core.cache
core.artifact
python.script   python.pip_install
node.script   node.npm
bash.script
go.build   rust.cargo   java.build   dotnet.build   android.gradle   k8s.kubectl
docker.build   oci.push   oci.pull   ghcr.push   ghcr.pull
proto.buf_generate   git.changed   git.commit   github.pr_open   github.release
service.start   service.tunnel
qemu.install   qemu.boot
```

## Tested on GitHub runners only — never on your machine

Each built-in step has an **e2e test** (`test/*.test.ts`) that runs the *real* thing through the local
backend — real shell, real filesystem, the native OCI client — not a mock. The suite runs **exclusively on
ephemeral GitHub runners** (`ubuntu-26.04` and `ubuntu-26.04-arm`), which is where the Linux-only steps
(apt, sudo, docker, public tunnel) are meant to run.

**The suite refuses to run off a CI runner.** If `GITHUB_ACTIONS` is not `true`, the harness exits with
code 2 *before executing anything* — there is no override. So `npm test` on a laptop runs zero steps and
cannot touch your packages. Tests are triggered only by CI:

```sh
# push / open a PR  →  .github/workflows/ci.yml runs the suite on ubuntu-26.04 and ubuntu-26.04-arm
gh workflow run ci.yml          # or trigger it by hand
```

A step whose tool is absent on the runner is **SKIP**ped. Steps that **mutate the host** (e.g.
`qemu.install` apt-installs packages, `service.tunnel` opens a public tunnel) are additionally marked
`hostMutation` and are only ever executed on a throwaway runner.

## Status

Working today: `plan`/`check`/`run`, **33 built-in steps** (above), user plugins by file, **cross-repo step
reuse via `uses()`/`usesStep()`** (like `uses:`), typed `defineStep`, declared effects + conflict detection
+ platform/capability probing, dry-run, the orchd REST backend (real runners) and the local backend,
artifact store, per-step e2e tests run on `ubuntu-26.04` + `ubuntu-26.04-arm`. `ci.ts` is this repo's own plan.

**Resident runners.** `runLocal(plan)` runs a plan on the *current* runner (no children); `run.resident`
is a foreground long-lived step (a console/agent/daemon, optionally publishing a port) — so a plain
`runs-on:` workflow can be an eae plan too. `runPlan(plan,{local})` picks: drive children under orchd
(`GHA_CONTROL`) or run here (`EAE_LOCAL=1`).

**Concurrency + honesty.** Child runners are capped by `EAE_MAX_RUNNERS` (0 = unlimited) so a big plan
drains in waves instead of stampeding the runner quota. A capability probe that *fails* (runner never
ready / infra) fails the task — it is never silently skipped; and a run where every task was skipped is
**not** green.

Not exercised on hosted CI: `android.gradle` (deferred by request). `qemu.boot` boots a real kernel under
KVM on the runner (it `chmod 666 /dev/kvm` first); everything else runs for real on real runners.

## CLI

```sh
npx tsx bin/easy-action-engine.ts check ci.ts                 # static validation (type + effect conflicts)
npx tsx bin/easy-action-engine.ts plan  ci.ts                 # dry-run: print what WOULD run, no runners
npx tsx bin/easy-action-engine.ts run   ci.ts --targets=linux # execute on real runners (needs GHA_CONTROL)
```

`check` and `plan` need no runner and no network.
