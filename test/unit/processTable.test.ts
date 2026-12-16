import { describe, expect, it } from "vitest";
import { ProcessEntry } from "../../src/processAncestry";
import { ClaudeAncestry } from "../../src/processTable";

const LAUNCH_TABLE = new Map<number, ProcessEntry>([
  [30, { parentPid: 20, createdMs: 3, name: "claude.exe" }],
  [20, { parentPid: 10, createdMs: 2, name: "bash.exe" }],
  [10, { parentPid: 1, createdMs: 1, name: "bash.exe" }],
]);

function countingReader(table: Map<number, ProcessEntry>) {
  const reader = { readCount: 0, read: async () => {
    reader.readCount++;
    return table;
  } };
  return reader;
}

describe("ClaudeAncestry", () => {
  it("returns nothing and reads nothing off Windows", async () => {
    const reader = countingReader(LAUNCH_TABLE);
    const ancestry = new ClaudeAncestry("linux", reader.read);
    expect((await ancestry.ancestorsOf([30])).size).toBe(0);
    expect(reader.readCount).toBe(0);
  });

  it("reads the table once per new Claude pid", async () => {
    const reader = countingReader(LAUNCH_TABLE);
    const ancestry = new ClaudeAncestry("win32", reader.read);
    expect(await ancestry.ancestorsOf([30])).toEqual(new Map([[30, [20, 10]]]));
    await ancestry.ancestorsOf([30]);
    expect(reader.readCount).toBe(1);
  });

  it("waits out a cooldown before reading again for a pid the table lacked", async () => {
    const reader = countingReader(new Map());
    let nowMs = 0;
    const ancestry = new ClaudeAncestry("win32", reader.read, () => nowMs);
    await ancestry.ancestorsOf([30]);
    nowMs = 10_000;
    await ancestry.ancestorsOf([30]);
    expect(reader.readCount).toBe(1);
    nowMs = 31_000;
    await ancestry.ancestorsOf([30]);
    expect(reader.readCount).toBe(2);
  });
});
