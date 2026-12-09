// E2E: git.* / github.* / proto. Uses a throwaway git repo. github.pr_open / github.release need a token
// + a real remote, so they SKIP unless EAE_E2E_GITHUB=1 and GITHUB_TOKEN is set (run on a runner).
import { test, summary } from "./harness.ts";
import { git } from "../src/index.ts";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = mkdtempSync(join(tmpdir(), "eae-git-"));
const sh = (c: string) => execSync(c, { cwd: repo, stdio: "pipe", encoding: "utf8" });
sh("git init -q && git config user.email a@b && git config user.name a");
sh("git remote add origin https://github.com/easydev-org/easy-action-engine.git");
writeFileSync(join(repo, "a.proto"), "syntax='proto3';");
sh("git add -A && git commit -qm one");
writeFileSync(join(repo, "b.txt"), "x");
sh("git add -A && git commit -qm two");

// git.changed uses the orchestrator's cwd; run from the repo via chdir.
const old = process.cwd();
process.chdir(repo);
await test("git.changed detects changed files (HEAD^)", git.changed, { paths: ["**/*.proto", "*.txt"] }, (o: any) => {
  if (!o?.changed) throw new Error(`expected changed=true, got ${JSON.stringify(o)}`);
});
process.chdir(old);

// git.commit needs a pushable remote; SKIP unless a token is present.
if (process.env.GITHUB_TOKEN && process.env.EAE_E2E_GITHUB === "1") {
  await test("git.commit creates a branch + push", git.commit, {
    dir: repo, branch: "e2e-test-branch", message: "e2e", tokenEnv: "GITHUB_TOKEN",
  });
} else {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  git.commit (set EAE_E2E_GITHUB=1 + GITHUB_TOKEN + GH_TOKEN to run)\n");
}

process.exit(summary());
