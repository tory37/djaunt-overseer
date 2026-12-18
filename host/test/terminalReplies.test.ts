import { describe, expect, it } from "vitest";
import { withoutTerminalReplies } from "../src/terminalReplies";

describe("withoutTerminalReplies", () => {
  it.each([
    ["device attributes", "\x1b[?61;6;7c\x1b[>0;10;1c"],
    ["cursor position", "\x1b[12;40R"],
    ["device status", "\x1b[0n"],
    ["mode report", "\x1b[?2026;2$y"],
    ["keyboard flags", "\x1b[?1u"],
    ["colors", "\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b]10;rgb:ffff/ffff/ffff\x1b\\"],
    ["terminal name", "\x1bP>|xterm.js(6.0.0)\x1b\\"],
    ["focus", "\x1b[I\x1b[O"],
  ])("drops %s", (_name, reply) => {
    expect(withoutTerminalReplies(`a${reply}b`)).toBe("ab");
  });

  it("keeps keys, pastes and mouse clicks", () => {
    const typed = "h\x1b[A\x1bOP\x1b[1;2R\x1b[3~\x1b[200~x\x1b[201~\x1b[<0;3;4M\x03\x1b[13;2u";
    expect(withoutTerminalReplies(typed)).toBe(typed);
  });
});
