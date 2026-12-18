import * as fs from "fs";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it } from "vitest";
import { resolveLoginShell } from "../../src/loginShell";
import { resumeCodexSession, startNewSession } from "../../src/terminals";
import { fake, ThemeColor, ThemeIcon } from "../fakes/vscode";

const SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const LOG = { appendLine: () => undefined } as unknown as vscode.OutputChannel;
const LOGIN_SHELL = resolveLoginShell(process.platform, process.env, fs.existsSync);

beforeEach(() => fake.reset());

// These are the options Overseer used before the host existed. With the switch off they must never change.
describe.skipIf(LOGIN_SHELL === undefined)("launchCliTerminal", () => {
  it("starts a Claude session in a plain terminal", () => {
    startNewSession(SESSION_ID, "My work", __dirname, LOG);
    expect(fake.createdTerminals).toEqual([
      {
        name: "My work",
        cwd: __dirname,
        shellPath: LOGIN_SHELL,
        shellArgs: ["-l", "-i", "-c", `exec claude --session-id ${SESSION_ID} -n 'My work'`],
        env: { OVERSEER_SESSION_ID: SESSION_ID },
        location: { viewColumn: 2 },
        iconPath: new ThemeIcon("terminal"),
        color: new ThemeColor("overseer.terminalIcon"),
      },
    ]);
  });

  it("marks a Codex session's terminal with its CLI", () => {
    resumeCodexSession({ sessionId: SESSION_ID, cwd: __dirname } as never, "Codex work", LOG);
    expect(fake.createdTerminals).toEqual([
      expect.objectContaining({
        shellArgs: ["-l", "-i", "-c", `exec codex resume ${SESSION_ID}`],
        env: { OVERSEER_CLI: "codex", OVERSEER_SESSION_ID: SESSION_ID },
      }),
    ]);
  });
});
