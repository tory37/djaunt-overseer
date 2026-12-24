import { ChildProcess, fork, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostEndpoint, newHostEndpoint, writeHostEndpoint } from "../src/hostEndpoint";
import { claudeSettingsPath } from "../src/hostFiles";
import { quotedWords } from "../src/carriedOptions";
import { ASK_HOLD_LIMIT_MS, closeWhenSilent, withPermissionHook, writeClaudeSettings } from "../src/permissionHook";
import { HELPER_SCRIPT } from "./phoneRig";

const STRAY_HOST = path.join(__dirname, "fixtures", "strayHost.js");
const HOOK_INPUT = JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/app" });
const NO_DECISION = { exitCode: 0, output: "" };

let directory: string;
let endpoint: HostEndpoint;
let strayHost: ChildProcess | undefined;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-hook-"));
  endpoint = newHostEndpoint(directory);
});

afterEach(() => {
  strayHost?.kill();
  strayHost = undefined;
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
});

async function startStrayHost(behaviour: string): Promise<{ asked: Promise<void> }> {
  const host = fork(STRAY_HOST, [endpoint.pipePath, endpoint.token, behaviour]);
  strayHost = host;
  const said = (word: string): Promise<void> => new Promise((resolve) => host.on("message", (message) => message === word && resolve()));
  const asked = said("asked");
  await said("listening");
  writeHostEndpoint(directory, endpoint);
  return { asked };
}

function runHook(input = HOOK_INPUT, askKey = "key"): Promise<{ exitCode: number | null; output: string; tookMs: number }> {
  const startedAtMs = Date.now();
  const { OVERSEER_ASK_KEY: _, ...environment } = process.env;
  const env = askKey === "" ? environment : { ...environment, OVERSEER_ASK_KEY: askKey };
  const hook = spawn(process.execPath, [HELPER_SCRIPT, "permission-hook", directory], { env, windowsHide: true });
  let output = "";
  hook.stdout.on("data", (chunk) => (output += chunk));
  hook.stdin.on("error", () => undefined);
  hook.stdin.end(input);
  return new Promise((resolve) => hook.on("close", (exitCode) => resolve({ exitCode, output, tookMs: Date.now() - startedAtMs })));
}

describe("the permission hook gives no decision", () => {
  it("when the host is off", async () => {
    expect(await runHook()).toMatchObject(NO_DECISION);
  });

  it("when the host stopped without a word", async () => {
    writeHostEndpoint(directory, endpoint);
    expect(await runHook()).toMatchObject(NO_DECISION);
  });

  it.each(["nonsense", "unknownKind", "wrongKind", "isAllowed", "garbled", "refusing", "impostor"])("when the host is %s", async (behaviour) => {
    await startStrayHost(behaviour);
    expect(await runHook()).toMatchObject(NO_DECISION);
  });

  it("soon after the host falls silent", async () => {
    await startStrayHost("silent");
    const result = await runHook();
    expect(result).toMatchObject(NO_DECISION);
    expect(result.tookMs).toBeLessThan(8_000);
  });

  it("when the host is killed while it waits", async () => {
    const { asked } = await startStrayHost("holding");
    const result = runHook();
    await asked;
    strayHost?.kill("SIGKILL");
    expect(await result).toMatchObject(NO_DECISION);
  });

  it("when it has no session key, or input it can't read", async () => {
    const { asked } = await startStrayHost("holding");
    let isAsked = false;
    void asked.then(() => (isAsked = true));
    expect(await runHook(HOOK_INPUT, "")).toMatchObject(NO_DECISION);
    expect(await runHook("not json")).toMatchObject(NO_DECISION);
    expect(await runHook("")).toMatchObject(NO_DECISION);
    expect(isAsked).toBe(false);
  });
});

describe("a hosted launch", () => {
  const launchOf = (command: string) => ({ sessionId: "one", file: "bash", args: ["-lic", command], cwd: ".", env: { A: "1" }, cols: 80, rows: 24 });
  const hookedCommand = (command: string): string | undefined => withPermissionHook(launchOf(command), claudeSettingsPath(directory), "key")?.args.at(-1);

  it("gets the hook in front of the rest of every Claude command", () => {
    writeClaudeSettings(directory, "node", "cli.js");
    const settings = `'${claudeSettingsPath(directory)}'`;
    expect(hookedCommand("exec claude")).toBe(`exec claude --settings ${settings}`);
    expect(hookedCommand("exec claude --session-id 1 'a prompt'")).toBe(`exec claude --settings ${settings} --session-id 1 'a prompt'`);
    expect(hookedCommand("exec claude --resume 1 --fork-session")).toBe(`exec claude --settings ${settings} --resume 1 --fork-session`);
    expect(withPermissionHook(launchOf("exec claude"), claudeSettingsPath(directory), "key")?.env).toEqual({ A: "1", OVERSEER_ASK_KEY: "key" });
  });

  it("is left alone for another program, or without the settings file", () => {
    expect(hookedCommand("exec claude")).toBeUndefined();
    writeClaudeSettings(directory, "node", "cli.js");
    for (const command of ["exec codex", "exec claude-other", "exec agy -i 'claude'", "claude"]) {
      expect(hookedCommand(command)).toBeUndefined();
    }
  });

  it("keeps the settings that the user started Claude with, and isn't fooled by a prompt", () => {
    writeClaudeSettings(directory, "node", "cli.js");
    expect(hookedCommand(`exec claude --resume 1${quotedWords(["--settings=C:/mine.json"])}`)).toBeUndefined();
    expect(hookedCommand(`exec claude --session-id 1${quotedWords(["what does '--settings=x' do?"])}`)).toContain("--settings '");
  });

  it("has a hook that runs without a shell and outlasts the host's own limit", () => {
    writeClaudeSettings(directory, "node.exe", "C:\\it's here\\cli.js");
    const { hooks } = JSON.parse(fs.readFileSync(claudeSettingsPath(directory), "utf8"));
    expect(Object.keys(hooks)).toEqual(["PermissionRequest"]);
    expect(hooks.PermissionRequest).toHaveLength(1);
    const [hook] = hooks.PermissionRequest[0].hooks;
    expect(hook).toMatchObject({ type: "command", command: "node.exe", args: ["C:\\it's here\\cli.js", "permission-hook", directory] });
    expect(hook.timeout * 1_000).toBeGreaterThan(ASK_HOLD_LIMIT_MS);
    const longestNodeTimerMs = 2 ** 31 - 1;
    expect(hook.timeout * 1_000).toBeLessThan(longestNodeTimerMs);
  });
});

describe("a host that says nothing", () => {
  const host = { bytesRead: 0, destroy: vi.fn() };
  let checks: NodeJS.Timeout;

  beforeEach(() => {
    vi.useFakeTimers();
    host.destroy.mockClear();
    checks = closeWhenSilent(host as any, 3_000);
  });

  afterEach(() => {
    clearInterval(checks);
    vi.useRealTimers();
  });

  it("is given up only after a second silent check, because the PC may have slept", () => {
    vi.advanceTimersByTime(3_000);
    host.bytesRead += 10;
    vi.advanceTimersByTime(6_000);
    expect(host.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3_000);
    expect(host.destroy).toHaveBeenCalledOnce();
  });
});
