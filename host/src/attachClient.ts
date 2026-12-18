import { HostConnection } from "./hostConnection";
import { hostDir, readHostEndpoint } from "./hostEndpoint";
import { HostMessage, TerminalSize } from "./protocol";
import { RESET_TERMINAL_MODES } from "./terminalModes";

const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 };
const LOST_HOST_EXIT_CODE = 1;
const SESSION_WAIT_MS = 20_000;
const SESSION_POLL_MS = 100;
const CLOSING_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

function currentSize(): TerminalSize {
  const { columns, rows } = process.stdout;
  return columns > 0 && rows > 0 ? { cols: columns, rows } : DEFAULT_SIZE;
}

function writeToTerminal(text: string): Promise<void> {
  return new Promise((resolve) => process.stdout.write(text, () => resolve()));
}

export async function attachTerminal(connection: HostConnection, sessionId: string): Promise<number> {
  const { socket } = connection;
  const ended = new Promise<number>((resolve) => {
    connection.onMessage = (message: HostMessage) => {
      if (message.type === "exit") {
        resolve(message.exitCode);
      } else if ((message.type === "screen" || message.type === "output") && !process.stdout.write(message.data)) {
        socket.pause();
        process.stdout.once("drain", () => socket.resume());
      }
    };
    socket.on("close", () => resolve(LOST_HOST_EXIT_CODE));
    for (const signal of CLOSING_SIGNALS) {
      process.on(signal, () => resolve(LOST_HOST_EXIT_CODE));
    }
  });

  process.stdout.on("resize", () => connection.send({ type: "resize", ...currentSize() }));
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  try {
    await connection.request({ type: "attach", sessionId, ...currentSize() });
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (typed: string) => connection.send({ type: "input", data: typed }));
    const exitCode = await ended;
    await writeToTerminal(RESET_TERMINAL_MODES);
    return exitCode;
  } finally {
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false);
    }
    connection.close();
  }
}

async function connectToSession(sessionId: string): Promise<HostConnection | undefined> {
  const endpoint = await readHostEndpoint(hostDir());
  if (endpoint === undefined) {
    return undefined;
  }
  let connection: HostConnection | undefined;
  try {
    connection = await HostConnection.open(endpoint);
    await connection.request({ type: "find", sessionId });
    return connection;
  } catch {
    connection?.close();
    return undefined;
  }
}

// VS Code opens the tab before the host has started its session, and opens it again after a restart, when the session may be over.
export async function showSessionInTab(sessionId: string): Promise<number> {
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  const deadlineMs = Date.now() + SESSION_WAIT_MS;
  while (Date.now() < deadlineMs) {
    const connection = await connectToSession(sessionId);
    if (connection !== undefined) {
      return attachTerminal(connection, sessionId);
    }
    await new Promise((resolve) => setTimeout(resolve, SESSION_POLL_MS));
  }
  return 0;
}
