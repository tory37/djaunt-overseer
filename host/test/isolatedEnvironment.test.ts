import { spawnSync } from "child_process";
import * as path from "path";
import { expect, it } from "vitest";
import { isolatedEnvironment } from "./isolatedEnvironment";

it("hides a real Tailscale from a host under test", () => {
  const tailnetLink = path.join(__dirname, "..", "dist", "host", "src", "tailnetLink.js");
  const code = `console.log(require(${JSON.stringify(tailnetLink)}).findTailscale() === undefined)`;
  const { stdout } = spawnSync(process.execPath, ["-e", code], { env: isolatedEnvironment(__dirname), encoding: "utf8" });
  expect(stdout.trim()).toBe("true");
});
