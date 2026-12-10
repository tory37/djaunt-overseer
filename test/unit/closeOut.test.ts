import { describe, expect, it } from "vitest";
import { closeOutsToApply, closeOutTarget } from "../../src/closeOut";

const OWN_SESSION_ID = "8f4bd8be-25fb-43e0-81eb-cdd1ba8c4998";
const OTHER_SESSION_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const UNINDEXED_SESSION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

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

describe("closeOutsToApply", () => {
  const sessions = [
    { closeOuts: [{ id: "close-1", targetSessionId: OWN_SESSION_ID }] },
    {
      closeOuts: [
        { id: "close-2", targetSessionId: OTHER_SESSION_ID },
        { id: "close-3", targetSessionId: UNINDEXED_SESSION_ID },
      ],
    },
  ];

  it("marks every unapplied close-out's target, including a session that isn't indexed", () => {
    expect(closeOutsToApply(sessions, [], false, {})).toEqual({
      sessionIds: [OWN_SESSION_ID, OTHER_SESSION_ID, UNINDEXED_SESSION_ID],
      appliedIds: ["close-1", "close-2", "close-3"],
    });
  });

  it("skips close-outs already applied, so a later status change stays", () => {
    const statusIdBySession = { [OWN_SESSION_ID]: "in-progress" };
    expect(closeOutsToApply(sessions, new Set(["close-1", "close-3"]), false, statusIdBySession)).toEqual({
      sessionIds: [OTHER_SESSION_ID],
      appliedIds: ["close-2"],
    });
    expect(closeOutsToApply(sessions, ["close-1", "close-2", "close-3"], false, statusIdBySession)).toEqual({
      sessionIds: [],
      appliedIds: [],
    });
  });

  it("on the first run records every close-out but marks only sessions with no status", () => {
    const statusIdBySession = { [OTHER_SESSION_ID]: "blocked" };
    expect(closeOutsToApply(sessions, [], true, statusIdBySession)).toEqual({
      sessionIds: [OWN_SESSION_ID, UNINDEXED_SESSION_ID],
      appliedIds: ["close-1", "close-2", "close-3"],
    });
  });

  it("lists a session once when several close-outs target it", () => {
    const repeatedSessions = [
      { closeOuts: [{ id: "close-1", targetSessionId: OWN_SESSION_ID }] },
      { closeOuts: [{ id: "close-2", targetSessionId: OWN_SESSION_ID }] },
    ];
    expect(closeOutsToApply(repeatedSessions, [], false, {})).toEqual({
      sessionIds: [OWN_SESSION_ID],
      appliedIds: ["close-1", "close-2"],
    });
  });
});
