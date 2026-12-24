// Builds the Go service and puts it where Tauri looks for bundled programs.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const triple = process.env.SAFA_TARGET || execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim();
const arch = triple.startsWith("aarch64") ? "arm64" : "amd64";
const os = triple.includes("windows") ? "windows" : triple.includes("darwin") ? "darwin" : "linux";
const out = `../src-tauri/binaries/safad-${triple}${os === "windows" ? ".exe" : ""}`;

mkdirSync("src-tauri/binaries", { recursive: true });
execFileSync("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", out, "."], {
  cwd: "service",
  stdio: "inherit",
  env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: "0" },
});
console.log(`Built ${out.slice(3)}`);
