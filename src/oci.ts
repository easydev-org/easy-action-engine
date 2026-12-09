// A dependency-free, NATIVE TypeScript OCI client: pull and push over the registry HTTP API with
// retries and (for multi-layer pulls) concurrency. No `oras`, no shelling out — the SAME code runs in
// the orchestrator (to push a disk it pulled from a runner) or on a runner.
//
// ghcr specifics handled: bearer token via the /token endpoint; MONOLITHIC blob upload (the chunked
// PATCH→PUT session 404'd on ghcr in the Python SDK, so we do the same single-PUT); manifest media
// types for OCI and Docker v2.

import { createHash } from "node:crypto";

export interface RegistryAuth {
  username: string; // for ghcr: the GitHub login (or "x-access-token")
  token: string; // a PAT / app token with packages:write
}

export interface Ref {
  registry: string; // e.g. ghcr.io
  repo: string; // owner/name
  tag: string; // tag or digest
}

export function parseRef(s: string): Ref {
  let left = s;
  let tag = "latest";
  if (s.includes("@")) {
    const i = s.indexOf("@");
    left = s.slice(0, i);
    tag = s.slice(i + 1);
  } else {
    const i = s.lastIndexOf(":");
    if (i > s.lastIndexOf("/")) {
      left = s.slice(0, i);
      tag = s.slice(i + 1);
    }
  }
  const slash = left.indexOf("/");
  if (slash < 0) throw new Error(`bad oci ref ${s}`);
  return { registry: left.slice(0, slash), repo: left.slice(slash + 1), tag };
}

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
].join(", ");

interface Layer {
  mediaType: string;
  digest: string;
  size: number;
  annotations?: Record<string, string>;
}

async function retry<T>(fn: () => Promise<T>, tries = 4, baseMs = 500): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i === tries - 1) break;
      await sleep(baseMs * 2 ** i);
    }
  }
  throw last;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class Registry {
  constructor(
    readonly host: string,
    readonly creds: RegistryAuth,
  ) {}

  private base(): string {
    return `https://${this.host}`;
  }

  /** Bearer token for a repo scope, cached per (repo, actions). */
  private tokens = new Map<string, string>();
  private async token(repo: string, actions: string): Promise<string> {
    const key = `${repo}:${actions}`;
    const cached = this.tokens.get(key);
    if (cached) return cached;
    const u = new URL(`https://${this.host}/token`);
    u.searchParams.set("service", this.host);
    u.searchParams.set("scope", `repository:${repo}:${actions}`);
    const basic = Buffer.from(`${this.creds.username}:${this.creds.token}`).toString("base64");
    const r = await fetch(u, { headers: { authorization: `Basic ${basic}` } });
    if (!r.ok) throw new Error(`token ${repo}: HTTP ${r.status}`);
    const j = (await r.json()) as { token?: string; access_token?: string };
    const t = j.token ?? j.access_token ?? "";
    this.tokens.set(key, t);
    return t;
  }

  private async auth(repo: string, actions: string): Promise<Record<string, string>> {
    const t = await this.token(repo, actions);
    return t ? { authorization: `Bearer ${t}` } : {};
  }

  async getManifest(ref: Ref): Promise<{ digest: string; mediaType: string; body: unknown; layers: Layer[] }> {
    return retry(async () => {
      const r = await fetch(`${this.base()}/v2/${ref.repo}/manifests/${ref.tag}`, {
        headers: { accept: MANIFEST_ACCEPT, ...(await this.auth(ref.repo, "pull")) },
      });
      if (!r.ok) throw new Error(`manifest GET ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const digest = r.headers.get("docker-content-digest") ?? "";
      const mediaType = r.headers.get("content-type") ?? "";
      const body = await r.json();
      const layers = (body as { layers?: Layer[] }).layers ?? [];
      return { digest, mediaType, body, layers };
    });
  }

  /** Pull every layer into `dstDir` (concurrently), verifying sha256. Returns [{file,bytes}]. */
  async pull(
    ref: Ref,
    dstDir: string,
    opts: { concurrency?: number; onProgress?: (p: { got: number; total: number; ratio: number; rate: string }) => void } = {},
  ): Promise<{ dir: string; files: { title: string; path: string; bytes: number }[]; bytes: number }> {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    await fs.mkdir(dstDir, { recursive: true });
    const man = await this.getManifest(ref);
    const total = man.layers.reduce((a, l) => a + l.size, 0);
    let got = 0;
    const t0 = Date.now();
    const files: { title: string; path: string; bytes: number }[] = [];

    const conc = opts.concurrency ?? 3;
    let idx = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const i = idx++;
        const layer = man.layers[i];
        if (!layer) return;
        const title = layer.annotations?.["org.opencontainers.image.title"] ?? `blob-${i}`;
        const out = path.join(dstDir, title);
        const bytes = await this.pullBlob(ref, layer.digest, out, (n) => {
          got += n;
          opts.onProgress?.({ got, total, ratio: total ? got / total : 0, rate: rate(got, t0) });
        });
        files.push({ title, path: out, bytes });
      }
    };
    await Promise.all(Array.from({ length: conc }, worker));
    return { dir: dstDir, files, bytes: got };
  }

  private async pullBlob(ref: Ref, digest: string, out: string, onBytes: (n: number) => void): Promise<number> {
    const fs = await import("node:fs");
    const r = await retry(async () => {
      const resp = await fetch(`${this.base()}/v2/${ref.repo}/blobs/${digest}`, { headers: await this.auth(ref.repo, "pull") });
      if (!resp.ok) throw new Error(`blob GET ${resp.status}`);
      return resp;
    });
    const f = fs.createWriteStream(out);
    const h = createHash("sha256");
    let n = 0;
    const reader = r.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        h.write(value);
        n += value.length;
        onBytes(value.length);
        await new Promise<void>((res, rej) => f.write(Buffer.from(value), (e) => (e ? rej(e) : res())));
      }
    }
    await new Promise<void>((res) => f.end(res));
    const want = digest.replace(/^sha256:/, "");
    const gotDigest = h.digest("hex");
    if (want && gotDigest !== want) throw new Error(`blob ${digest}: sha256 mismatch (${gotDigest})`);
    return n;
  }

  /** Push one file as a single-layer OCI artifact under `ref`. Monolithic blob PUT (ghcr-safe). */
  async push(
    ref: Ref,
    filePath: string,
    opts: { mediaType?: string; title?: string; onProgress?: (p: { sent: number; total: number; ratio: number; rate: string }) => void } = {},
  ): Promise<{ ref: string; digest: string; bytes: number }> {
    const fs = await import("node:fs");
    const stat = await fs.promises.stat(filePath);
    const total = stat.size;
    const t0 = Date.now();

    // 1) read the file, hashing, with progress (a disk is large; stream in chunks to hash).
    const h = createHash("sha256");
    let sent = 0;
    const chunks: Buffer[] = [];
    await new Promise<void>((res, rej) => {
      const rs = fs.createReadStream(filePath, { highWaterMark: 4 << 20 });
      rs.on("data", (c: Buffer) => {
        h.write(c);
        sent += c.length;
        // keep the whole file in memory only if small; otherwise we re-read for the PUT below.
        if (total <= 256 << 20) chunks.push(c);
        opts.onProgress?.({ sent, total, ratio: total ? sent / total : 0, rate: rate(sent, t0) });
      });
      rs.on("end", () => res());
      rs.on("error", rej);
    });
    const digest = `sha256:${h.digest("hex")}`;

    // 2) monolithic blob upload: POST to start (or skip if it exists), then PUT the whole body.
    const body = total <= 256 << 20 ? Buffer.concat(chunks) : await fs.promises.readFile(filePath);
    await retry(async () => {
      const start = await fetch(`${this.base()}/v2/${ref.repo}/blobs/uploads/`, {
        method: "POST",
        headers: await this.auth(ref.repo, "pull,push"),
      });
      if (!start.ok) throw new Error(`blob upload start ${start.status}: ${(await start.text()).slice(0, 160)}`);
      const loc = new URL(start.headers.get("location") ?? "", this.base());
      loc.searchParams.set("digest", digest);
      const put = await fetch(loc, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", ...(await this.auth(ref.repo, "pull,push")) },
        body: new Uint8Array(body),
      });
      if (!put.ok) throw new Error(`blob PUT ${put.status}: ${(await put.text()).slice(0, 160)}`);
    });

    // 3) manifest
    const title = opts.title ?? filePath.split("/").pop() ?? "blob";
    const mediaType = opts.mediaType ?? "application/vnd.easydev.artifact";
    const manifest = {
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.empty.v1+json", digest: "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", size: 2 },
      layers: [{ mediaType, digest, size: total, annotations: { "org.opencontainers.image.title": title } }],
      annotations: { "org.opencontainers.image.title": title },
    };
    await retry(async () => {
      const put = await fetch(`${this.base()}/v2/${ref.repo}/manifests/${ref.tag}`, {
        method: "PUT",
        headers: {
          "content-type": "application/vnd.oci.image.manifest.v1+json",
          ...(await this.auth(ref.repo, "pull,push")),
        },
        body: JSON.stringify(manifest),
      });
      if (!put.ok) throw new Error(`manifest PUT ${put.status}: ${(await put.text()).slice(0, 160)}`);
    });
    return { ref: `${ref.registry}/${ref.repo}:${ref.tag}`, digest, bytes: total };
  }
}

function rate(bytes: number, t0: number): string {
  const secs = Math.max(0.001, (Date.now() - t0) / 1000);
  const bps = bytes / secs;
  const u = ["B/s", "KiB/s", "MiB/s", "GiB/s"];
  let i = 0;
  let x = bps;
  while (x >= 1024 && i < u.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x.toFixed(0)} ${u[i]}`;
}
