// Runs androidRig.ts for the Android app's end-to-end test: node host/test/androidRig.mjs
import { execFileSync } from "child_process";
import * as esbuild from "esbuild";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const testDir = fileURLToPath(new URL(".", import.meta.url)).replace(/[\\/]$/, "");
const hostDir = path.dirname(testDir);
// Under node_modules, so that the bundle finds node-pty.
const bundle = path.join(hostDir, "node_modules", ".cache", `android-rig-${process.pid}.cjs`);
const typescript = path.join(hostDir, "node_modules", "typescript", "bin", "tsc");

execFileSync(process.execPath, [typescript, "-p", "tsconfig.build.json"], { cwd: hostDir, stdio: ["ignore", "ignore", "inherit"] });
await esbuild.build({
  entryPoints: [path.join(testDir, "androidRig.ts")],
  outfile: bundle,
  bundle: true,
  external: ["node-pty"],
  define: { __dirname: JSON.stringify(testDir) },
  format: "cjs",
  platform: "node",
  target: "node22",
  logLevel: "error",
});
await import(pathToFileURL(bundle).href);
fs.rmSync(bundle);
