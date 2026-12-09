// E2E: language build steps + proto. Each SKIPS when its toolchain is not installed (LocalBackend's
// capability gate turns "tool missing" into a skip). Creates a throwaway project per tool.
import { test, summary } from "./harness.ts";
import { go, rust, java, dotnet, proto } from "../src/index.ts";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

// dotnet.build
const ddir = mkdtempSync(join(tmpdir(), "eae-dotnet-"));
await test("dotnet.build (skips if no dotnet)", dotnet.build, { dir: ddir, action: "build" });

// proto.buf_generate (needs `buf` + a buf.gen.yaml)
const pdir = mkdtempSync(join(tmpdir(), "eae-proto-"));
writeFileSync(join(pdir, "buf.gen.yaml"), "version: v2\n");
await test("proto.buf_generate (skips if no buf)", proto.buf_generate, { dir: pdir, template: "buf.gen.yaml" });

process.exit(summary());
