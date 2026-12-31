import { describe, expect, it } from "vitest";
import { pairCodexLaunches } from "../../src/codexLaunch";
import { CliLaunch, launchesThatMayRun } from "../../src/launchPairing";

const LAUNCHED_AT_MS = Date.parse("2026-12-18T14:00:00Z");
const MINUTE_MS = 60_000;

// A Codex id starts with the time its chat began.
function chatAt(atMs: number, name = "0a1b2c3d4e5f") {
  const hexTime = atMs.toString(16).padStart(12, "0");
  return { sessionId: `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-${name}`, cwd: "/repo" };
}

function launch(name: string, launchedAtMs: number, answeredAtMs?: number[], known: Pick<CliLaunch, "trustAskedAtMs" | "isStarting"> = {}) {
  return { name, cwd: "/repo", launchedAtMs, ...(answeredAtMs === undefined ? {} : { answeredAtMs }), ...known };
}

function namesByChat(launches: ReturnType<typeof launch>[], chats: ReturnType<typeof chatAt>[]): Record<string, string> {
  return Object.fromEntries(pairCodexLaunches(launches, chats).map((pair) => [pair.codexSession.sessionId, pair.launch.name]));
}

describe("pairing a hosted launch, whose answers are known", () => {
  const trustedAtMs = LAUNCHED_AT_MS + 22 * MINUTE_MS;
  const lateChat = chatAt(trustedAtMs + 2_000);

  it("finds the chat of a launch that waited 22 minutes on a question", () => {
    expect(namesByChat([launch("waited", LAUNCHED_AT_MS, [trustedAtMs])], [lateChat])).toEqual({ [lateChat.sessionId]: "waited" });
  });

  it("leaves a chat alone that began in the same folder while the launch still waited", () => {
    const outsideChat = chatAt(LAUNCHED_AT_MS + 5 * MINUTE_MS);
    expect(namesByChat([launch("waiting", LAUNCHED_AT_MS, [])], [outsideChat, lateChat])).toEqual({});
    expect(namesByChat([launch("waited", LAUNCHED_AT_MS, [trustedAtMs])], [outsideChat, lateChat])).toEqual({ [lateChat.sessionId]: "waited" });
  });

  it("gives the chat to the launch that was answered, not to the older one that still waits", () => {
    const launches = [launch("older", LAUNCHED_AT_MS, []), launch("newer", LAUNCHED_AT_MS + 5_000, [trustedAtMs])];
    expect(namesByChat(launches, [lateChat])).toEqual({ [lateChat.sessionId]: "newer" });
  });

  it("gives two launches in one folder their own chats, a few seconds apart", () => {
    const launches = [launch("first", LAUNCHED_AT_MS, []), launch("second", LAUNCHED_AT_MS + 3_000, [])];
    const chats = [chatAt(LAUNCHED_AT_MS + 2_000), chatAt(LAUNCHED_AT_MS + 5_000)];
    expect(namesByChat(launches, chats)).toEqual({ [chats[0].sessionId]: "first", [chats[1].sessionId]: "second" });
  });

  it("pairs nothing when two launches were answered together, or two chats began together", () => {
    const answered = [launch("one", LAUNCHED_AT_MS, [trustedAtMs]), launch("two", LAUNCHED_AT_MS, [trustedAtMs + 1_000])];
    expect(namesByChat(answered, [lateChat])).toEqual({});
    expect(namesByChat([answered[0]], [lateChat, chatAt(trustedAtMs + 4_000, "1a1b2c3d4e5f")])).toEqual({});
  });

  it("pairs nothing when a launch with unknown answers could own the chat as well", () => {
    const answeredAtMs = LAUNCHED_AT_MS + 2 * MINUTE_MS;
    const launches = [launch("hosted", LAUNCHED_AT_MS, [answeredAtMs]), launch("plain tab", LAUNCHED_AT_MS + 1_000)];
    expect(namesByChat(launches, [chatAt(answeredAtMs + 2_000)])).toEqual({});
  });
});

describe("pairing launches in one folder that nothing but their start tells apart", () => {
  const chats = [chatAt(LAUNCHED_AT_MS + 5_000), chatAt(LAUNCHED_AT_MS + 8_000)];
  const second = launch("second", LAUNCHED_AT_MS + 3_000, []);

  it("goes in start order when each launch has a chat", () => {
    const launches = [second, launch("first", LAUNCHED_AT_MS, [])];
    expect(namesByChat(launches, [chats[1], chats[0]])).toEqual({ [chats[0].sessionId]: "first", [chats[1].sessionId]: "second" });
  });

  it("goes in start order too when the answers came after the chats began", () => {
    const launches = [launch("first", LAUNCHED_AT_MS, [LAUNCHED_AT_MS + 20_000]), second];
    expect(namesByChat(launches, chats)).toEqual({ [chats[0].sessionId]: "first", [chats[1].sessionId]: "second" });
  });

  it("leaves them unpaired when the counts differ", () => {
    const launches = [launch("first", LAUNCHED_AT_MS, []), second];
    expect(namesByChat(launches, [chats[0]])).toEqual({});
    expect(namesByChat(launches, [...chats, chatAt(LAUNCHED_AT_MS + 9_000)])).toEqual({});
  });

  it("leaves them unpaired when one was answered or asked about its folder", () => {
    expect(namesByChat([launch("first", LAUNCHED_AT_MS, [LAUNCHED_AT_MS + 4_000]), second], chats)).toEqual({});
    expect(namesByChat([launch("first", LAUNCHED_AT_MS, [], { trustAskedAtMs: LAUNCHED_AT_MS + 1_000 }), second], chats)).toEqual({});
  });
});

describe("pairing a launch that asks whether to trust its folder", () => {
  const trustAskedAtMs = LAUNCHED_AT_MS + 1_000;
  const outsideChat = chatAt(LAUNCHED_AT_MS + 5_000);

  it("never gives it a chat that began while the question was open", () => {
    expect(namesByChat([launch("asking", LAUNCHED_AT_MS, [], { trustAskedAtMs })], [outsideChat])).toEqual({});
    expect(namesByChat([launch("asking", LAUNCHED_AT_MS, [LAUNCHED_AT_MS + 500], { trustAskedAtMs })], [outsideChat])).toEqual({});
  });

  it("gives it the chat that its answer started", () => {
    const answered = launch("answered", LAUNCHED_AT_MS, [LAUNCHED_AT_MS + 20_000], { trustAskedAtMs });
    const ownChat = chatAt(LAUNCHED_AT_MS + 21_000);
    expect(namesByChat([answered], [outsideChat, ownChat])).toEqual({ [ownChat.sessionId]: "answered" });
  });

  it("waits while the launch could still come to ask", () => {
    const starting = launch("starting", LAUNCHED_AT_MS + 3_000, [], { isStarting: true });
    expect(namesByChat([starting], [outsideChat])).toEqual({});
    expect(namesByChat([launch("other", LAUNCHED_AT_MS - 20_000, []), starting], [outsideChat])).toEqual({});
    expect(namesByChat([{ ...starting, answeredAtMs: [LAUNCHED_AT_MS + 4_000] }], [outsideChat])).toEqual({});
  });
});

describe("launchesThatMayRun", () => {
  it("names the launches in the chat's folder that were there before it", () => {
    const launches = [launch("before", LAUNCHED_AT_MS), launch("after", LAUNCHED_AT_MS + 10_000), { ...launch("elsewhere", LAUNCHED_AT_MS), cwd: "/other" }];
    const names = (session: { cwd: string | undefined; startedAtMs?: number }) =>
      launchesThatMayRun(launches, { sessionId: "x", ...session }).map(({ name }) => name);
    expect(names({ cwd: "/repo", startedAtMs: LAUNCHED_AT_MS + 5_000 })).toEqual(["before"]);
    expect(names({ cwd: "/repo/" })).toEqual(["before", "after"]);
  });
});
