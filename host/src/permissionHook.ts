import * as fs from "fs";
import { Socket } from "net";
import { launchShellCommand, quoteForShell } from "../../src/claudeLaunch";
import { HostConnection } from "./hostConnection";
import { readHostEndpoint } from "./hostEndpoint";
import { claudeSettingsPath, writePrivateJson } from "./hostFiles";
import { askContentOf, hookOutputOf, parsePermissionRequest } from "./permissionRequest";
import { isAskDecision, SessionLaunch } from "./protocol";

export const PERMISSION_HOOK_COMMAND = "permission-hook";
export const ASK_KEY_ENV_VAR = "OVERSEER_ASK_KEY";
// Claude wants a limit for every hook. This one is for a question that nobody ever comes back to. Node's timers end at 24 days.
export const ASK_HOLD_LIMIT_MS = 7 * 24 * 60 * 60_000;
// Each one ends only if the one before it did not.
const HOOK_LIMIT_MS = ASK_HOLD_LIMIT_MS + 10_000;
const CLAUDE_TIMEOUT_SECONDS = (HOOK_LIMIT_MS + 10_000) / 1_000;
const HOST_SILENCE_LIMIT_MS = 3_000;
const MAX_HOOK_INPUT_BYTES = 64 * 1024 * 1024;
const STATUS_MESSAGE = "Asking your phone. Click here to answer on this PC";
const CLAUDE_COMMAND = launchShellCommand("claude");
// As quotedWords writes it for a session that was taken over.
const OWN_SETTINGS_OPTION = " '--settings=";

// Claude joins these hooks with the user's own. A hook with args runs without a shell, so its failure never blocks or allows anything.
export function writeClaudeSettings(directory: string, nodePath: string, hostScript: string): void {
  const hook = {
    type: "command",
    command: nodePath,
    args: [hostScript, PERMISSION_HOOK_COMMAND, directory],
    timeout: CLAUDE_TIMEOUT_SECONDS,
    statusMessage: STATUS_MESSAGE,
  };
  writePrivateJson(claudeSettingsPath(directory), { hooks: { PermissionRequest: [{ hooks: [hook] }] } });
}

export function isClaudeLaunch({ args }: SessionLaunch): boolean {
  const command = args.at(-1) ?? "";
  return command === CLAUDE_COMMAND || command.startsWith(`${CLAUDE_COMMAND} `);
}

// Claude does not start with a settings file that is missing. Of two settings options only one would count, and the user's own can
// hold limits, so it stays alone and Claude asks in its terminal.
export function withPermissionHook(launch: SessionLaunch, settingsPath: string, askKey: string): SessionLaunch | undefined {
  const command = launch.args.at(-1) ?? "";
  if (!isClaudeLaunch(launch) || command.includes(OWN_SETTINGS_OPTION) || !fs.existsSync(settingsPath)) {
    return undefined;
  }
  const hookedCommand = `${CLAUDE_COMMAND} --settings ${quoteForShell(settingsPath)}${command.slice(CLAUDE_COMMAND.length)}`;
  return { ...launch, args: [...launch.args.slice(0, -1), hookedCommand], env: { ...launch.env, [ASK_KEY_ENV_VAR]: askKey } };
}

async function readHookInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let sizeBytes = 0;
  for await (const chunk of process.stdin) {
    sizeBytes += (chunk as Buffer).length;
    if (sizeBytes > MAX_HOOK_INPUT_BYTES) {
      throw new Error("The request is too large");
    }
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// After the PC slept, a timer can end before what the host sent since is read. So one silent check is not enough.
export function closeWhenSilent(socket: Pick<Socket, "bytesRead" | "destroy">, limitMs: number): NodeJS.Timeout {
  let bytesSeen = socket.bytesRead;
  let silentChecks = 0;
  return setInterval(() => {
    silentChecks = socket.bytesRead === bytesSeen ? silentChecks + 1 : 0;
    bytesSeen = socket.bytesRead;
    if (silentChecks >= 2) {
      socket.destroy();
    }
  }, limitMs);
}

async function askHost(directory: string): Promise<string> {
  const askKey = process.env[ASK_KEY_ENV_VAR];
  const request = parsePermissionRequest(await readHookInput());
  const content = request === undefined ? undefined : askContentOf(request);
  const endpoint = await readHostEndpoint(directory);
  if (askKey === undefined || request === undefined || content === undefined || endpoint === undefined) {
    return "";
  }
  const connection = await HostConnection.open(endpoint, process.pid, HOST_SILENCE_LIMIT_MS);
  connection.socket.setTimeout(0);
  closeWhenSilent(connection.socket, HOST_SILENCE_LIMIT_MS);
  const { decision } = await connection.request({ type: "askPhone", askKey, content });
  return isAskDecision(decision) ? hookOutputOf(decision, request, content) : "";
}

// Every failure ends without a decision, and Claude then asks in its terminal.
export async function runPermissionHook(directory: string): Promise<void> {
  const endWithoutDecision = (): void => process.exit(0);
  process.on("uncaughtException", endWithoutDecision);
  setTimeout(endWithoutDecision, HOOK_LIMIT_MS);
  const output = await askHost(directory).catch(() => "");
  process.stdout.write(output, () => process.exit(0));
}