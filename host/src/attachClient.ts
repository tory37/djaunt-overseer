import { HostConnection } from "./hostConnection";
import { HostMessage, TerminalSize } from "./protocol";
import { RESET_TERMINAL_MODES } from "./terminalModes";

const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 };
const LOST_HOST_EXIT_CODE = 1;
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
