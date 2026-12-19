import { execFile, spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isolatedEnvironment, isolateHostScript } from "./isolatedEnvironment";

// No such file, so nothing would start even without the guard.
const NO_TAILSCALE = path.join(__dirname, "none", "tailscale.exe");
const REFUSAL = "A test tried to start the real Tailscale";
const TAILNET_LINK = path.join(__dirname, "..", "dist", "host", "src", "tailnetLink.js");
const REPORT = `
let refusal = "";
try { require("child_process").execFile(${JSON.stringify(NO_TAILSCALE)}, ["status"], () => undefined); } catch (error) { refusal = error.message; }
console.log(JSON.stringify({ found: require(${JSON.stringify(TAILNET_LINK)}).findTailscale() ?? null, home: require("os").homedir(), refusal }));
`;

let workDir: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-isolated-"));
});

afterEach(() => fs.rmSync(workDir, { recursive: true, force: true }));

it("hides Tailscale and the home folder from a host under test, and refuses to start Tailscale", () => {
  const { stdout } = spawnSync(process.execPath, ["-e", REPORT], { env: isolatedEnvironment(workDir), encoding: "utf8" });
  expect(JSON.parse(stdout)).toEqual({ found: null, home: workDir, refusal: REFUSAL });
});

it("does so in a host script that gets none of the test's environment", () => {
  const script = path.join(workDir, "host.js");
  fs.writeFileSync(script, REPORT);
  isolateHostScript(script, workDir);
  const { stdout } = spawnSync(process.execPath, [script], { env: { SystemRoot: process.env.SystemRoot }, encoding: "utf8" });
  expect(JSON.parse(stdout)).toEqual({ found: null, home: workDir, refusal: REFUSAL });
});

it("refuses to start Tailscale from the tests themselves", () => {
  expect(() => execFile(NO_TAILSCALE, ["status"], () => undefined)).toThrow(REFUSAL);
  expect(() => spawn(NO_TAILSCALE, ["serve"])).toThrow(REFUSAL);
});
