import { describe, expect, it } from "vitest";
import { switchModel } from "../src/modelMenu";
import { Typing } from "../src/promptTyping";

const UP = "\x1b[A";
const ESCAPE = "\x1b";
const FOOTER = "↑/↓ to navigate · s to use this session only · enter to save · esc to cancel";
const menu = (chosenRow: number, footer = FOOTER): string =>
  ["❯ /model", "Select model", ...["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"].map((name, index) => `${index + 1 === chosenRow ? "❯" : " "} ${index + 1}. ${name}  For work`), footer].join("\n");
const QUESTION = ["Select model.ts to change?", "❯ 1. Yes", "  2. No", "Esc to cancel"].join("\n");

// A prompt box that hands over to the test once /model is sent.
class PromptBox {
  readonly keysAfterCommand: string[] = [];
  readonly signal = { aborted: false };
  readonly isStopping = false;
  private input = "";
  private shown: string | undefined;

  constructor(private readonly onCommand: (box: PromptBox) => void, private readonly onKey: (box: PromptBox, key: string) => void = () => undefined) {}

  get typing(): Typing {
    return { session: this, signal: this.signal };
  }

  show(text: string): void {
    this.shown = text;
  }

  type(key: string): void {
    if (this.shown !== undefined) {
      this.keysAfterCommand.push(key);
      this.onKey(this, key);
    } else if (key === "\r") {
      this.shown = "❯ /model";
      this.onCommand(this);
    } else if (key === "\x15") {
      this.input = "";
    } else {
      this.input = key === "\x7f" ? this.input.slice(0, -1) : this.input + key;
    }
  }

  screen(): ReturnType<Typing["session"]["screen"]> {
    return Promise.resolve({ text: this.shown ?? `❯ ${this.input}`, isPasteBracketed: false }) as ReturnType<Typing["session"]["screen"]>;
  }
}

describe("the keys for Claude's model menu", () => {
  it("never reach a question that comes up instead", async () => {
    const box = new PromptBox((shown) => {
      shown.show(QUESTION);
      shown.signal.aborted = true;
    });
    expect(await switchModel(box.typing, "Opus")).toBe("failed");
    expect(box.keysAfterCommand).toEqual([]);
  });

  it("never reach a question that the host wasn't told about", async () => {
    const box = new PromptBox((shown) => shown.show(QUESTION));
    expect(await switchModel(box.typing, "Opus")).toBe("failed");
    expect(box.keysAfterCommand).toEqual([]);
  }, 15_000);

  it("choose nothing when the menu doesn't follow", async () => {
    const box = new PromptBox((shown) => shown.show(menu(3)), (shown, key) => key === ESCAPE && shown.show("❯ "));
    expect(await switchModel(box.typing, "Haiku")).toBe("failed");
    expect(box.keysAfterCommand).toEqual([UP, ESCAPE]);
  });

  it("close a menu that opens after the phone was cut off", async () => {
    const box = new PromptBox(
      (shown) => {
        shown.signal.aborted = true;
        setTimeout(() => shown.show(menu(1)), 3_000);
      },
      (shown, key) => key === ESCAPE && shown.show("❯ "),
    );
    expect(await switchModel(box.typing, "Opus")).toBe("failed");
    expect(box.keysAfterCommand).toEqual([ESCAPE]);
  });
});
