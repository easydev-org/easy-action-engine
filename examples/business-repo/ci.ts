// The business repo's ONLY orchestration file. Fully chained, one step per line.
import { plan, oci, boot, sh } from "easy-action-engine";

export default plan("my-project")
  .guest("build")
    .build()
      .step(sh({ run: "make dist" }))
      .step(oci.push({ src: "dist/app.tgz", ref: "ghcr.io/me/my-project:app" }))
    .smoke()
      .step(sh({ run: "./dist/app --selftest" }))

  .preset("all", ["build"]);
