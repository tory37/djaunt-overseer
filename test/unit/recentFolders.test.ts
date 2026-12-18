import * as path from "path";
import { describe, expect, it } from "vitest";
import { recentFolders } from "../../src/recentFolders";

const ROOT = path.join(__dirname, "..", "..");
const SRC = path.join(ROOT, "src");
const GONE = path.join(ROOT, "no-such-folder");

describe("recentFolders", () => {
  it("puts chosen folders first, then each session's resume folder that still exists, once", () => {
    const sessions = [
      { startCwd: GONE, resumeCwd: SRC },
      { startCwd: GONE, resumeCwd: undefined },
      { startCwd: ROOT, resumeCwd: undefined },
      { startCwd: SRC, resumeCwd: undefined },
    ];
    expect(recentFolders([ROOT], sessions)).toEqual([ROOT, SRC]);
    expect(recentFolders([], sessions)).toEqual([SRC, ROOT]);
  });

  it("stops at twelve", () => {
    const chosen = Array.from({ length: 20 }, (_, index) => `/chosen/${index}`);
    expect(recentFolders(chosen, [{ startCwd: ROOT, resumeCwd: undefined }])).toEqual(chosen.slice(0, 12));
  });
});
