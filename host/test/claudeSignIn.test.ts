import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isProcessAlive } from "../../src/processTable";
import { ClaudeSignIn } from "../src/claudeSignIn";
import { waitUntil } from "./testTerminal";

// Like Claude, it goes on after its input is closed.
const STAND_IN = `
require("fs").writeFileSync(process.argv[2], String(process.pid));
process.stdout.write("visit:\\n" + process.argv[3] + "\\nPaste code here > ");
setInterval(() => {}, 1000);
`;
const LINK = "https://claude.ai/oauth/authorize?state=x";

describe("the program that signs in to Claude", () => {
  const permit = new AbortController().signal;
  let directory: string;
  let pidFile: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "sign in "));
    pidFile = path.join(directory, "pid");
    fs.writeFileSync(path.join(directory, "claude.js"), STAND_IN);
    fs.writeFileSync(path.join(directory, "claude.cmd"), `@"${process.execPath}" "%~dp0claude.js" "%~dp0pid" "${LINK}"\r\n`);
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

  function signInOf(program: "claude.js" | "claude.cmd", { lifetimeMs = 60_000, link = LINK } = {}): ClaudeSignIn {
    const script = path.join(directory, program);
    const [file, args] = program === "claude.js" ? [process.execPath, [script, pidFile, link]] : [script, []];
    return new ClaudeSignIn({ findProgram: async () => ({ file, args }), lifetimeMs });
  }

  const pid = (): number => Number(fs.readFileSync(pidFile, "utf8"));
  const hasEnded = () => waitUntil(() => !isProcessAlive(pid()), "the sign-in's program to end");

  it("ends when its time is up", async () => {
    await signInOf("claude.js", { lifetimeMs: 1_500 }).start("phone", permit);
    expect(isProcessAlive(pid())).toBe(true);
    await hasEnded();
  });

  it("ends with the phone that asked, and not with another one", async () => {
    const signIn = signInOf("claude.js");
    const { signInId } = await signIn.start("phone", permit);
    signIn.cancelOf("other");
    expect(isProcessAlive(pid())).toBe(true);
    signIn.cancelOf("phone");
    await hasEnded();
    await expect(signIn.finish("phone", { signInId, code: "a#b" }, permit)).rejects.toMatchObject({ code: "signInFailed" });
  });

  it("is refused when its link leads somewhere else", async () => {
    for (const link of ["https://claude.ai.evil.example/x", "https://claude.ai@evil.example/x", "http://claude.ai/x"]) {
      const signIn = signInOf("claude.js", { link });
      const start = signIn.start("phone", permit);
      await waitUntil(() => fs.existsSync(pidFile) && pid() > 0, "the program");
      signIn.cancel();
      await expect(start).rejects.toMatchObject({ code: "signInFailed" });
      await hasEnded();
      fs.rmSync(pidFile);
    }
  });

  it.runIf(process.platform === "win32")("ends with the batch file that started it", async () => {
    const signIn = signInOf("claude.cmd");
    await signIn.start("phone", permit);
    signIn.cancel();
    await hasEnded();
  });
});
