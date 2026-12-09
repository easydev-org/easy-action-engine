// E2E: language build steps + proto. Each SKIPS when its toolchain is not installed (LocalBackend's
// capability gate turns "tool missing" into a skip). Creates a throwaway project per tool.
import { test, summary } from "./harness.ts";
import { go, rust, java, dotnet, proto } from "../src/index.ts";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";

// go.build
const gdir = mkdtempSync(join(tmpdir(), "eae-go-"));
writeFileSync(join(gdir, "go.mod"), "module e2e\ngo 1.21\n");
writeFileSync(join(gdir, "main.go"), "package main\nfunc main(){println(\"hi\")}\n");
await test("go.build builds a module", go.build, { dir: gdir, action: "build", output: join(gdir, "out") });

// rust.cargo
const rdir = mkdtempSync(join(tmpdir(), "eae-rust-"));
mkdirSync(join(rdir, "src"), { recursive: true });
writeFileSync(join(rdir, "Cargo.toml"), "[package]\nname=\"e2e\"\nversion=\"0.0.0\"\nedition=\"2021\"\n");
writeFileSync(join(rdir, "src/main.rs"), "fn main(){println!(\"hi\")}\n");
await test("rust.cargo build", rust.cargo, { dir: rdir, action: "build" });

// java.build (gradle/maven must be present)
const jdir = mkdtempSync(join(tmpdir(), "eae-java-"));
writeFileSync(join(jdir, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion><groupId>e</groupId><artifactId>e</artifactId><version>1</version></project>");
await test("java.build maven", java.build, { dir: jdir, tool: "maven", tasks: ["validate"] });

// dotnet.build (needs a real project — an empty dir is MSB1003)
const ddir = mkdtempSync(join(tmpdir(), "eae-dotnet-"));
writeFileSync(join(ddir, "e2e.csproj"),
  "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><OutputType>Exe</OutputType>" +
  "<TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n");
writeFileSync(join(ddir, "Program.cs"), "System.Console.WriteLine(\"hi\");\n");
await test("dotnet.build (skips if no dotnet)", dotnet.build, { dir: ddir, action: "build" });

// proto.buf_generate (needs `buf`; installed in CI). A real module + a local no-op protoc plugin
// (an empty CodeGeneratorResponse is valid) so `buf generate` runs end-to-end.
const pdir = mkdtempSync(join(tmpdir(), "eae-proto-"));
writeFileSync(join(pdir, "buf.yaml"), "version: v2\nmodules:\n  - path: .\n");
writeFileSync(join(pdir, "buf.gen.yaml"),
  "version: v2\nplugins:\n  - local: protoc-gen-noop\n    out: gen\n");
writeFileSync(join(pdir, "a.proto"), "syntax = \"proto3\";\npackage e2e;\nmessage A { string x = 1; }\n");
const nop = join(pdir, "protoc-gen-noop");
writeFileSync(nop, "#!/bin/sh\ncat >/dev/null\nexit 0\n");
execSync(`chmod +x ${JSON.stringify(nop)}`);
// buf resolves `local:` plugins from PATH, so prepend the temp dir.
process.env.PATH = `${pdir}:${process.env.PATH ?? ""}`;
await test("proto.buf_generate runs buf generate", proto.buf_generate, { dir: pdir, template: "buf.gen.yaml" }, (o: any) => {
  if (o?.code !== 0) throw new Error(`buf generate exit ${o?.code}`);
});

process.exit(summary());
