// BRANCH CONVENTIONS for "CI generates a branch + PR".
//
// The rule that keeps this safe and 1:1: a source branch `x` ALWAYS maps to CI's own branch `ci/x`
// (a pure function of the source name). Re-running force-pushes the SAME `ci/x` and updates the SAME
// PR, so there is never more than one auto-branch per source branch.
//
// The workflow MUST ignore `ci/**` on push/pull_request so a CI-created branch does not re-trigger CI:
//
//   on:
//     push:        { branches-ignore: ['ci/**'] }
//     pull_request:{ branches-ignore: ['ci/**'] }

export const CI_BRANCH_PREFIX = "ci/";

/** The CI-generated branch for a source branch: `x` -> `ci/x`. A pure function => 1:1 mapping. */
export function ciBranch(source: string): string {
  const s = source.replace(/^refs\/heads\//, "").replace(/^ci\//, "");
  return `${CI_BRANCH_PREFIX}${s}`;
}

/** True when `branch` is a CI-generated branch (and thus must NOT trigger CI itself). */
export function isCiBranch(branch: string): boolean {
  return branch.replace(/^refs\/heads\//, "").startsWith(CI_BRANCH_PREFIX);
}

/** The source branch a CI branch was generated from (`ci/x` -> `x`). */
export function sourceOf(branch: string): string {
  return branch.replace(/^refs\/heads\//, "").replace(new RegExp(`^${CI_BRANCH_PREFIX}`), "");
}

/** The current branch this run is on (from GITHUB_REF / GITHUB_HEAD_REF), or "main". */
export function currentBranch(): string {
  const ref = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF || "";
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  if (ref.startsWith("refs/pull/")) return process.env.GITHUB_HEAD_REF || "main";
  return "main";
}
