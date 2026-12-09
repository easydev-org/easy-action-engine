// SIDE EFFECTS — what a Step MIGHT do (declared) and what it DID (reported at runtime).
//
// A Step declares its possible effects with a discriminated union so the engine can, BEFORE running:
//   - dry-run/plan: print "this run will publish N images, start M servers, write K files",
//   - detect conflicts: two steps pushing the SAME oci tag, two servers on the SAME port,
//   - enforce policy/capability: an effect the runner cannot satisfy (no network, no kvm) fails fast,
//   - build the DAG: consuming a produced ref implies a dependency.
// At runtime the Step returns the CONCRETE effects it actually caused, so the engine can list them in
// the final report and CLEAN UP exactly what this run did (delete the tags it pushed, stop its servers).
//
// `sh`/`py` execute arbitrary code and cannot be described precisely — they declare `opaque`, honestly.

export type EgressSpec = { host?: string };

export type EffectDecl =
  | { kind: "oci.push"; ref: string }                              // publish an image/tag to a registry
  | { kind: "oci.pull"; ref: string }
  | { kind: "artifact.put"; name: string }                         // upload a CI artifact
  | { kind: "artifact.get"; name: string }
  | { kind: "server.listen"; port: number; proto: "http" | "tcp" } // publish a live service (relay proxy)
  | { kind: "file.write"; path: string }
  | { kind: "git.push"; branch: string; remote?: string }          // push a branch (cleanup: delete it)
  | { kind: "pr.open"; head: string; base?: string }              // open/update a pull request
  | { kind: "net.egress"; host?: string }                          // outbound network
  | { kind: "secret.read"; name: string }
  | { kind: "opaque"; note: string };                              // arbitrary code (sh/py): unknowable

// A CONCRETE effect reported after running — same shapes, plus facts (digest, url, bytes…).
export type Effect =
  | { kind: "oci.push"; ref: string; digest?: string; bytes?: number }
  | { kind: "oci.pull"; ref: string; bytes?: number }
  | { kind: "artifact.put"; name: string; bytes?: number }
  | { kind: "artifact.get"; name: string }
  | { kind: "server.listen"; port: number; proto: "http" | "tcp"; url?: string }
  | { kind: "file.write"; path: string; bytes?: number }
  | { kind: "git.push"; branch: string; remote?: string }
  | { kind: "pr.open"; head: string; base?: string; url?: string }
  | { kind: "net.egress"; host?: string }
  | { kind: "secret.read"; name: string }
  | { kind: "opaque"; note: string };

/** Key used to detect "two steps produce the same thing" (same oci tag / port / artifact / branch). */
export function effectKey(e: EffectDecl): string | null {
  switch (e.kind) {
    case "oci.push":
      return `oci.push:${e.ref}`;
    case "server.listen":
      return `server.listen:${e.proto}:${e.port}`;
    case "artifact.put":
      return `artifact.put:${e.name}`;
    case "file.write":
      return `file.write:${e.path}`;
    case "git.push":
      return `git.push:${e.branch}`;
    case "pr.open":
      return `pr.open:${e.head}`;
    default:
      return null;
  }
}

/** One-line human description, used by `--plan` and the final report. */
export function describeEffect(e: EffectDecl | Effect): string {
  switch (e.kind) {
    case "oci.push":
      return `publish   ${e.ref}` + ("digest" in e && e.digest ? `  @${e.digest.slice(0, 19)}` : "");
    case "oci.pull":
      return `pull      ${e.ref}`;
    case "artifact.put":
      return `artifact  ${e.name}`;
    case "artifact.get":
      return `fetch     artifact ${e.name}`;
    case "server.listen":
      return `serve     :${e.port}/${e.proto}` + ("url" in e && e.url ? `  → ${e.url}` : "");
    case "file.write":
      return `write     ${e.path}`;
    case "git.push":
      return `branch    ${e.branch}`;
    case "pr.open":
      return `pr        ${e.head} → ${e.base ?? "main"}` + ("url" in e && e.url ? `  ${e.url}` : "");
    case "net.egress":
      return `network   ${e.host ?? "(any outbound)"}`;
    case "secret.read":
      return `secret    ${e.name}`;
    case "opaque":
      return `opaque    ${e.note}`;
  }
}
