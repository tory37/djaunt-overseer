import { describe, expect, it } from "vitest";
import { closeOutTarget } from "../../src/closeOut";

const OWN_SESSION_ID = "8f4bd8be-25fb-43e0-81eb-cdd1ba8c4998";
const OTHER_SESSION_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

describe("closeOutTarget", () => {
  it("targets its own session with no args or blank args", () => {
    expect(closeOutTarget(undefined, OWN_SESSION_ID)).toBe(OWN_SESSION_ID);
    expect(closeOutTarget("", OWN_SESSION_ID)).toBe(OWN_SESSION_ID);
    expect(closeOutTarget("  \n ", OWN_SESSION_ID)).toBe(OWN_SESSION_ID);
  });

  it("targets a session id given bare or inside a transcript path", () => {
    expect(closeOutTarget(OTHER_SESSION_ID, OWN_SESSION_ID)).toBe(OTHER_SESSION_ID);
    expect(closeOutTarget(OTHER_SESSION_ID.toUpperCase(), OWN_SESSION_ID)).toBe(OTHER_SESSION_ID);
    const transcriptPath = `/Users/dev/.claude/projects/-Users-dev-src-web-app/${OTHER_SESSION_ID}.jsonl`;
    expect(closeOutTarget(transcriptPath, OWN_SESSION_ID)).toBe(OTHER_SESSION_ID);
  });

  it("targets nothing for list, next, or other args", () => {
    expect(closeOutTarget("list", OWN_SESSION_ID)).toBeUndefined();
    expect(closeOutTarget("next 3", OWN_SESSION_ID)).toBeUndefined();
    expect(closeOutTarget("the login work", OWN_SESSION_ID)).toBeUndefined();
  });
});
