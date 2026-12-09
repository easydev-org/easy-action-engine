// The easy-action-engine repo's own CI — a dogfood plan: lint/typecheck, then the full e2e suite on a
// real runner (docker/buf/dotnet/java + a GITHUB_TOKEN for ghcr are present there), plus a packaged push.
//
// Under .github/workflows/ci.yml the file is executed as `tsx ci.ts`; `runIfOrchestrated()` is the
// equivalent of `ci.py`'s `main()` — it DRIVES the plan through orchd when GHA_CONTROL is set, and is a
// no-op under `check`/`plan`/local (so importing this file during validation is safe).
import { plan, core, ghcr, runIfOrchestrated } from "easy-action-engine";

const p = plan("easy-action-engine")
  .guest("checks", "ubuntu-26.04")
    .build()
      .step(core.checkout({ repo: "easydev-org/easy-action-engine", ref: "main" }))
      .step(core.sh({ run: "npm ci" }))
      .step(core.sh({ run: "npx tsc --noEmit" }))

  .guest("e2e", "ubuntu-26.04")
    .build()
      .step(core.checkout({ repo: "easydev-org/easy-action-engine", ref: "main" }))
      .step(core.sh({ run: "npm ci" }))
      // Run every step's e2e test. On a runner docker/buf/dotnet/java/oci are all available.
      .step(core.sh({ run: "node --import tsx test/run-all.mjs" }))

  .guest("publish", "ubuntu-26.04") // opt-in preset: package + push the engine image
    .build()
      .step(core.checkout({ repo: "easydev-org/easy-action-engine", ref: "main" }))
      .step(core.sh({ run: "npm ci" }))
      .step(core.sh({ run: "npm pack --pack-destination dist" })) // produces dist/easy-action-engine-*.tgz
      .step(core.sh({ run: "mv dist/easy-action-engine-*.tgz dist/easy-action-engine.tgz" }))
      .step(ghcr.push({ src: "dist/easy-action-engine.tgz", image: "easydev-org/easy-action-engine", tag: "ci" }))

  .preset("checks", ["checks"])
  .preset("e2e", ["e2e"])
  .preset("all", ["checks", "e2e"]);

export default p;

// Drive the plan when executed under the orchestrator (GHA_CONTROL set). No-op otherwise.
await runIfOrchestrated(p);
