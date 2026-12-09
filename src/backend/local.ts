// A LOCAL backend: run a plan on THIS machine (no GitHub, no orchd). `sh` is a real shell, `fs` is the
// real filesystem, `oci` is the native Registry client, `secret` reads the env. This is what makes
// step e2e tests real (they exercise the actual shell/fs/oci the step drives), and it doubles as a
// "run my plan locally" feature. Capabilities are probed by actually looking for the binaries.

import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import type { Backend, StepRun } from "../engine.ts";
import type { Phase, GuestSpec } from "../plan.ts";
import type { StepInstance } from "../step.ts";
import type { StepContext, ShResult, RunnerFacts } from "../context.ts";
import { makeLogger } from "../logger.ts";
import { Registry, parseRef } from "../oci.ts";
import { mkdir, readFile, writeFile, stat, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

export interface LocalOptions {
  work?: string; // working dir for sh/fs (default: process.cwd())
  token?: string; // GITHUB_TOKEN for oci
  env?: Record<string, string>;
}

function which(bin: string): boolean {
  try {
    execFileSync("bash", ["-lc", `command -v ${bin} >/dev/null 2>&1`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export class LocalBackend implements Backend {
  private workOpt: string | null = null;
  private get work(): string {
    return this.workOpt ?? process.cwd();
  }
  private token: string;
  private env: Record<string, string>;
  private facts: RunnerFacts;

  constructor(opts: LocalOptions = {}) {
    this.workOpt = opts.work ?? null;
    this.token = opts.token ?? process.env.GITHUB_TOKEN ?? "";
    this.env = { ...process.env, ...(opts.env ?? {}) } as Record<string, string>;
    this.facts = this.probeFacts();
  }

  /** Measure capabilities LIVE (called at construction and on every probeCaps) so a cap that only becomes
   *  available mid-run — e.g. qemu installed by an earlier step — is seen. `kvm` = /dev/kvm exists. */
  private probeFacts(): RunnerFacts {
    return {
      os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
      arch: process.arch === "x64" ? "amd64" : process.arch,
      caps: {
        bash: which("bash"),
        python: which("python3") || which("python"),
        node: which("node"),
        docker: which("docker"),
        // kvm = the kernel exposes /dev/kvm. (The qemu BINARY is provided separately by qemu.install.)
        kvm: existsSync("/dev/kvm"),
        git: which("git"),
        gh: which("gh"),
        buf: which("buf"),
        cargo: which("cargo"),
        go: which("go"),
        java: which("java"),
        mvn: which("mvn"),
        gradle: which("gradle"),
        dotnet: which("dotnet"),
        kubectl: which("kubectl"),
        oci: true,
      },
    };
  }

  async probeCaps(_guest: GuestSpec): Promise<RunnerFacts> {
    this.facts = this.probeFacts(); // re-measure so mid-run installs are reflected
    return this.facts;
  }

  async runStep(guest: GuestSpec, phase: Phase, step: StepInstance, resolvedInputs: unknown, _ctx: StepContext): Promise<StepRun | void> {
    // Platform gate: a step declares the OSes it supports (default linux). This host must be one.
    const plat = this.facts.os;
    const want = step.def.platforms ?? ["linux"];
    if (!want.includes(plat as never)) {
      throw new Error(`step ${step.type} runs only on ${want.join("/")}; this host is ${plat}`);
    }
    // Capability gate, same as the orchd backend.
    const need = new Set<string>(step.def.requires ?? []);
    const missing = [...need].filter((r) => this.facts.caps[r] === false);
    if (missing.length) {
      throw new Error(`local runner lacks capability: ${missing.join(", ")} (step ${step.type})`);
    }
    const ctx = this.makeContext(step);
    const r = await step.def.run(ctx, resolvedInputs as never);
    if (r && typeof r === "object" && "outputs" in (r as object) && "effects" in (r as object)) {
      const rr = r as { outputs: unknown; effects: { kind: string }[] };
      return { outputs: rr.outputs, effects: rr.effects };
    }
    return { outputs: r as unknown };
  }

  private makeContext(step: StepInstance): StepContext {
    const log = makeLogger("    ");
    const secrets = new Set((step.def.effects?.(step.inputs) ?? []).filter((e) => e.kind === "secret.read").map((e) => (e as { name: string }).name));
    return {
      log,
      dryRun: false,
      work: this.work,
      runner: this.facts,
      sh: (cmd, opts) => this.sh(cmd, opts?.onLine),
      fs: {
        read: (p) => readFile(p),
        write: async (p, d) => {
          await mkdir(dirname(p), { recursive: true });
          await writeFile(p, d as never);
        },
        exists: async (p) => {
          try {
            await stat(p);
            return true;
          } catch {
            return false;
          }
        },
        list: (p) => readdir(p),
      },
      oci: {
        push: async (src, ref, o) => {
          if (!this.token) throw new Error("oci.push needs GITHUB_TOKEN");
          const r = parseRef(ref);
          const reg = new Registry(r.registry, { username: "x-access-token", token: this.token });
          return reg.push(r, src, o?.onProgress ? { onProgress: o.onProgress } : {});
        },
        pull: async (ref, dst, o) => {
          if (!this.token) throw new Error("oci.pull needs GITHUB_TOKEN");
          const r = parseRef(ref);
          const reg = new Registry(r.registry, { username: "x-access-token", token: this.token });
          const res = await reg.pull(r, dst, o?.onProgress ? { onProgress: o.onProgress } : {});
          return { ref, path: dst, bytes: res.bytes };
        },
      },
      artifact: {
        put: async (name, paths) => {
          const dir = join("artifacts", name);
          await mkdir(dir, { recursive: true });
          let bytes = 0;
          const { copyFile } = await import("node:fs/promises");
          for (const p of paths) {
            const dst = join(dir, p.split("/").pop() ?? "file");
            await copyFile(p, dst);
            bytes += (await stat(dst)).size;
          }
          return { name, bytes };
        },
        get: async (name, dst) => {
          const dir = join("artifacts", name);
          const names = await readdir(dir).catch(() => {
            throw new Error(`artifact.get: no local artifact '${name}'`);
          });
          const { copyFile } = await import("node:fs/promises");
          await mkdir(dst, { recursive: true });
          for (const f of names) await copyFile(join(dir, f), join(dst, f));
          return { name, path: dst };
        },
      },
      secret: (name) => {
        if (!secrets.has(name)) throw new Error(`step did not declare secret.read(${name})`);
        return this.env[name] ?? "";
      },
    };
  }

  private sh(cmd: string, onLine?: (l: string) => void): Promise<ShResult> {
    return new Promise((resolve) => {
      const p = spawn("bash", ["-lc", cmd], { cwd: this.work, env: this.env });
      const out: string[] = [];
      let buf = "";
      const onData = (d: Buffer) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          out.push(line);
          onLine?.(line);
        }
      };
      p.stdout.on("data", onData);
      p.stderr.on("data", onData);
      p.on("close", (code) => {
        if (buf) {
          out.push(buf);
          onLine?.(buf);
        }
        resolve({ code: code ?? 0, stdout: async () => out.join("\n") });
      });
    });
  }
}
