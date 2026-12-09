// E2E: language scripts + package tools (skip when the tool is not installed locally).
import { test, summary } from "./harness.ts";
import { execSync } from "node:child_process";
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

process.exit(summary());
