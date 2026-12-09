// E2E: git.changed + core.checkout. (git.commit / github.* live in github.test.ts: they push to the
// real repo and need a write token.) Uses a throwaway git repo.
import { test, summary } from "./harness.ts";
import { git, core } from "../src/index.ts";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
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

// core.checkout: clone a small public repo (real git clone over https).
const cdir = mkdtempSync(join(tmpdir(), "eae-co-"));
await test("core.checkout clones a public repo", core.checkout, {
  repo: "easydev-org/easy-action-engine", ref: "main", dir: join(cdir, "co"), depth: 1,
}, () => {
  if (!existsSync(join(cdir, "co", "package.json"))) throw new Error("checkout did not produce package.json");
});

process.exit(summary());
