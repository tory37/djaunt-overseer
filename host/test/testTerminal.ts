import { Terminal } from "@xterm/headless";
import { TerminalSize } from "../src/protocol";

const WAIT_LIMIT_MS = 20_000;
const POLL_MS = 20;

export async function waitUntil(isDone: () => boolean | Promise<boolean>, what: string, limitMs = WAIT_LIMIT_MS): Promise<void> {
  const deadlineMs = Date.now() + limitMs;
  while (!(await isDone())) {
    if (Date.now() > deadlineMs) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

export class TestTerminal {
  private readonly terminal: Terminal;

  constructor(size: TerminalSize) {
    this.terminal = new Terminal({ ...size, allowProposedApi: true, scrollback: 100_000 });
  }

  resize(size: TerminalSize): void {
    this.terminal.resize(size.cols, size.rows);
  }

  write(output: string): Promise<void> {
    return new Promise((resolve) => this.terminal.write(output, resolve));
  }

  async lines(): Promise<string[]> {
    await this.write("");
    const buffer = this.terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? "");
    while (lines.at(-1) === "") {
      lines.pop();
    }
    return lines;
  }

  async text(): Promise<string> {
    return (await this.lines()).join("\n");
  }

  async sees(text: string): Promise<void> {
    await waitUntil(async () => (await this.text()).includes(text), `"${text}"`).catch(async (error: Error) => {
      throw new Error(`${error.message}. The screen was:\n${(await this.lines()).slice(-30).join("\n")}`);
    });
  }

  get cursor(): { x: number; y: number } {
    return { x: this.terminal.buffer.active.cursorX, y: this.terminal.buffer.active.cursorY };
  }

  get bufferType(): string {
    return this.terminal.buffer.active.type;
  }

  get modes(): Terminal["modes"] {
    return this.terminal.modes;
  }
}
