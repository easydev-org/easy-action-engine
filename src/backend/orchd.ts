// The ORCHD REST backend: place steps on real GitHub runners through the orchestrator's control API.
//
// orchd exposes a loopback REST API (GHA_CONTROL) that spawns child runners, uploads a workspace, runs
// shell/argv/scripts on them over the agent, and reports a JobResult. This backend is the glue: it is
// what turns a step's `ctx.sh/oci/fs` calls into `/run` requests and streams their output back.
//
// There is ONE child runner per (guest, phase): spawn lazily on first use, reuse for every step in
// that phase, finish at the end. Steps stay thin — they only ever see `ctx`; the mapping to REST lives
// here, so a future "run locally" backend is the same interface.

import type { Backend, StepRun } from "../engine.ts";
import type { Phase, GuestSpec } from "../plan.ts";
import type { StepInstance } from "../step.ts";
import type { StepContext, ShResult, RunnerFacts } from "../context.ts";
import { makeLogger } from "../logger.ts";
import { shellQ, human } from "../util.ts";
import { Registry, parseRef } from "../oci.ts";
import { mkdtemp, writeFile as writeFileBytes, readFile as readFileBytes, rm as rmQuiet, unlink as unlinkQuiet } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { readTree } from "../upload.ts";

/** Normalize a probed GOOS ("darwin"/"linux"/"windows") or label to the platform vocabulary. */
function normalizeOs(os: string): string {
  const l = os.toLowerCase();
  if (l === "darwin" || l === "macos" || l === "mac") return "macos";
  if (l === "windows" || l === "win") return "windows";
  return "linux";
}

interface Child {
  jobname: string;
  run_id?: number;
  target: string;
}

export interface OrchdOptions {
  control: string; // GHA_CONTROL, e.g. http://127.0.0.1:45433
  spawnTarget?: string; // runner label for children (default ubuntu-26.04)
  upload?: Record<string, string | Uint8Array>; // files to put on each child before steps (repo dir, …)
  readyTimeoutSec?: number;
  token?: string; // GITHUB_TOKEN forwarded to steps (oci needs it)
  /** Reuse a child runner across tasks of the same OS (an idle pool) instead of spawning per task. */
  reuse?: boolean;
  /** debug: on a task FAILURE, keep its runner alive and mark it `idle` (POST /state) instead of
   *  finishing it, so a human can inspect the live machine with `ghactrl run --job <jobname>`. */
  debug?: boolean;
}

export class OrchdBackend implements Backend {
  private children = new Map<string, Child>(); // key = guest|phase
  private idle = new Map<string, Child[]>(); // os -> reusable children
  private used = new Set<string>(); // jobnames currently leased by a guest|phase
  private held = new Set<string>(); // debug: failed runners kept alive+idle (survive finishAll)
  private opts: Required<Pick<OrchdOptions, "control" | "spawnTarget" | "readyTimeoutSec">> & OrchdOptions;

  constructor(opts: OrchdOptions) {
    this.opts = {
      spawnTarget: "ubuntu-26.04",
      readyTimeoutSec: 600,
      ...opts,
    };
  }

  /** Liveness: is the child's agent still connected? (cheap /agents membership test) */
  private async alive(jobname: string): Promise<boolean> {
    try {
      const r = await fetch(this.url("/agents"));
      if (!r.ok) return false;
      const j = (await r.json()) as { agents?: { jobname: string }[] };
      return (j.agents ?? []).some((a) => a.jobname === jobname);
    } catch {
      return false;
    }
  }

  private async childFor(key: string, guest: GuestSpec, phase: Phase, strict = true): Promise<Child> {
    const have = this.children.get(key);
    if (have) return have;
    const os = guest.os || this.opts.spawnTarget;
    // REUSE: take an idle child for this OS if one is still alive.
    if (this.opts.reuse) {
      const pool = this.idle.get(os) ?? [];
      while (pool.length) {
        const c = pool.pop()!;
        if (await this.alive(c.jobname)) {
          this.children.set(key, c);
          this.used.add(c.jobname);
          return c;
        }
      }
    }
    const c = await this.spawn(os);
    await this.waitReady(c.jobname);
    if (this.opts.upload && Object.keys(this.opts.upload).length) {
      await this.put(c.jobname, this.opts.upload);
    }
    this.children.set(key, c);
    this.used.add(c.jobname);
    // FAIL FAST: verify every capability this phase's steps declare, BEFORE running anything. The
    // engine's probeCaps() passes strict=false so it can READ the facts and decide to SKIP (not throw).
    if (strict) await this.ensureCaps(c, guest, phase);
    return c;
  }

  // ---- REST helpers ----

  private url(path: string, q: Record<string, string> = {}): string {
    const u = new URL(path, this.opts.control);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return u.toString();
  }

  private async spawn(target: string): Promise<Child> {
    const r = await fetch(this.url("/spawn", { target }), { method: "POST" });
    if (!r.ok) throw new Error(`spawn: HTTP ${r.status} ${await r.text()}`);
    const j = (await r.json()) as { jobname: string; run_id?: number };
    return { jobname: j.jobname, ...(j.run_id !== undefined ? { run_id: j.run_id } : {}), target };
  }

  private async waitReady(jobname: string): Promise<void> {
    // orchd's /wait returns early (observed ~300s cap in the pinned daemon). Keep re-issuing /wait until
    // our own readyTimeoutSec budget is spent, so slow/queued hosted labels (Windows) still get a chance.
    const deadline = Date.now() + this.opts.readyTimeoutSec * 1000;
    let last = "";
    for (;;) {
      const remaining = Math.max(30, Math.round((deadline - Date.now()) / 1000));
      const r = await fetch(this.url("/wait", { jobname, timeout: String(remaining) }), { method: "POST" });
      if (r.ok) return;
      last = `HTTP ${r.status} ${await r.text()}`;
      if (Date.now() >= deadline) throw new Error(`wait ${jobname}: ${last}`);
      await new Promise((res) => setTimeout(res, 2000));
    }
  }

  private async put(jobname: string, files: Record<string, string | Uint8Array>): Promise<void> {
    // Batch like the Python SDK: a whole source tree as ONE giant /put straddles the relay's write and
    // times out ('context deadline exceeded' over an external relay). Send in bounded batches.
    const MAX_BYTES = 3 << 20; // ~3 MiB of base64 per request
    const MAX_FILES = 150;
    let pending: Record<string, string> = {};
    let pendingBytes = 0;
    const flush = async () => {
      if (!Object.keys(pending).length) return;
      const r = await fetch(this.url("/put", { jobname }), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ files: pending }),
      });
      if (!r.ok) throw new Error(`put ${jobname}: HTTP ${r.status} ${await r.text()}`);
      pending = {};
      pendingBytes = 0;
    };
    for (const [p, d] of Object.entries(files)) {
      const b64 = Buffer.from(d as never).toString("base64");
      if (Object.keys(pending).length && (pendingBytes + b64.length > MAX_BYTES || Object.keys(pending).length >= MAX_FILES)) {
        await flush();
      }
      pending[p] = b64;
      pendingBytes += b64.length;
    }
    await flush();
  }

  private async run(jobname: string, body: Record<string, unknown>): Promise<{ ok: boolean; exit: number; output: string[]; error?: string }> {
    const r = await fetch(this.url("/run", { jobname }), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`run ${jobname}: HTTP ${r.status} ${await r.text()}`);
    const j = (await r.json()) as { exit?: number; output?: string[]; error?: string };
    if (j.error) return { ok: false, exit: j.exit ?? 1, output: j.output ?? [], error: j.error };
    return { ok: (j.exit ?? 0) === 0, exit: j.exit ?? 0, output: j.output ?? [] };
  }

  // ---- Backend ----

  /** Engine pre-flight: make sure a child for this guest exists (spawn/reuse), then return its facts.
   *  The engine uses this to SKIP a task whose required caps are missing before any step runs. */
  async probeCaps(guest: GuestSpec): Promise<RunnerFacts> {
    // Use the build phase's child (or smoke if build is empty) — the same one runStep will use.
    const phase: Phase = guest.build.length ? "build" : "smoke";
    const key = `${guest.name}|${phase}`;
    const child = await this.childFor(key, guest, phase, false); // strict=false: read facts, don't throw
    return this.factsOf(child);
  }

  async runStep(guest: GuestSpec, phase: Phase, step: StepInstance, resolvedInputs: unknown, _ctx: StepContext): Promise<StepRun | void> {
    const key = `${guest.name}|${phase}`;
    const child = await this.childFor(key, guest, phase);
    const caps = await this.factsOf(child);
    const ctx = this.makeContext(child.jobname, step, caps);
    // Run the step with RESOLVED inputs; a step returns plain outputs or { outputs, effects }.
    const r = await step.def.run(ctx, resolvedInputs as never);
    if (r && typeof r === "object" && "outputs" in (r as object) && "effects" in (r as object)) {
      const rr = r as { outputs: unknown; effects: { kind: string }[] };
      return { outputs: rr.outputs, effects: rr.effects };
    }
    return { outputs: r as unknown };
  }

  private factsCache = new Map<string, RunnerFacts>();
  private async factsOf(child: Child): Promise<RunnerFacts> {
    const c = this.factsCache.get(child.jobname);
    if (c) return c;
    const f = await this.probe(child.jobname);
    this.factsCache.set(child.jobname, f);
    return f;
  }

  private async probe(jobname: string): Promise<RunnerFacts> {
    const r = await fetch(this.url("/probe", { jobname }));
    const j = (await r.json()) as Record<string, unknown>;
    if (j.error) throw new Error(`probe ${jobname}: ${String(j.error)}`);
    return {
      os: normalizeOs(String(j.os ?? "linux")),
      arch: String(j.arch ?? "amd64"),
      caps: {
        python: !!j.python,
        node: !!j.node,
        docker: !!j.docker,
        bash: !!j.bash,
        kvm: !!j.kvm, // probe reports /dev/kvm existence; undefined => not exposed
        oci: true,
        git: true,
        gh: true, // gh is on every GitHub runner; a check would cost a round-trip
      },
    };
  }

  /** Verify a child MEETS the requirements of a phase's steps; throw a precise message if not. */
  private async ensureCaps(child: Child, guest: GuestSpec, phase: Phase): Promise<RunnerFacts> {
    const facts = await this.factsOf(child);
    const need = new Set<string>();
    for (const s of guest[phase]) {
      for (const r of s.def.requires ?? []) need.add(r);
      // Platform: a step declares its OSes (default linux); the child must be one of them.
      const want = s.def.platforms ?? ["linux"];
      if (!want.includes(facts.os as never)) {
        need.add(`os:${want.join("|")}`);
      }
      if (s.type === "docker") need.add("docker");
      if (s.type === "script" || s.type === "script") need.add("bash");
    }
    const missing: string[] = [];
    for (const r of need) {
      if (r.startsWith("os:")) {
        missing.push(`platform ${facts.os} not in ${r.slice(3)} (step runs ${r.slice(3)})`);
        continue;
      }
      const ok = (facts.caps as Record<string, boolean>)[r];
      if (ok === false) missing.push(r);
    }
    if (missing.length) {
      throw new Error(
        `runner ${facts.os}/${facts.arch} lacks required capability: ${missing.join(", ")} ` +
          `(task ${guest.name}/${phase} needs ${[...need].join(",")})`,
      );
    }
    return facts;
  }

  /** Build a StepContext whose capabilities run through /run on THIS child. */
  private makeContext(jobname: string, step: StepInstance, runner: RunnerFacts): StepContext {
    const log = makeLogger("    ");
    const secretNames = new Set(
      (step.def.effects?.(step.inputs) ?? []).filter((e) => e.kind === "secret.read").map((e) => (e as { name: string }).name),
    );
    return {
      log,
      dryRun: false,
      work: ".",
      runner,
      sh: (cmd, opts) => this.execShell(jobname, cmd, opts?.onLine ?? (() => {}), runner.os),
      fs: {
        read: async (p) => Buffer.from(await this.readFile(jobname, p)),
        write: async (p, data) => {
          const buf = typeof data === "string" ? Buffer.from(data) : data;
          // mkdir -p the parent + base64-decode into place, one /run (binary-safe).
          const b64 = Buffer.from(buf).toString("base64");
          const r = await this.run(jobname, {
            shell: `mkdir -p "$(dirname ${shellQ(p)})" && printf %s ${shellQ(b64)} | base64 -d > ${shellQ(p)}`,
          });
          if (!r.ok) throw new Error(`fs.write ${p}: ${r.error ?? "exit " + r.exit}`);
        },
        exists: async (p) => (await this.run(jobname, { shell: `test -e ${shellQ(p)}` })).ok,
        list: async (p) => (await this.run(jobname, { shell: `ls -1 ${shellQ(p)}` })).output,
      },
      // oci: NATIVE TypeScript client (Registry), NOT a shell `oras`. push = pull the file from the
      // child (GET /get) then push to the registry; pull = fetch from the registry then PUT to the child.
      oci: {
        push: async (src, ref, o) => {
          log.step(`push ${src} → ${ref}`);
          const tmp = await this.downloadToTemp(jobname, src);
          try {
            const reg = this.registryFor(ref);
            const r = await reg.push(parseRef(ref), tmp, {
              ...(src.split("/").pop() ? { title: src.split("/").pop()! } : {}),
              ...(o?.onProgress ? { onProgress: o.onProgress } : {}),
            });
            log.done(`pushed ${r.digest.slice(0, 19)} (${human(r.bytes)})`);
            return { ref: r.ref, digest: r.digest, bytes: r.bytes };
          } finally {
            await unlinkQuiet(tmp);
          }
        },
        pull: async (ref, dst, o) => {
          log.step(`pull ${ref} → ${dst}`);
          const dir = await mkdtemp(joinPath(tmpdir(), "eae-oci-"));
          try {
            const reg = this.registryFor(ref);
            const res = await reg.pull(parseRef(ref), dir, o?.onProgress ? { onProgress: o.onProgress } : {});
            // upload each pulled file to the child under `dst`
            const upload: Record<string, Uint8Array> = {};
            for (const f of res.files) {
              const data = await readFileBytes(f.path);
              upload[`${dst.replace(/\/$/, "")}/${f.title}`] = data;
            }
            await this.put(jobname, upload);
            log.done(`pulled (${human(res.bytes)})`);
            return { ref, path: dst, bytes: res.bytes };
          } finally {
            await rmQuiet(dir, { recursive: true, force: true });
          }
        },
      },
      artifact: {
        // A step's artifacts live in a local store on the ORCHESTRATOR host, under ./artifacts/<name>/.
        // put: pull each runner path back over the agent (/get) into that store.
        // get: push the store's files to the runner under `dst`.
        put: async (name, paths) => {
          log.step(`artifact put ${name}`);
          let bytes = 0;
          const dir = joinPath(process.cwd(), "artifacts", name);
          const { mkdir, writeFile } = await import("node:fs/promises");
          await mkdir(dir, { recursive: true });
          for (const remote of paths) {
            const r = await fetch(this.url("/get", { jobname, path: remote }));
            if (!r.ok) throw new Error(`artifact.put ${remote}: HTTP ${r.status}`);
            const buf = Buffer.from(await r.arrayBuffer());
            await writeFile(joinPath(dir, remote.split("/").pop() ?? "file"), buf);
            bytes += buf.length;
          }
          log.done(`${human(bytes)} → artifacts/${name}`);
          return { name, bytes };
        },
        get: async (name, dst) => {
          log.step(`artifact get ${name} → ${dst}`);
          const dir = joinPath(process.cwd(), "artifacts", name);
          const files = await readTree(dir).catch(() => {
            throw new Error(`artifact.get: no local artifact '${name}' (run an artifact.put for it first)`);
          });
          if (!Object.keys(files).length) throw new Error(`artifact.get: artifact '${name}' is empty or missing`);
          const upload: Record<string, Uint8Array> = {};
          for (const [rel, data] of Object.entries(files)) upload[`${dst.replace(/\/$/, "")}/${rel}`] = data;
          await this.put(jobname, upload);
          log.done("restored");
          return { name, path: dst };
        },
      },
      secret: (name) => {
        if (!secretNames.has(name)) throw new Error(`step did not declare secret.read(${name})`);
        return this.opts.token ?? process.env[name] ?? "";
      },
    };
  }

  private registryFor(ref: string): Registry {
    const r = parseRef(ref);
    const token = this.opts.token ?? process.env.GITHUB_TOKEN ?? "";
    if (!token) throw new Error("oci: no GITHUB_TOKEN to authenticate to the registry");
    return new Registry(r.registry, { username: "x-access-token", token });
  }

  /** Stream a child file to a local temp file (via GET /get), return its path. */
  private async downloadToTemp(jobname: string, remote: string): Promise<string> {
    const dir = await mkdtemp(joinPath(tmpdir(), "eae-pull-"));
    const out = `${dir}/${remote.split("/").pop() ?? "blob"}`;
    const r = await fetch(this.url("/get", { jobname, path: remote }));
    if (!r.ok) throw new Error(`get ${remote}: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    await writeFileBytes(out, buf);
    return out;
  }

  private async readFile(jobname: string, p: string): Promise<Uint8Array> {
    const r = await this.run(jobname, { shell: `base64 -w0 ${shellQ(p)}` });
    if (!r.ok) throw new Error(`read ${p}: ${r.error ?? "exit " + r.exit}`);
    return Buffer.from(r.output.join("").trim(), "base64");
  }

  /** Public so the context factory (below) can reuse the same /run plumbing. On Linux the child runs the
   *  line in its default shell; on Windows/macOS we force `bash -lc` (Git Bash is present on GH runners)
   *  so the SAME bash-syntax command works on every hosted runner. */
  async execShell(jobname: string, cmd: string, onLine: (l: string) => void, os = "linux"): Promise<ShResult> {
    const out: string[] = [];
    const body =
      os === "linux"
        ? { shell: cmd }
        : { argv: ["bash", "-lc", cmd] }; // portable: Git Bash on Windows, /bin/bash on macOS
    const r = await this.run(jobname, {
      ...body,
      timeout: 3600,
      env: this.opts.token ? [`GITHUB_TOKEN=${this.opts.token}`] : [],
    });
    for (const line of r.output) {
      onLine(line);
      out.push(line);
    }
    if (r.error) throw new Error(r.error);
    return { code: r.exit, stdout: async () => out.join("\n") };
  }

  /** Finish every child (a step failed or the plan ended). */
  /** Pull a task's declared `download` paths from its runner into ./artifacts/<task>/. */
  async afterTask(guest: GuestSpec): Promise<string[]> {
    if (!guest.download?.length) return [];
    const child = this.children.get(`${guest.name}|build`) ?? this.children.get(`${guest.name}|smoke`);
    if (!child) return [];
    const out: string[] = [];
    for (const remote of guest.download) {
      const dir = joinPath(process.cwd(), "artifacts", guest.name);
      const r = await fetch(this.url("/get", { jobname: child.jobname, path: remote }));
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(dir, { recursive: true });
      const local = joinPath(dir, remote.split("/").pop() ?? "artifact");
      await writeFile(local, buf);
      out.push(local);
    }
    return out;
  }

  async taskDone(guest: GuestSpec, ok: boolean): Promise<void> {
    const os = guest.os || this.opts.spawnTarget;
    const keys = [...this.children.keys()].filter((k) => k.startsWith(`${guest.name}|`));
    for (const key of keys) {
      const child = this.children.get(key)!;
      this.children.delete(key);
      this.used.delete(child.jobname);
      if (!ok && this.opts.debug) {
        // DEBUG: keep the FAILED runner alive and mark it idle, so a human can inspect it.
        try {
          await fetch(this.url("/state"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jobname: child.jobname, state: "idle" }),
          });
        } catch {
          /* best effort */
        }
        this.held.add(child.jobname);
        continue; // do NOT finish; leave the agent running
      }
      if (ok && this.opts.reuse && (await this.alive(child.jobname))) {
        // RELEASE to the idle pool for a later task on the same OS (no re-spawn).
        this.idle.set(os, [...(this.idle.get(os) ?? []), child]);
        continue;
      }
      try {
        await fetch(this.url("/finish", { jobname: child.jobname }), { method: "POST" });
      } catch {
        /* best effort */
      }
    }
  }

  async finishAll(): Promise<void> {
    const all = [...this.children.values(), ...[...this.idle.values()].flat()];
    for (const c of all) {
      if (this.held.has(c.jobname)) continue; // debug-held: leave it for the human
      try {
        await fetch(this.url("/finish", { jobname: c.jobname }), { method: "POST" });
      } catch {
        /* best effort */
      }
    }
    this.children.clear();
    this.idle.clear();
  }
}
