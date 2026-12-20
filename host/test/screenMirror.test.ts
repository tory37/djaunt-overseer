import { describe, expect, it } from "vitest";
import { ScreenMirror } from "../src/screenMirror";
import { TestTerminal } from "./testTerminal";

const SIZE = { cols: 20, rows: 4 };

function snapshotOf(mirror: ScreenMirror): Promise<string> {
  return new Promise((resolve) => mirror.snapshot(resolve));
}

async function replay(output: string, clientTextBefore = ""): Promise<{ terminal: TestTerminal; screen: string }> {
  const mirror = new ScreenMirror(SIZE, () => undefined);
  mirror.write(output, () => undefined);
  const screen = await snapshotOf(mirror);
  const terminal = new TestTerminal(SIZE);
  await terminal.write(clientTextBefore + screen);
  return { terminal, screen };
}

describe("ScreenMirror", () => {
  it("restores text, scrollback and the cursor over whatever was on the client", async () => {
    const { terminal } = await replay("1\r\n2\r\n3\r\n4\r\n5\r\nsix", "old text\r\n\x1b[?1049hold app");
    expect(await terminal.lines()).toEqual(["1", "2", "3", "4", "5", "six"]);
    expect(terminal.cursor).toEqual({ x: 3, y: 3 });
  });

  it("restores the cursor when the last line fills the whole width", async () => {
    const { terminal } = await replay(`${"=".repeat(SIZE.cols)}\x1b[1;10H`);
    expect(terminal.cursor).toEqual({ x: 9, y: 0 });
  });

  it("wraps the next character when the cursor is past a full line", async () => {
    const { terminal } = await replay("=".repeat(SIZE.cols));
    await terminal.write("x");
    expect(await terminal.lines()).toEqual(["=".repeat(SIZE.cols), "x"]);
  });

  it("restores the alternate screen and input modes", async () => {
    const { terminal } = await replay("shell\x1b[?1049h\x1b[2J\x1b[Happ\x1b[?2004h\x1b[?1h\x1b[?1003h");
    expect(terminal.bufferType).toBe("alternate");
    expect(await terminal.lines()).toEqual(["app"]);
    expect(terminal.modes).toMatchObject({ bracketedPasteMode: true, applicationCursorKeysMode: true, mouseTrackingMode: "any" });
  });

  it("clears modes the client has but the session does not", async () => {
    const { terminal } = await replay("x", "\x1b[?2004h\x1b[?1003h");
    expect(terminal.modes).toMatchObject({ bracketedPasteMode: false, mouseTrackingMode: "none" });
  });

  it("restores what the serializer leaves out: hidden cursor, mouse encoding, keyboard flags and title", async () => {
    const { screen } = await replay("\x1b[?25l\x1b[?1006h\x1b[?9001h\x1b[>1u\x1b]0;my title\x07x");
    for (const expected of ["\x1b[?25l", "\x1b[?1006h", "\x1b[?9001h", "\x1b[>1u", "\x1b]0;my title\x07"]) {
      expect(screen.lastIndexOf(expected)).toBeGreaterThan(screen.indexOf("x"));
    }
  });

  it("counts an emoji as two columns, as VS Code does", async () => {
    const { screen } = await replay("\u{1F600}ab\x1b[1;3HX");
    expect(screen).toContain("\u{1F600}Xb");
  });

  it("takes the snapshot at the moment it was asked for, not after later output", async () => {
    const mirror = new ScreenMirror(SIZE, () => undefined);
    mirror.write("early", () => undefined);
    const screen = snapshotOf(mirror);
    mirror.write("late", () => undefined);
    expect(await screen).toContain("early");
    expect(await screen).not.toContain("late");
  });

  it("answers terminal queries", async () => {
    const replies: string[] = [];
    const mirror = new ScreenMirror(SIZE, (reply) => replies.push(reply));
    mirror.write("ab\x1b[6n", () => undefined);
    await snapshotOf(mirror);
    expect(replies).toEqual(["\x1b[1;3R"]);
  });
});
