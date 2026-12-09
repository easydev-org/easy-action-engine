// The controlled capabilities a Step gets. A step NEVER touches `process`/`child_process`/the network
// directly through these; it uses this context. That is what makes the ecosystem safe by construction:
// later the engine can run a step in another process/container and hand it the SAME context shape.
//
//   log      — its own logger (step/line/progress/…)
//   sh       — run a shell line on the runner, streamed; returns { code, stdout() }
//   fs       — read/write/list files on the runner (and locally during dry-run)
//   oci      — push/pull OCI artifacts with byte progress
//   artifact — put/get CI artifacts
//   secret   — read ONLY the secrets this step declared via `secret.read` effect
//   runner   — facts about the runner (os, arch, caps measured by /probe)

import type { StepLogger } from "./log.ts";

export interface ShResult {
  code: number;
  stdout(): Promise<string>;
}

export interface ShOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** Called with each output line as it is produced (streamed). */
  onLine?: (line: string) => void;
  /** Called with cumulative output bytes so a caller can render progress. */
  onBytes?: (bytes: number) => void;
  timeoutMs?: number;
}

export interface Sh {
  (cmd: string, opts?: ShOptions): Promise<ShResult>;
}

export interface Fs {
  read(path: string): Promise<Buffer>;
  write(path: string, data: Buffer | string): Promise<void>;
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<string[]>;
}

export interface Oci {
  push(src: string, ref: string, opts?: { onProgress?: (p: { sent: number; total: number; ratio: number; rate: string }) => void }): Promise<{ ref: string; digest: string; bytes: number }>;
  pull(ref: string, dst: string, opts?: { onProgress?: (p: { got: number; total: number; ratio: number; rate: string }) => void }): Promise<{ ref: string; path: string; bytes: number }>;
}

export interface Artifact {
  put(name: string, paths: string[]): Promise<{ name: string; bytes: number }>;
  get(name: string, dst: string): Promise<{ name: string; path: string }>;
}

export interface RunnerFacts {
  os: string; // "linux" | "windows" | "macos"
  arch: string; // "amd64" | "arm64"
  caps: Record<string, boolean>; // measured by the child's /probe (python, docker, kvm, node, …)
}

export interface StepContext {
  log: StepLogger;
  sh: Sh;
  fs: Fs;
  oci: Oci;
  artifact: Artifact;
  secret(name: string): string;
  runner: RunnerFacts;
  /** absolute work dir on the runner for this task */
  work: string;
  /** true during `--plan` / dry-run: do not actually perform side effects */
  dryRun: boolean;
}
