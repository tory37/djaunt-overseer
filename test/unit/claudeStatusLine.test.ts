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
  withLimitsStatusLine,
  withoutLimitsStatusLine,
} from "../../src/claudeStatusLine";
import { ClaudeSettings } from "../../src/claudeHooks";
import { parseClaudeLimits } from "../../src/claudeLimits";
import { resolveLoginShell } from "../../src/loginShell";

// Claude runs a status line through Git Bash on Windows, and sh elsewhere.
const SHELL = (process.platform === "win32" ? resolveLoginShell(process.platform, process.env, fs.existsSync) : "/bin/sh") as string;
const SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const RESET_SECONDS = 1_797_600_000;

let workDir: string;
let paths: LimitsScriptPaths;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer it's a line "));
  paths = { scriptFile: path.join(workDir, LIMITS_SCRIPT_NAME), limitsDir: path.join(workDir, "overseer", "limits") };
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

function runLine(command: string, input: string): Promise<LineResult> {
  const shell = spawn(SHELL, ["-c", command], { env: { ...process.env, COLUMNS: "77" }, windowsHide: true });
  let output = "";
  let errors = "";
  shell.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  shell.stderr.setEncoding("utf8").on("data", (chunk) => (errors += chunk));
  shell.stdin.on("error", () => undefined);
  shell.stdin.end(input);
  return new Promise((resolve) => shell.on("close", (exitCode) => resolve({ exitCode, output, errors })));
}

function wrapped(userCommand: string): string {
  return statusLineKeepingLimits({ type: "command", command: userCommand }, paths)?.command as string;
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
  ])("looks the same when it %s", async (_name, userCommand) => {
    const input = JSON.stringify(claudeInput());
    const plain = await runLine(userCommand, `${input}\n`);
    const kept = await runLine(wrapped(userCommand), `${input}\n`);
    expect({ exitCode: kept.exitCode, output: kept.output }).toEqual({ exitCode: plain.exitCode, output: plain.output });
    expect(kept.errors === "").toBe(plain.errors === "");
    expect(fs.existsSync(keptFile())).toBe(true);
  });

  it("looks the same when the script is gone, or the limits can't be written", async () => {
    const input = `${JSON.stringify(claudeInput())}\n`;
    fs.writeFileSync(path.join(workDir, "overseer"), "a file where the folder should be");
    expect(await runLine(wrapped("cat"), input)).toEqual({ exitCode: 0, output: input, errors: "" });
    fs.rmSync(paths.scriptFile);
    expect(await runLine(wrapped("cat"), input)).toEqual({ exitCode: 0, output: input, errors: "" });
  });
});

describe("the limits script", () => {
  const silent = (): string => statusLineKeepingLimits(undefined, paths)?.command as string;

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
    expect(fs.existsSync(path.join(workDir, "overseer"))).toBe(false);
  });

  it("writes nothing for input that isn't JSON", async () => {
    for (const input of ["", "not json", '{"rate_limits"']) {
      expect((await runLine(silent(), input)).exitCode).toBe(0);
    }
    expect(fs.existsSync(path.join(workDir, "overseer"))).toBe(false);
  });
});

describe("the opt-in change to the user's settings", () => {
  const hooks = { PostToolUse: [] };

  it("changes the command alone, and can be undone exactly", () => {
    const settings = { hooks, statusLine: { type: "command", command: "node 'it''s' \"$HOME\"/line.js", padding: 2, refreshInterval: 5 } };
    const changed = withLimitsStatusLine(settings, paths) as typeof settings;
    expect(changed).toMatchObject({ hooks, statusLine: { type: "command", padding: 2, refreshInterval: 5 } });
    expect(changed.statusLine.command).toContain(LIMITS_SCRIPT_NAME);
    expect(withoutLimitsStatusLine(changed, paths)).toEqual(settings);
  });

  it("adds a silent line where there is none, and can be undone exactly", () => {
    const changed = withLimitsStatusLine({ hooks }, paths);
    expect(changed).toMatchObject({ hooks, statusLine: { type: "command" } });
    expect(withoutLimitsStatusLine(changed as ClaudeSettings, paths)).toEqual({ hooks });
  });

  it("is never made twice, nor to a line it doesn't understand", () => {
    const changed = withLimitsStatusLine({ statusLine: { type: "command", command: "cat" } }, paths);
    expect(withLimitsStatusLine(changed as ClaudeSettings, paths)).toBeUndefined();
    for (const statusLine of [null, "cat", [], {}, { type: "other", command: "cat" }, { type: "command", command: " " }]) {
      expect(withLimitsStatusLine({ statusLine }, paths)).toBeUndefined();
    }
  });

  it("leaves a line alone that isn't Overseer's, or that the user has changed since", () => {
    const edited = { statusLine: { type: "command", command: `${wrapped("cat")} | tee log` } };
    for (const settings of [{}, { statusLine: { type: "command", command: "cat" } }, edited]) {
      expect(withoutLimitsStatusLine(settings, paths)).toEqual(settings);
    }
  });
});
