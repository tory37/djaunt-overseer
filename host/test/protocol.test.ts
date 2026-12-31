import { describe, expect, it } from "vitest";
import { isSnapshot, LineDecoder, onlySnapshotFields, parseClientMessage } from "../src/protocol";

describe("snapshot parent links", () => {
  it("retains subagent parents and accepts older sessions without one", () => {
    const parent = { sessionId: "root", title: "Root", state: "working" as const };
    const child = { ...parent, sessionId: "child", parentSessionId: "root" };
    const snapshot = { groups: [], sessions: [parent, child] };
    expect(isSnapshot(snapshot)).toBe(true);
    expect(onlySnapshotFields(snapshot)).toStrictEqual(snapshot);
    expect(isSnapshot({ groups: [], sessions: [{ ...child, parentSessionId: 42 }] })).toBe(false);
  });
});

describe("LineDecoder", () => {
  it("joins a message split over chunks and splits several in one chunk", () => {
    const decoder = new LineDecoder(100);
    expect(decoder.push("ab")).toEqual([]);
    expect(decoder.push("c\nd\ne")).toEqual(["abc", "d"]);
    expect(decoder.push("\n")).toEqual(["e"]);
  });

  it("refuses a message that never ends", () => {
    const decoder = new LineDecoder(5);
    decoder.push("abcd");
    expect(() => decoder.push("ef")).toThrow(/longer than 5/);
  });
});

describe("parseClientMessage", () => {
  const launch = { sessionId: "a", file: "node", args: [], cwd: ".", env: {}, cols: 80, rows: 24 };
  const ask = { kind: "permission", toolName: "Bash", folder: ".", agentName: null, fields: [{ name: "command", text: "ls" }], isCut: false };

  it("reads valid messages", () => {
    expect(parseClientMessage(JSON.stringify({ type: "start", requestId: 1, launch }))).toMatchObject({ launch });
    expect(parseClientMessage('{"type":"resize","cols":80,"rows":24}')).toEqual({ type: "resize", cols: 80, rows: 24 });
  });

  it("reads what Claude asks", () => {
    expect(parseClientMessage(JSON.stringify({ type: "askPhone", requestId: 1, askKey: "a", content: ask }))).toMatchObject({ content: ask });
  });

  it.each([
    "",
    "not json",
    "null",
    "[]",
    '{"type":"nope"}',
    '{"type":"input"}',
    '{"type":"resize","cols":0,"rows":24}',
    '{"type":"resize","cols":1e9,"rows":24}',
    '{"type":"attach","requestId":1,"sessionId":"../x","cols":80,"rows":24}',
    JSON.stringify({ type: "frontTab", requestId: 1, tabPid: "1" }),
    JSON.stringify({ type: "askPhone", requestId: 1, askKey: "a" }),
    JSON.stringify({ type: "askPhone", requestId: 1, askKey: "a", content: { ...ask, fields: [{ name: "command" }] } }),
    JSON.stringify({ type: "askPhone", requestId: 1, askKey: "a", content: { ...ask, isCut: undefined } }),
    JSON.stringify({ type: "askPhone", requestId: 1, askKey: "a", content: { ...ask, kind: "question", questions: [{}] } }),
    JSON.stringify({ type: "start", requestId: 1, launch: { ...launch, args: [1] } }),
    JSON.stringify({ type: "start", requestId: 1, launch: { ...launch, env: { A: 1 } } }),
  ])("refuses %s", (line) => {
    expect(parseClientMessage(line)).toBeUndefined();
  });
});
