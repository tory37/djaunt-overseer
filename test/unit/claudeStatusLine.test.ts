import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LIMITS_SCRIPT,
  LIMITS_SCRIPT_NAME,
  LimitsScriptPaths,
  statusLineKeepingLimits,
} from "../../src/claudeStatusLine";
import { parseClaudeLimits, readClaudeContext, readClaudeModel } from "../../src/claudeLimits";
import { resolveLoginShell } from "../../src/loginShell";

// On Windows, Claude runs a status line through PowerShell or Git Bash.
const SHELL = (process.platform === "win32" ? resolveLoginShell(process.platform, process.env, fs.existsSync) : "/bin/sh") as string;
const SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const RESET_SECONDS = 1_797_600_000;

let workDir: string;
let paths: LimitsScriptPaths;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer it's a line "));
  paths = { scriptFile: path.join(workDir, LIMITS_SCRIPT_NAME), limitsDir: path.join(workDir, "overseer", "limits"), ownCommandFile: path.join(workDir, "own line.txt") };
  fs.writeFileSync(paths.scriptFile, LIMITS_SCRIPT);
});

afterEach(() => fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10 }));

function claudeInput(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION_ID,
    session_name: 'A "rate_limits":{"five_hour":{"used_percentage":99}} trap — ünïcode',
    cwd: "C:\\Code\\private-project",
    model: { display_name: "Opus" },
    cost: { total_cost_usd: 1.5, total_api_duration_ms: 2300 },
    rate_limits: {
      five_hour: { used_percentage: 23.5, resets_at: RESET_SECONDS },
      seven_day: { used_percentage: 41.2, resets_at: RESET_SECONDS + 1 },
      spend_limit: { used_percentage: 62.8, period: "monthly" },
    },
    ...changes,
  };
}

interface LineResult {
  exitCode: number | null;
  output: string;
  errors: string;
}

type Shell = [program: string, ...options: string[]];
const POWERSHELL: Shell = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"];

function runLine(command: string, input: string, [program, ...options]: Shell = [SHELL, "-c"]): Promise<LineResult> {
  const shell = spawn(program, [...options, command], { env: { ...process.env, COLUMNS: "77" }, windowsHide: true });
  let output = "";
  let errors = "";
  shell.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  shell.stderr.setEncoding("utf8").on("data", (chunk) => (errors += chunk));
  shell.stdin.on("error", () => undefined);
  shell.stdin.end(input);
  return new Promise((resolve) => shell.on("close", (exitCode) => resolve({ exitCode, output, errors })));
}

function wrapped(userCommand: string): string {
  const kept = statusLineKeepingLimits({ type: "command", command: userCommand }, paths);
  fs.writeFileSync(paths.ownCommandFile, kept?.ownCommand as string);
  return kept?.statusLine.command as string;
}

const silent = (): string => statusLineKeepingLimits(undefined, paths)?.statusLine.command as string;
const claudeHome = (): string => workDir;

function savedFiles(): string[] {
  return fs.existsSync(paths.limitsDir) ? fs.readdirSync(paths.limitsDir) : [];
}

function keptFile(sessionId = SESSION_ID): string {
  return path.join(paths.limitsDir, `${sessionId}.json`);
}

describe("a user's own status line", () => {
  it.each([
    ["reads its input", "cat"],
    ["uses colors, rows and the width", `printf '\\033[32m%s\\033[0m\\nsecond row %s' "it's" "$COLUMNS"`],
    ["is a pipeline with quotes", `tr -d '\\n' | sed 's/.*"display_name":"\\([^"]*\\)".*/[\\1]/'`],
    ["never reads its input", "echo hello"],
    ["fails", "echo broken >&2; exit 3"],
    ["has a comment and more lines", "echo one # a comment\necho two"],
    ["can't be parsed", "echo 'unclosed"],
    ["prints nothing", "true"],
    ["makes files", "umask"],
  ])("looks the same when it %s", async (_name, userCommand) => {
    const input = JSON.stringify(claudeInput());
    const plain = await runLine(userCommand, `${input}\n`);
    const kept = await runLine(wrapped(userCommand), `${input}\n`);
    expect({ exitCode: kept.exitCode, output: kept.output }).toEqual({ exitCode: plain.exitCode, output: plain.output });
    expect(kept.errors === "").toBe(plain.errors === "");
    expect(fs.existsSync(keptFile())).toBe(true);
  });

  it("looks the same when the limits can't be written", async () => {
    const input = `${JSON.stringify(claudeInput())}\n`;
    fs.writeFileSync(path.join(workDir, "overseer"), "a file where the folder should be");
    expect(await runLine(wrapped("cat"), input)).toEqual({ exitCode: 0, output: input, errors: "" });
  });

  it.runIf(process.platform === "win32").each([
    ["starts a program that reads its input", `sh -c "tr -d '{' | head -c 40"`],
    ["is PowerShell's own language", '$line = [Console]::In.ReadToEnd() | ConvertFrom-Json; "it\'s $($line.model.display_name) $PSHOME"'],
    ["passes a path to a Windows program", `sh -c "cmd //c echo /c/Windows"`],
    ["fails", "exit 3"],
  ])("looks the same in PowerShell when it %s", async (_name, userCommand) => {
    const input = JSON.stringify(claudeInput({ session_name: "plain" }));
    const plain = await runLine(userCommand, `${input}\n`, POWERSHELL);
    const kept = await runLine(wrapped(userCommand), `${input}\n`, POWERSHELL);
    // PowerShell itself turns every failure of a program into 1.
    expect({ ...kept, exitCode: kept.exitCode === 0 }).toEqual({ ...plain, exitCode: plain.exitCode === 0 });
    expect(fs.existsSync(keptFile())).toBe(true);
  }, 20_000);

  it.runIf(process.platform === "win32")("keeps the limits in PowerShell for a user without one, and prints nothing", async () => {
    expect(await runLine(silent(), JSON.stringify(claudeInput()), POWERSHELL)).toEqual({ exitCode: 0, output: "", errors: "" });
    expect(fs.existsSync(keptFile())).toBe(true);
  }, 20_000);
});

describe("the limits script", () => {
  it("prints nothing for a user without a status line, and keeps the limits alone", async () => {
    const beforeSeconds = Math.floor(Date.now() / 1000);
    expect(await runLine(silent(), JSON.stringify(claudeInput()))).toEqual({ exitCode: 0, output: "", errors: "" });
    const kept = JSON.parse(fs.readFileSync(keptFile(), "utf8"));
    expect(kept).toEqual({
      api_ms: 2300,
      measured_at: expect.any(Number),
      five_hour: { used_percentage: 23.5, resets_at: RESET_SECONDS },
      seven_day: { used_percentage: 41.2, resets_at: RESET_SECONDS + 1 },
    });
    expect(kept.measured_at).toBeGreaterThanOrEqual(beforeSeconds);
    expect(parseClaudeLimits(fs.readFileSync(keptFile(), "utf8"))).toMatchObject([{ usedPercent: 23.5 }, { usedPercent: 41.2 }]);
    expect(fs.readdirSync(paths.limitsDir)).toEqual([`${SESSION_ID}.json`]);
  });

  it("reads indented input too, and either window alone", async () => {
    const rate_limits = { seven_day: { used_percentage: 5, resets_at: RESET_SECONDS } };
    await runLine(silent(), JSON.stringify(claudeInput({ rate_limits }), null, 2));
    expect(parseClaudeLimits(fs.readFileSync(keptFile(), "utf8"))).toMatchObject([{ kind: "weekly", usedPercent: 5 }]);
  });

  it("keeps the time of the measurement when Claude runs the line again without a new answer", async () => {
    await runLine(silent(), JSON.stringify(claudeInput()));
    const aged = fs.readFileSync(keptFile(), "utf8").replace(/"measured_at":\d+/, '"measured_at":1000');
    fs.writeFileSync(keptFile(), aged);
    const afterReset = { rate_limits: { seven_day: { used_percentage: 41.2, resets_at: RESET_SECONDS + 1 } } };
    await runLine(silent(), JSON.stringify(claudeInput(afterReset)));
    expect(fs.readFileSync(keptFile(), "utf8")).toBe(aged);
    await runLine(silent(), JSON.stringify(claudeInput({ ...afterReset, cost: { total_api_duration_ms: 23001 } })));
    expect(JSON.parse(fs.readFileSync(keptFile(), "utf8"))).toMatchObject({ api_ms: 23001, seven_day: { used_percentage: 41.2 } });
    expect(JSON.parse(fs.readFileSync(keptFile(), "utf8")).measured_at).toBeGreaterThan(1000);
  });

  it.each([
    ["no limits yet", { rate_limits: undefined }],
    ["empty limits", { rate_limits: {} }],
    ["null limits", { rate_limits: null }],
    ["null windows", { rate_limits: { five_hour: null, seven_day: null } }],
    ["limits that hold text", { rate_limits: { five_hour: { used_percentage: "C:\\Private" } } }],
    ["no API time", { cost: {} }],
    ["a session id that is a path", { session_id: "../../evil" }],
    ["no session id", { session_id: undefined }],
  ])("writes nothing for %s", async (_name, changes) => {
    await runLine(silent(), JSON.stringify(claudeInput(changes)));
    expect(savedFiles()).toEqual([]);
  });

  it("writes nothing for input that isn't JSON", async () => {
    for (const input of ["", "not json", '{"rate_limits"']) {
      expect((await runLine(silent(), input)).exitCode).toBe(0);
    }
    expect(savedFiles()).toEqual([]);
  });
});

describe("a status line that is left alone", () => {
  it.each([
    ["Overseer's own", { type: "command", command: `sh "/x/${LIMITS_SCRIPT_NAME}" "/y"` }],
    ["null", null],
    ["text", "cat"],
    ["empty", {}],
    ["of another type", { type: "other", command: "cat" }],
    ["blank", { type: "command", command: " " }],
  ])("is one that is %s", (_name, statusLine) => {
    expect(statusLineKeepingLimits(statusLine, paths)).toBeUndefined();
  });

  it("is any, when a path can't be quoted for both shells", () => {
    expect(() => statusLineKeepingLimits(undefined, { ...paths, limitsDir: "/home/$HOME/x" })).toThrow();
  });
});

describe("the context use", () => {
  const context_window = { total_input_tokens: 70002, context_window_size: 1_000_000, current_usage: { input_tokens: 2 }, used_percentage: 18 };
  const keep = (changes: Record<string, unknown>): Promise<LineResult> => runLine(silent(), JSON.stringify(claudeInput(changes)));

  it("is kept beside the limits, and without them", async () => {
    await keep({ context_window });
    expect(await readClaudeContext(claudeHome(), SESSION_ID)).toEqual({ usedPercent: 18, tokens: 70002 });
    expect(parseClaudeLimits(fs.readFileSync(keptFile(), "utf8"))).toHaveLength(2);
    await keep({ context_window: { ...context_window, used_percentage: 20 }, rate_limits: undefined });
    expect(await readClaudeContext(claudeHome(), SESSION_ID)).toEqual({ usedPercent: 20, tokens: 70002 });
  });

  it.each([
    ["with limits", {}],
    ["without limits", { rate_limits: undefined }],
  ])("is unknown after a compaction %s, also before a new answer", async (_name, changes) => {
    await keep({ context_window });
    await keep({ context_window: { total_input_tokens: 0, current_usage: null, used_percentage: null }, ...changes });
    expect(await readClaudeContext(claudeHome(), SESSION_ID)).toBeUndefined();
    expect(parseClaudeLimits(fs.readFileSync(keptFile(), "utf8"))).toHaveLength(2);
  });
});

describe("the model", () => {
  const keep = (changes: Record<string, unknown>): Promise<LineResult> => runLine(silent(), JSON.stringify(claudeInput(changes)));
  const read = (): Promise<string | undefined> => readClaudeModel(claudeHome(), SESSION_ID);

  it("is kept, follows a switch and outlasts a line without one", async () => {
    await keep({ model: { id: "claude-sonnet-5-6", display_name: "Sonnet 5.6" } });
    expect(await read()).toBe("Sonnet 5.6");
    await keep({ model: { display_name: "Opus 5.6", id: "claude-opus-5-6[1m]" }, rate_limits: undefined });
    expect(await read()).toBe("Opus 5.6");
    await keep({ model: undefined });
    expect(await read()).toBe("Opus 5.6");
  });

  it.each([
    ["has odd characters", { model: { id: "claude-$(id)" } }],
    ["is only in the session's name", { model: undefined, session_name: '"model":{"id":"claude-fake-1"}' }],
  ])("isn't kept when it %s", async (_name, changes) => {
    await keep(changes);
    expect(await read()).toBeUndefined();
  });
});
