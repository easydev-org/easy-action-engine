// E2E: oci.* / ghcr.* — native TS OCI against ghcr. Needs GITHUB_TOKEN with packages:write (push to a
// scratch tag). SKIP if no token. Verifies push->pull roundtrip + sha256 for BOTH oci.* and ghcr.*.
import { test, summary } from "./harness.ts";
import { oci, ghcr } from "../src/index.ts";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "eae-oci-"));
const src = join(dir, "blob.txt");
const tag = `e2e-${Date.now()}`;
writeFileSync(src, "oci-e2e-" + tag);

if (process.env.GITHUB_TOKEN) {
  // oci.push / oci.pull
  await test("oci.push then oci.pull roundtrip", oci.push, {
    src,
    ref: `ghcr.io/easydev-org/easy-action-engine:${tag}`,
  });
  {
    const dst = join(dir, "back");
    await test("oci.pull", oci.pull, { ref: `ghcr.io/easydev-org/easy-action-engine:${tag}`, dst }, () => {
      const got = readFileSync(join(dst, "blob.txt"), "utf8");
      if (got !== "oci-e2e-" + tag) throw new Error("content mismatch after oci roundtrip");
    });
  }

  // ghcr.push / ghcr.pull (sugar; registry fixed to ghcr.io, owner from GITHUB_REPOSITORY)
  const gtag = `ghcr-${Date.now()}`;
  await test("ghcr.push", ghcr.push, { src, image: "easydev-org/easy-action-engine", tag: gtag });
  {
    const dst = join(dir, "ghcr");
    await test("ghcr.pull", ghcr.pull, { image: "easydev-org/easy-action-engine", tag: gtag, dst }, () => {
      const f = join(dst, "blob.txt");
      if (!existsSync(f)) throw new Error("ghcr.pull produced no blob.txt");
      if (readFileSync(f, "utf8") !== "oci-e2e-" + tag) throw new Error("content mismatch after ghcr roundtrip");
    });
  }
} else {
  process.stdout.write("\x1b[33mSKIP\x1b[0m  oci.*/ghcr.* (GITHUB_TOKEN not set)\n");
}

process.exit(summary());
