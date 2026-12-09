// A small, dependency-free console renderer for steps: a `▸/✓` tree with an overwritten progress line.

import type { StepLogger } from "./log.ts";

const isTTY = process.stdout.isTTY === true;

export function makeLogger(indent = "    "): StepLogger {
  let dirty = false; // a progress line is currently drawn and not cleared
  const clear = () => {
    if (dirty && isTTY) process.stdout.write("\r\x1b[2K");
    dirty = false;
  };
  return {
    step(msg) {
      clear();
      process.stdout.write(`${indent}▸ ${msg}\n`);
    },
    line(msg) {
      clear();
      process.stdout.write(`${indent}  ${msg}\n`);
    },
    progress(fraction, rate, detail) {
      const pct = Math.max(0, Math.min(1, fraction)) * 100;
      const w = 20;
      const filled = Math.round((pct / 100) * w);
      const bar = "█".repeat(filled) + "░".repeat(w - filled);
      const extra = [rate, detail].filter(Boolean).join("  ");
      const text = `${indent}  ${bar} ${pct.toFixed(0).padStart(3)}%  ${extra}`;
      if (isTTY) {
        process.stdout.write(`\r\x1b[2K${text}`);
        dirty = true;
      } else if (Math.round(pct) % 25 === 0) {
        process.stdout.write(`${text}\n`);
      }
    },
    done(msg) {
      clear();
      if (msg) process.stdout.write(`${indent}✓ ${msg}\n`);
    },
    group(name) {
      clear();
      process.stdout.write(`${indent}▼ ${name}\n`);
    },
    endGroup() {},
  };
}
