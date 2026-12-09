// The logger a Step writes to. Each Step type uses it in the way that suits it (progress bars for
// uploads, line streaming for shells, console tails for boots) but the SHAPE is uniform, so every
// step's output reads the same in the run tree.

export interface StepLogger {
  /** A headline line for this step (e.g. "push ghcr → :rootfs-alpine-disk"). */
  step(msg: string): void;
  /** A raw streamed line (shell output, console lines). Printed as-is under the step. */
  line(msg: string): void;
  /** A single-line, overwritten progress meter: progress(0.73, "34 MiB/s", "520/757 MiB"). */
  progress(fraction: number, rate?: string, detail?: string): void;
  /** Clear the current progress line (call when the step finishes). */
  done(msg?: string): void;
  /** Collapsible group (like GHA ::group::). */
  group(name: string): void;
  endGroup(): void;
}
