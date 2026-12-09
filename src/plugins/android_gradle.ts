// Built-in plugin: Android app build via Gradle (Android SDK is preinstalled on the ubuntu-26.04 runner).
import { z } from "../zod.ts";
import { defineStep } from "../step.ts";

export default defineStep({
  type: "android.gradle",
  inputs: z.object({
    dir: z.string().default("."),
    task: z.string().default("assembleDebug"),
    args: z.array(z.string()).default([]),
  }),
  outputs: z.object({ code: z.number(), apks: z.array(z.string()) }),
  effects: () => [{ kind: "file.write", path: "**/build/outputs" }],
  requires: ["java"],
  async run(ctx, i) {
    ctx.log.step(`android gradle ${i.task}`);
    if (ctx.dryRun) return { code: 0, apks: [] };
    const args = (i.args ?? []).map(shq).join(" ");
    const env = `ANDROID_HOME=\${ANDROID_HOME:-/usr/local/lib/android/sdk} ANDROID_SDK_ROOT=\${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk} `;
    const cmd = `${env}( [ -x ./gradlew ] && ./gradlew ${shq(i.task ?? "assembleDebug")} ${args} || gradle ${shq(i.task ?? "assembleDebug")} ${args} )`;
    const r = await ctx.sh(`cd ${shq(i.dir ?? ".")} && ${cmd}`, { onLine: (l) => ctx.log.line(l) });
    if (r.code !== 0) throw new Error(`android gradle failed (${r.code})`);
    const apk = await ctx.sh(`cd ${shq(i.dir ?? ".")} && find . -name '*.apk' -path '*outputs*' 2>/dev/null | head -20`);
    const apks = (await apk.stdout()).trim().split("\n").filter(Boolean);
    ctx.log.done(apks.length ? `${apks.length} apk(s)` : "ok");
    return { code: 0, apks };
  },
});
function shq(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
