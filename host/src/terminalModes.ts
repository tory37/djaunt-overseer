const HIDE_CURSOR = "\x1b[?25l";
const CURSOR_VISIBLE_MODE = 25;

// SerializeAddon restores the other modes itself: 1006 to 1016 are mouse encodings, 9001 is Windows key reporting.
const MODES_THE_SERIALIZER_OMITS = [1005, 1006, 1015, 1016, 2031, 9001];

// Saving the cursor first keeps it in place when the alternate screen was never on.
export const RESET_TERMINAL_MODES =
  "\x1b7\x1b[?1049l" +
  "\x1b[?1l\x1b>\x1b[4l\x1b[?6l\x1b[?7h\x1b[?45l" +
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?2004l" +
  MODES_THE_SERIALIZER_OMITS.map((mode) => `\x1b[?${mode}l`).join("") +
  "\x1b[=0u\x1b[m\x1b[?25h";

type CsiParams = (number | number[])[];

export interface CsiHandlerRegistry {
  registerCsiHandler(id: { prefix?: string; final: string }, callback: (params: CsiParams) => boolean): unknown;
  registerEscHandler(id: { final: string }, handler: () => boolean): unknown;
}

export class ModeTracker {
  private readonly enabledModes = new Set<number>();
  private isCursorHidden = false;
  private keyboardFlagStack: number[] = [];

  constructor(parser: CsiHandlerRegistry) {
    const observe = (prefix: string, final: string, onParams: (params: CsiParams) => void) =>
      parser.registerCsiHandler({ prefix, final }, (params) => {
        onParams(params);
        return false;
      });
    observe("?", "h", (params) => this.setModes(params, true));
    observe("?", "l", (params) => this.setModes(params, false));
    observe(">", "u", ([flags]) => this.keyboardFlagStack.push(Number(flags)));
    observe("<", "u", ([count]) => this.keyboardFlagStack.splice(-Math.max(1, Number(count))));
    observe("=", "u", ([flags]) => this.keyboardFlagStack.splice(-1, 1, Number(flags)));
    parser.registerEscHandler({ final: "c" }, () => {
      this.enabledModes.clear();
      this.isCursorHidden = false;
      this.keyboardFlagStack = [];
      return false;
    });
  }

  restoreSequence(): string {
    const enabledModes = [...this.enabledModes].map((mode) => `\x1b[?${mode}h`).join("");
    const keyboardFlags = this.keyboardFlagStack.at(-1) ?? 0;
    return enabledModes + (keyboardFlags > 0 ? `\x1b[>${keyboardFlags}u` : "") + (this.isCursorHidden ? HIDE_CURSOR : "");
  }

  private setModes(params: CsiParams, isEnabled: boolean): void {
    for (const mode of params.map(Number)) {
      if (mode === CURSOR_VISIBLE_MODE) {
        this.isCursorHidden = !isEnabled;
      } else if (MODES_THE_SERIALIZER_OMITS.includes(mode)) {
        this.enabledModes[isEnabled ? "add" : "delete"](mode);
      }
    }
  }
}
