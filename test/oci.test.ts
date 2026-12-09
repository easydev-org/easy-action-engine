// E2E: oci.* / ghcr.* — native TS OCI against ghcr. Needs GITHUB_TOKEN (push to a scratch tag). SKIP if
// no token. Verifies push->pull roundtrip + sha256.
import { test, summary } from "./harness.ts";
import { oci } from "../src/index.ts";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "eae-oci-"));
const src = join(dir, "blob.txt");
const tag = `e2e-${Date.now()}`;
writeFileSync(src, "oci-e2e-" + tag);

if (process.env.GITHUB_TOKEN) {
  await test("oci.push then oci.pull roundtrip", oci.push, {
    src,
    ref: `ghcr.io/easydev-org/easy-action-engine:${tag}`,
  });
  const dst = join(dir, "back");
  await test("oci.pull", oci.pull, { ref: `ghcr.io/easydev-org/easy-action-engine:${tag}`, dst }, () => {
    const got = readFileSync(join(dst, "blob.txt"), "utf8");
    if (got !== "oci-e2e-" + tag) throw new Error("content mismatch after roundtrip");
  });
} else {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  oci.push/oci.pull (GITHUB_TOKEN not set)\n");
}

process.exit(summary());
