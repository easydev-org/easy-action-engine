// E2E: docker / service / http(against a container). All SKIP when docker is not available locally.
import { test, summary } from "./harness.ts";
import { docker, service, core } from "../src/index.ts";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function hasDocker(): boolean {
  try {
    execSync("docker version --format '{{.Server.Version}}'", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (!hasDocker()) {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  docker.build/service.start/core.http (no docker daemon)\n");
  process.exit(summary());
}

const dir = mkdtempSync(join(tmpdir(), "eae-docker-"));
writeFileSync(join(dir, "Dockerfile"), "FROM alpine:3.20\nRUN echo hi > /hi\nCMD [\"cat\", \"/hi\"]\n");
await test("docker.build builds an image", docker.build, { action: "build", image: "eae-e2e:1", dir });
await test("service.start runs nginx", service.start, { image: "nginx:alpine", port: 18080, health: "curl -fsS http://localhost:18080/ >/dev/null" });
await test("core.http against the service", core.http, { url: "http://localhost:18080/", expectStatus: 200, retries: 3 });
// best-effort cleanup
try {
  execSync("docker ps --filter name=eae-svc --format '{{.Names}}' | xargs -r docker stop", { stdio: "ignore" });
} catch {
  /* ignore */
}

process.exit(summary());
