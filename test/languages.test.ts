// E2E: language scripts + package tools (skip when the tool is not installed locally).
import { test, summary } from "./harness.ts";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { python, node, bash } from "../src/index.ts";

await test("python.script inline", python.script, { code: "import sys; print('py', sys.version_info[0])" }, (o: any) => {
  if (!String(o?.stdout).includes("py 3")) throw new Error("no python3 output");
});
await test("node.script inline", node.script, { code: "console.log('node-ok')" }, (o: any) => {
  if (!String(o?.stdout).includes("node-ok")) throw new Error("no node output");
});
await test("bash.script inline", bash.script, { code: "echo bash-ok" }, (o: any) => {
  if (!String(o?.stdout).includes("bash-ok")) throw new Error("no bash output");
});

await test("python.pip_install installs a tiny pure-python pkg", python.pip_install, { packages: ["six"] }, () => {
  execSync("python3 -c 'import six'");
});

// node.npm: a throwaway project with a dependency + a script to run.
const ndir = mkdtempSync(join(tmpdir(), "eae-npm-"));
writeFileSync(join(ndir, "package.json"), JSON.stringify({
  name: "e2e-npm", version: "0.0.0", private: true,
  scripts: { hello: "node -e \"console.log('npm-script-ok')\"" },
  dependencies: { "is-number": "^7.0.0" },
}));
await test("node.npm install + run script", node.npm, { dir: ndir, script: undefined, ci: false, install: ["is-number"] }, () => {
  execSync("node -e \"require('is-number')\"", { cwd: ndir });
});

process.exit(summary());
