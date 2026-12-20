import { createHash } from "crypto";
import * as esbuild from "esbuild";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const HOST_SOURCE_DIR = fileURLToPath(new URL("../host/", import.meta.url));
const NATIVE_PACKAGE = "node-pty";

function readJson(fileName) {
  return JSON.parse(fs.readFileSync(path.join(HOST_SOURCE_DIR, fileName), "utf8"));
}

function lockedEntriesOf(lockedPackages, packageName) {
  const entryKey = `node_modules/${packageName}`;
  const lockedPackage = lockedPackages[entryKey];
  const dependencyEntries = Object.keys(lockedPackage.dependencies ?? {}).map((name) => lockedEntriesOf(lockedPackages, name));
  return Object.assign({ [entryKey]: lockedPackage }, ...dependencyEntries);
}

// The host's own code ships as one file. node-pty is native, so only its lockfile entry ships, and turning the switch on installs it.
export async function buildHost(outputDir) {
  if (!fs.existsSync(path.join(HOST_SOURCE_DIR, "node_modules"))) {
    throw new Error("The host's packages are missing. Run `npm ci` in host/ first.");
  }
  const { name, version, dependencies } = readJson("package.json");
  const { lockfileVersion, packages } = readJson("package-lock.json");
  const installedPackage = { name, version, private: true, dependencies: { [NATIVE_PACKAGE]: dependencies[NATIVE_PACKAGE] } };
  const installedLock = {
    name,
    version,
    lockfileVersion,
    requires: true,
    packages: { "": installedPackage, ...lockedEntriesOf(packages, NATIVE_PACKAGE) },
  };
  const { outputFiles } = await esbuild.build({
    entryPoints: [path.join(HOST_SOURCE_DIR, "src", "cli.ts")],
    absWorkingDir: HOST_SOURCE_DIR,
    bundle: true,
    write: false,
    external: [NATIVE_PACKAGE],
    format: "cjs",
    platform: "node",
    target: "node22",
  });
  const files = {
    "cli.js": outputFiles[0].text,
    "package.json": `${JSON.stringify(installedPackage, null, 2)}\n`,
    "package-lock.json": `${JSON.stringify(installedLock, null, 2)}\n`,
  };
  const contentHash = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
  files["build.json"] = `${JSON.stringify({ contentHash, builtAtMs: Date.now() })}\n`;
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  for (const [fileName, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(outputDir, fileName), text);
  }
}
