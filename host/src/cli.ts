import { parseArgs } from "util";
import { attachTerminal, showSessionInTab } from "./attachClient";
import { HostConnection } from "./hostConnection";
import { ONLY_WHILE_ON } from "./hiddenStart";
import { hostDir, readHostEndpoint } from "./hostEndpoint";
import { PERMISSION_HOOK_COMMAND, runPermissionHook } from "./permissionHook";
import { serve } from "./serve";
import { checkTerminalStarts, runSessionHelper, SESSION_HELPER_COMMAND } from "./sessionHelper";

const DEFAULT_SIZE = { cols: 120, rows: 30 };
const USAGE = `Usage:
  cli.js serve [host-folder]
  cli.js check
  cli.js start <session-id> [--cwd <folder>] [--cli <name>] -- <program> [arguments]
  cli.js attach <session-id>
  cli.js tab <session-id>
  cli.js list
  cli.js end <session-id>
  cli.js stop`;

async function connectToHost(): Promise<HostConnection> {
  const endpoint = await readHostEndpoint(hostDir());
  if (endpoint === undefined) {
    throw new Error("The host is not running");
  }
  return HostConnection.open(endpoint).catch(() => {
    throw new Error("The host is not answering");
  });
}

async function withHost(use: (connection: HostConnection) => Promise<unknown>): Promise<void> {
  const connection = await connectToHost();
  try {
    await use(connection);
  } finally {
    connection.close();
  }
}

async function startSession(args: string[]): Promise<void> {
  const programStart = args.indexOf("--");
  const { values, positionals } = parseArgs({
    args: args.slice(0, Math.max(0, programStart)),
    options: { cwd: { type: "string" }, cli: { type: "string" } },
    allowPositionals: true,
  });
  const [sessionId] = positionals;
  const [file, ...programArgs] = args.slice(programStart + 1);
  if (sessionId === undefined || file === undefined) {
    throw new Error(USAGE);
  }
  const launch = { sessionId, cli: values.cli, file, args: programArgs, cwd: values.cwd ?? process.cwd(), env: {}, ...DEFAULT_SIZE };
  await withHost((connection) => connection.request({ type: "start", launch }));
}

async function run([command, ...args]: string[]): Promise<void> {
  const [sessionId] = args;
  if (command === "serve") {
    await serve(args[0] ?? hostDir(), __filename, __dirname, args[1] === ONLY_WHILE_ON);
  } else if (command === "check") {
    process.exit(await checkTerminalStarts());
  } else if (command === SESSION_HELPER_COMMAND) {
    runSessionHelper();
  } else if (command === PERMISSION_HOOK_COMMAND) {
    await runPermissionHook(args[0] ?? hostDir());
  } else if (command === "start") {
    await startSession(args);
  } else if (command === "attach" && sessionId !== undefined) {
    process.exit(await attachTerminal(await connectToHost(), sessionId));
  } else if (command === "tab" && sessionId !== undefined) {
    process.exit(await showSessionInTab(sessionId));
  } else if (command === "list") {
    await withHost(async (connection) => console.log(JSON.stringify(await connection.listSessions(), null, 2)));
  } else if (command === "end" && sessionId !== undefined) {
    await withHost((connection) => connection.request({ type: "end", sessionId }));
  } else if (command === "stop") {
    await withHost((connection) => connection.request({ type: "shutdown" }));
  } else {
    throw new Error(USAGE);
  }
}

run(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
