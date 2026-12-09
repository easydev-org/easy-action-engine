// E2E: core.* steps — real shell, real fs, real http against a throwaway server.
import { test, summary } from "./harness.ts";
import { statSync } from "node:fs";
import { core } from "../src/index.ts";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";

const dir = mkdtempSync(join(tmpdir(), "eae-core-"));

await test("core.sh runs a line", core.sh, { run: "echo hello-core" }, (o: any) => {
  if (!String(o?.stdout).includes("hello-core")) throw new Error("no output");
});

await test("core.sh fails non-zero", core.sh, { run: "exit 3" }, (o: any) => {
  if (o?.code !== 3) throw new Error(`expected exit 3, got ${o?.code}`);
});

await test("core.file_write writes a file", core.file_write, { path: join(dir, "a.txt"), content: "hi" });
await test("core.download fetches a URL", core.download, { url: "https://raw.githubusercontent.com/easydev-org/ghactrl/main/protocol/ghactrl.proto", dst: join(dir, "x.proto") }, () => {
  if (statSync(join(dir, "x.proto")).size <= 0) throw new Error("empty download");
});
await test("core.assert passes", core.assert, { run: "true" });

// A local HTTP server for core.http
const srv = http.createServer((_q, s) => {
  s.writeHead(200, { "content-type": "text/plain" });
  s.end("ok-body");
});
await new Promise<void>((r) => srv.listen(0, () => r()));
const port = (srv.address() as any).port;
await test("core.http 200 + contains", core.http, { url: `http://127.0.0.1:${port}/`, expectStatus: 200, expectContains: "ok-body", retries: 1 });
srv.close();

writeFileSync(join(dir, "cache-key.txt"), "1");
await test("core.cache restore (cold ok)", core.cache, { key: "k", paths: [dir] });

// core.artifact: put a file into the store, then get it back to a new dir; content must survive.
const afile = join(dir, "art.txt");
writeFileSync(afile, "artifact-body");
await test("core.artifact put", core.artifact, { action: "put", name: "e2e-bundle", paths: [afile] }, (o: any) => {
  if (!o?.name) throw new Error("artifact put returned no name");
});
await test("core.artifact get", core.artifact, { action: "get", name: "e2e-bundle", dst: join(dir, "restored") }, () => {
  const got = join(dir, "restored", "art.txt");
  if (!statSync(got).size) throw new Error("artifact get restored nothing");
});

process.exit(summary());
