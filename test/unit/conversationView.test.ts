import { describe, expect, it } from "vitest";
import { clockTime } from "../../src/connectView";
import { ChatEntry, ChatMessage, conversationTitle, conversationViewState, parseBrief } from "../../src/conversationView";
import { commsModel, message, MINUTE_MS, NOW_MS, send, thread } from "./commsFixtures";

const BRIEF_TEXT = [
  "[connect thread=token-shape from=release to=p1 msg=1 state=WORKING]",
  "progress: thread opened",
  "What shape does the new token endpoint return?",
  "",
  "Why you: you own the token service",
  "Mode: consult",
  "Goal: learn the response shape of the new token endpoint",
  "State: repo /src/app, branch main",
  "Writer: release owns src/client/**",
  "Done when: release has the schema and one sample payload",
  "Artifacts: none",
  "",
  "Receiver rules:",
  "- Start every reply with the envelope line.",
].join("\n");

const OPENED_MS = NOW_MS - 6 * MINUTE_MS;
const REPLIED_MS = NOW_MS - 4 * MINUTE_MS;

function tokenShapeModel(threadState: "WORKING" | "DONE" = "WORKING") {
  return commsModel({
    threads: [
      thread("token-shape", threadState, REPLIED_MS, [
        message(1, "release", "p1", "WORKING", OPENED_MS, "thread opened"),
        message(2, "p1", "release", threadState, REPLIED_MS, "found two endpoints"),
      ]),
    ],
    sends: [
      send("sid-release", "p1", OPENED_MS + 5_000, { text: BRIEF_TEXT }),
      send("sid-p1", "release", REPLIED_MS + 5_000, {
        text: "[connect thread=token-shape from=p1 to=release msg=2 state=WORKING]\nprogress: found two endpoints\nWhich one does the client call?",
      }),
    ],
  });
}

function messages(entries: ChatEntry[]): ChatMessage[] {
  return entries.filter((entry): entry is ChatMessage => entry.kind === "message");
}

describe("parseBrief", () => {
  it("reads goal, writer, done when, mode, and the summary above the fields", () => {
    expect(parseBrief(BRIEF_TEXT)).toEqual({
      goal: "learn the response shape of the new token endpoint",
      writer: "release owns src/client/**",
      doneWhen: "release has the schema and one sample payload",
      mode: "consult",
      summary: "What shape does the new token endpoint return?",
    });
  });

  it("is undefined for a message that doesn't follow the template", () => {
    expect(parseBrief("hey, can you check the norms?")).toBeUndefined();
    expect(parseBrief("Goal: only a goal")).toBeUndefined();
    expect(parseBrief(undefined)).toBeUndefined();
  });
});

describe("conversationViewState", () => {
  it("is undefined for an unknown conversation", () => {
    expect(conversationViewState(commsModel({}), "nobody|none")).toBeUndefined();
  });

  it("titles the tab requester first and builds the header from the brief", () => {
    const state = conversationViewState(tokenShapeModel(), "sid-p1|sid-release");
    expect(state).toMatchObject({
      title: conversationTitle("release", "p1"),
      requesterName: "release",
      peerName: "p1",
      tone: "working",
      stateLabel: "WORKING",
      metaText: `consult · 2 msgs · opened ${clockTime(OPENED_MS + 5_000).slice(0, 5)}`,
      threadId: "token-shape",
      canStop: true,
    });
    expect(state?.brief?.goal).toBe("learn the response shape of the new token endpoint");
  });

  it("puts the requester's messages right and the peer's left, merging log progress with the sent text", () => {
    const state = conversationViewState(tokenShapeModel(), "sid-p1|sid-release");
    expect(messages(state?.entries ?? []).map((entry) => [entry.side, entry.number, entry.senderName, entry.progress, entry.body])).toEqual([
      ["right", 1, "release", "thread opened", "What shape does the new token endpoint return?"],
      ["left", 2, "p1", "found two endpoints", "Which one does the client call?"],
    ]);
  });

  it("marks where a thread opens, and where it closes once closed", () => {
    const openMarkers = conversationViewState(tokenShapeModel(), "sid-p1|sid-release")?.entries.filter((entry) => entry.kind === "marker");
    expect(openMarkers?.map((marker) => marker.kind === "marker" && marker.text)).toEqual(["thread opened · consult"]);
    const closed = conversationViewState(tokenShapeModel("DONE"), "sid-p1|sid-release");
    expect(closed?.entries.map((entry) => entry.kind)).toEqual(["marker", "message", "message", "marker"]);
    expect(closed?.entries.at(-1)).toMatchObject({ kind: "marker", text: "thread closed · DONE" });
    expect(closed?.canStop).toBe(false);
  });

  it("shows plain sends with no thread as numbered messages and no brief or markers", () => {
    const model = commsModel({
      sends: [send("sid-release", "p1", NOW_MS - 2 * MINUTE_MS, { text: "ping" }), send("sid-p1", "release", NOW_MS - MINUTE_MS, { text: "pong" })],
    });
    const state = conversationViewState(model, "sid-p1|sid-release");
    expect(state?.brief).toBeUndefined();
    expect(state?.threadId).toBeUndefined();
    expect(state?.entries.map((entry) => entry.kind === "message" && [entry.side, entry.number, entry.body, entry.stateLabel])).toEqual([
      ["right", 1, "ping", "MESSAGE"],
      ["left", 2, "pong", "MESSAGE"],
    ]);
  });
});
