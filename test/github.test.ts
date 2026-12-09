// E2E: git.commit / github.pr_open / github.release — the write-path plugins. These push a scratch branch
// to the REAL repo, open a PR from it, upload+download a release asset, then clean up. They run only where
// a write-capable token is present (CI's GITHUB_TOKEN with contents:write + pull-requests:write), and are
// skipped elsewhere. All scratch artifacts use a unique run-scoped name so parallel/repeat runs don't clash.
import { test, check, summary } from "./harness.ts";
import { git, github } from "../src/index.ts";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tok = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
const run = process.env.GITHUB_RUN_ID || String(Date.now());
const branch = `e2e/scratch-${run}`;
const tag = `e2e-release-${run}`;

if (!tok) {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  git.commit/github.* (no GH_TOKEN/GITHUB_TOKEN)\n");
  process.exit(summary());
}
// Only run the write path on the canonical repo checkout (has a github.com origin + is a real clone).
function inRepo(): boolean {
  try {
    const origin = execSync("git remote get-url origin", { encoding: "utf8" }).trim();
    return /github\.com[:/]easydev-org\/easy-action-engine/.test(origin);
  } catch {
    return false;
  }
}
if (!inRepo()) {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  git.commit/github.* (not in the easy-action-engine checkout)\n");
  process.exit(summary());
}

// A scratch repo cloned from the real remote, so git.commit pushes back to the real repo on a scratch branch.
const work = mkdtempSync(join(tmpdir(), "eae-gh-"));
execSync(`git clone --depth 1 https://github.com/easydev-org/easy-action-engine.git ${JSON.stringify(work)}`, { stdio: "inherit" });
execSync("git -c user.name=ci -c user.email=ci@easydev.org config user.name ci", { cwd: work });
execSync("git config user.email ci@easydev.org", { cwd: work });

// 1) git.commit: modify a file, commit it to the scratch branch, and push.
writeFileSync(join(work, "E2E_SCRATCH.txt"), `scratch ${run}\n`);
await test("git.commit pushes a scratch branch", git.commit, {
  dir: work, branch, message: `e2e scratch ${run}`, tokenEnv: "GH_TOKEN", paths: ["E2E_SCRATCH.txt"],
}, (o: any) => {
  if (!o?.committed) throw new Error("git.commit did not commit");
});

// 2) github.pr_open: open a PR from the scratch branch; reuse if it exists. (Draft, so it never auto-merges.)
await test("github.pr_open opens a PR", github.pr_open, {
  base: "main", head: branch, title: `e2e scratch ${run} (auto)`, draft: true, dir: work, tokenEnv: "GH_TOKEN",
}, (o: any) => {
  if (!o?.url) throw new Error("github.pr_open returned no url");
});

// 3) github.release upload+download roundtrip on a scratch tag.
const asset = join(work, "asset.txt");
writeFileSync(asset, `release asset ${run}\n`);
await test("github.release upload", github.release, {
  action: "upload", tag, files: [asset], tokenEnv: "GH_TOKEN",
}, () => {});
{
  const out = mkdtempSync(join(tmpdir(), "eae-rel-"));
  await test("github.release download", github.release, {
    action: "download", tag, asset: "asset.txt", dir: out, tokenEnv: "GH_TOKEN",
  }, () => {
    const got = join(out, "asset.txt");
    if (!existsSync(got)) throw new Error("release download produced no asset");
    if (!readFileSync(got, "utf8").includes(`release asset ${run}`)) throw new Error("asset content mismatch");
  });
}

// Cleanup (best-effort): close the PR, delete the branch + release/tag. Use gh directly.
check("cleanup scratch PR/branch/release", () => {
  const env = { ...process.env, GH_TOKEN: tok };
  const sh = (c: string) => {
    try {
      execSync(c, { cwd: work, env, stdio: "ignore" });
    } catch {
      /* best effort */
    }
  };
  sh(`gh pr close ${JSON.stringify(branch)} --delete-branch`);
  sh(`git push origin --delete ${JSON.stringify(branch)}`);
  sh(`gh release delete ${JSON.stringify(tag)} --yes --cleanup-tag`);
});

process.exit(summary());
