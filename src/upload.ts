// Upload a directory tree to a child via orchd /put. Skips heavy/irrelevant dirs. Returns {relPath: bytes}.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

const SKIP = new Set(["node_modules", ".git", "dist", "artifacts", "evm", ".sdk", ".gha", "ghactrl"]);

export async function readTree(root: string, maxBytes = 64 << 20): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  let total = 0;
  async function walk(dir: string): Promise<void> {
    for (const name of await readdir(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      const st = await stat(p);
      if (st.isDirectory()) {
        await walk(p);
      } else if (st.isFile()) {
        if (total + st.size > maxBytes) continue; // never ship a giant tree over the relay
        const rel = relative(root, p);
        out[rel] = await readFile(p);
        total += st.size;
      }
    }
  }
  await walk(root);
  return out;
}
