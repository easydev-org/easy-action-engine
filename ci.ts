// The easy-action-engine repo's own CI — a dogfood plan: lint/typecheck, then the full e2e suite on a
// real runner (docker/buf/dotnet/java + a GITHUB_TOKEN for ghcr are present there), plus a packaged push.
import { plan, core, node, oci, ghcr } from "easy-action-engine";

export default plan("easy-action-engine")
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

  .guest("publish", "ubuntu-26.04") // opt-in preset: build+push a packaged engine image
    .build()
      .step(ghcr.push({ src: "dist/easy-action-engine.tgz", image: "easydev-org/easy-action-engine", tag: "ci" }))

  .preset("checks", ["checks"])
  .preset("e2e", ["e2e"])
  .preset("all", ["checks", "e2e"]);
