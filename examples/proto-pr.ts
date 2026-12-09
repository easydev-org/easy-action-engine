// A TURNKEY "CI generates a branch + PR" plan.
//
// Convention (see src/conventions.ts): source branch `x` -> CI branch `ci/x` (a pure function => 1:1).
// Re-running force-pushes the same `ci/x` and REUSES the same PR, so there is at most one auto-branch
// and one PR per source branch. The business repo's workflow MUST ignore `ci/**` so CI never re-triggers
// itself:
//
//   on:
//     push:         { branches-ignore: ['ci/**'] }
//     pull_request: { branches-ignore: ['ci/**'] }
import { plan, core, git, github, proto, changed, ciBranch, currentBranch } from "easy-action-engine";

const src = currentBranch();          // the branch this run is on (from GITHUB_*) 
const ci = ciBranch(src);             // "ci/<src>" — deterministic

export default plan("proto-gen")
  .guest("regen")
    // The WHOLE task runs only if protos changed SINCE THIS EVENT (push diff / PR merge-base / HEAD^).
    .when(changed(["api/**/*.proto"]))
    .build()
      .step(core.checkout({ repo: "me/api", ref: src }))
      .step(proto.buf_generate({ template: "buf.gen.yaml" }))
      .step(git.commit({ branch: ci, message: "chore: regenerate protobuf" }))   // pushes ci/<src>
      .step(github.pr_open({ base: src, head: ci, title: "chore: regenerate protobuf" })) // opens/reuses PR

  .preset("all", ["regen"]);
