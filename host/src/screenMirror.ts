import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/headless";
import { TerminalSize } from "./protocol";
import { ModeTracker, RESET_TERMINAL_MODES } from "./terminalModes";

export interface TerminalScreen {
  text: string;
  isPasteBracketed: boolean;
}

const SCROLLBACK_LINES = 5_000;
const CLEAR_SCREEN_AND_SCROLLBACK = "\x1b[r\x1b[H\x1b[2J\x1b[3J";

export class ScreenMirror {
  private readonly terminal: Terminal;
  private readonly serializer = new SerializeAddon();
  private readonly modeTracker: ModeTracker;
  private title = "";

  constructor(size: TerminalSize, onReply: (reply: string) => void) {
    this.terminal = new Terminal({ cols: size.cols, rows: size.rows, scrollback: SCROLLBACK_LINES, allowProposedApi: true });
    this.terminal.loadAddon(this.serializer);
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = "11";
    this.modeTracker = new ModeTracker(this.terminal.parser);
    this.terminal.onTitleChange((title) => (this.title = title));
    this.terminal.onData(onReply);
  }

  write(output: string, onParsed: () => void): void {
    this.terminal.write(output, onParsed);
  }

  // Output is parsed later than it is written, so the snapshot waits its turn behind everything written before it.
  snapshot(onSnapshot: (screen: string) => void): void {
    this.terminal.write("", () => onSnapshot(this.serialize()));
  }

  readScreen(onRead: (screen: TerminalScreen) => void): void {
    this.terminal.write("", () => {
      const buffer = this.terminal.buffer.active;
      const rows = Array.from({ length: this.terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "");
      onRead({ text: rows.join("\n"), isPasteBracketed: this.terminal.modes.bracketedPasteMode });
    });
  }

  resize(size: TerminalSize): void {
    this.terminal.resize(size.cols, size.rows);
  }

  dispose(): void {
    this.terminal.dispose();
  }

  private serialize(): string {
    const title = this.title === "" ? "" : `\x1b]0;${this.title}\x07`;
    return (
      RESET_TERMINAL_MODES +
      CLEAR_SCREEN_AND_SCROLLBACK +
      this.serializer.serialize() +
      this.cursorPosition() +
      this.modeTracker.restoreSequence() +
      title
    );
  }

  // SerializeAddon puts the cursor one column too far left after a full-width last line.
  private cursorPosition(): string {
    const { cursorX, cursorY } = this.terminal.buffer.active;
    const isWaitingToWrap = cursorX >= this.terminal.cols;
    return isWaitingToWrap || this.terminal.modes.originMode ? "" : `\x1b[${cursorY + 1};${cursorX + 1}H`;
  }
}
