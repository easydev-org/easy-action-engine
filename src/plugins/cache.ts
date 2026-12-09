// Built-in plugin: restore a cache directory keyed by `key` (restore-only).
//
// On a GitHub-hosted runner the cache service is reachable from a step via ACTIONS_CACHE_URL +
// ACTIONS_RUNTIME_TOKEN (the same env actions/cache uses). Saving is left to the platform / a prior run;
// this step RESTORES so later steps see the directory. Honest: if the env is absent (self-hosted without
// the cache proxy), it logs and continues (a cold cache is not a failure).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "core.cache",
  inputs: z.object({
    key: z.string(),
    paths: z.array(z.string()).default([]), // directories to restore
    version: z.string().default("eae1"),
  }),
  outputs: z.object({ hit: z.boolean() }),
  effects: () => [{ kind: "net.egress", host: "cache" }],
  async run(ctx, i) {
    ctx.log.step(`cache restore ${i.key}`);
    if (ctx.dryRun) return { hit: false };
    // Query the cache entry; if present, download the archive and extract it.
    const q = `curl -sS -H "Authorization: Bearer \${ACTIONS_RUNTIME_TOKEN}" \
-H 'Accept: application/json;api-version=6.0-preview.1' \
"\${ACTIONS_CACHE_URL}_apis/artifactcache/cache?keys=${i.key}&version=${i.version}"`;
    const probe = await ctx.sh(
      `test -n "\${ACTIONS_CACHE_URL:-}" || { echo __nocache__; exit 0; }; ${q}`,
      { onLine: (l) => ctx.log.line(l) },
    );
    const body = await probe.stdout();
    if (body.includes("__nocache__")) {
      ctx.log.done("no cache service (cold)");
      return { hit: false };
    }
    const m = body.match(/"archiveLocation"\s*:\s*"([^"]+)"/);
    if (!m) {
      ctx.log.done("miss");
      return { hit: false };
    }
    const loc = m[1]!;
    const tar = "/tmp/eae-cache.tgz";
    const r = await ctx.sh(`curl -sSL -o ${tar} ${shellQ(loc ?? "")} && tar -xzf ${tar} -C /`, {
      onLine: (l) => ctx.log.line(l),
    });
    if (r.code !== 0) {
      ctx.log.done("download/extract failed");
      return { hit: false };
    }
    ctx.log.done("hit");
    return { hit: true };
  },
});

function shellQ(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
