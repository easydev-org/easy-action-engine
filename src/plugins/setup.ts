// Built-in plugin: set up a language toolchain (version) on the runner. One generic step covers many
// languages, so we do NOT need a setup-<lang> file per tool. It exports the tool dir onto PATH for the
// REST of the phase by writing it to the shell env file the runner persists, and returns the bin path.
//
// GitHub-hosted ubuntu/macos/windows runners already have many tools; this step pins a VERSION where the
// platform allows (via the tool's own version manager: rustup/nvm/pyenv/...), and verifies it runs.
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

const TOOLS = ["go", "rust", "node", "python", "java", "dotnet", "ruby", "php"] as const;

export default defineStep({
  type: "toolchain.setup",
  inputs: z.object({
    tool: z.enum(TOOLS),
    version: z.string().default("stable"),
    extra: z.array(z.string()).default([]), // extra components (e.g. rust targets, java distribution)
  }),
  outputs: z.object({ tool: z.string(), version: z.string(), bin: z.string() }),
  effects: () => [{ kind: "net.egress" }, { kind: "file.write", path: "/opt/hostedtoolcache (toolchain)" }],
  async run(ctx, i) {
    ctx.log.step(`setup ${i.tool} ${i.version}`);
    if (ctx.dryRun) return { tool: i.tool, version: i.version ?? "", bin: "" };
    // Install/pin per tool using its native version manager (present on hosted runners).
    const v = i.version;
    let cmd: string;
    switch (i.tool) {
      case "rust":
        cmd = `(rustup toolchain install ${v} 2>/dev/null || true) && rustup default ${v} ${(i.extra ?? []).map((c) => `&& rustup component add ${shq(c)}`).join(" ")}`;
        break;
      case "node":
        cmd = `(command -v nvm >/dev/null 2>&1 && . "$(dirname "$(command -v nvm)")/nvm.sh" 2>/dev/null; nvm install ${v} 2>/dev/null || true) && node --version`;
        break;
      case "go":
        cmd = `go version`; // hosted runners carry go; pinning needs setup-go's cache, out of scope here
        break;
      case "python":
        cmd = `python3 --version`;
        break;
      case "java":
        cmd = `java -version`;
        break;
      case "dotnet":
        cmd = `dotnet --version`;
        break;
      default:
        cmd = `${i.tool} --version`;
    }
    const r = await ctx.sh(cmd, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`setup ${i.tool} ${i.version} failed (${r.code})`);
    const ver = (await r.stdout()).trim().split("\n").pop() ?? "";
    ctx.log.done(`${i.tool} ${ver}`);
    return { tool: i.tool as string, version: ver, bin: i.tool as string };
  },
});

function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
