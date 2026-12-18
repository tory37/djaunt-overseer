import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { isOpenThreadState, parseThreadLog, parseThreadState, readInboxThreads } from "../../src/inboxThreads";

const TOY_LOG = `# Thread 20261217-test-toy-answer

- 08:44:39 requester=Agent Comms peer=connect-peer mode=consult
- 08:45:09 msg=1 Agent Comms -> connect-peer WORKING: brief sent (consult, answer.txt)
- 08:45:10 msg=2 connect-peer -> Agent Comms DONE: quoted "the answer is 42: toy value"
- 08:45:10 msg=3 Agent Comms -> connect-peer DONE: evidence matches answer.txt, closing

## Summary
Consult thread. Peer quoted answer.txt verbatim.
Closed DONE after 3 messages.
`;

function localMs(hours: number, minutes: number, seconds: number, day = 17): number {
  return new Date(2026, 11, day, hours, minutes, seconds).getTime();
}

describe("parseThreadLog", () => {
  it("reads the peer kind and optional model from the header", () => {
    const header = "# t1 requester=release peer=connect-peer mode=consult";
    expect(parseThreadLog("t1", header + " peer_kind=codex peer_model=gpt-6-luna")).toMatchObject({
      peerName: "connect-peer",
      peerKind: "codex",
      peerModel: "gpt-6-luna",
    });
    const gemini = parseThreadLog("t1", header + " peer_kind=gemini");
    expect(gemini.peerKind).toBe("antigravity");
    expect(gemini.peerModel).toBeUndefined();
    expect(parseThreadLog("t1", header + " peer_kind=antigravity").peerKind).toBe("antigravity");
    expect(parseThreadLog("t1", header + " peer_kind=codex-other").peerKind).toBeUndefined();
  });

  it("reads the header after leading blank lines and any peer kind case", () => {
    const log = parseThreadLog("t1", "\n  \n# t1 requester=release peer=connect-peer peer_kind=Codex\n- a -> b WORKING: go");
    expect(log).toMatchObject({ peerName: "connect-peer", peerKind: "codex" });
  });

  it("leaves old logs untagged even when progress mentions peer metadata", () => {
    const log = parseThreadLog("t1", "a -> b WORKING: parsing peer_kind=codex peer_model=gpt-6-luna");
    expect(log.peerKind).toBeUndefined();
    expect(log.peerModel).toBeUndefined();
  });

  it("reads messages with spaced names, colons in progress, and the summary", () => {
    const { messages, summary } = parseThreadLog("20261217-test-toy-answer", TOY_LOG);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toEqual({
      atLabel: "08:45:09",
      atMs: localMs(8, 45, 9),
      n: 1,
      from: "Agent Comms",
      to: "connect-peer",
      state: "WORKING",
      progress: "brief sent (consult, answer.txt)",
    });
    expect(messages[1]).toMatchObject({ from: "connect-peer", to: "Agent Comms", state: "DONE", progress: 'quoted "the answer is 42: toy value"' });
    expect(summary).toBe("Consult thread. Peer quoted answer.txt verbatim.\nClosed DONE after 3 messages.");
  });

  it("rolls past midnight, reads every state, and leaves time unknown without a dated id", () => {
    const log = [
      "- 23:59:50 msg=1 a -> b INPUT_REQUIRED: question",
      "- 00:00:05 msg=2 b -> a BLOCKED: no access",
      "- 00:01 msg=3 a -> b STOP: stopped by user",
      "- 00:02:00 msg=4 a -> b DECLINED: no",
      "- 00:03:00 msg=5 a -> b MAYBE: unknown state",
    ].join("\n");
    const { messages, summary } = parseThreadLog("20261217-2359-late", log);
    expect(messages.map((message) => message.state)).toEqual(["INPUT_REQUIRED", "BLOCKED", "STOPPED", "DECLINED"]);
    expect(messages[1].atMs).toBe(localMs(0, 0, 5, 18));
    expect(messages[2].atLabel).toBe("00:01");
    expect(summary).toBeUndefined();
    expect(parseThreadLog("no-date", log).messages[0].atMs).toBeUndefined();
  });
});

describe("parseThreadLog drift", () => {
  it("reads numbered lines without a time or msg=, a glued arrow, and takes the requester from a stateless brief line", () => {
    const log = [
      "001 Planner→Reviewer brief (consult)",
      "002 Reviewer→Planner INPUT_REQUIRED: 1-3 answered; Q4 needs a lookup",
      "Planner read the tracker: fields empty.",
      "DONE: closed by requester",
    ].join("\n");
    const { messages } = parseThreadLog("20261217-0926-some-release", log);
    expect(messages).toEqual([
      {
        atLabel: "",
        atMs: undefined,
        n: 2,
        from: "Reviewer",
        to: "Planner",
        state: "INPUT_REQUIRED",
        progress: "1-3 answered; Q4 needs a lookup",
      },
    ]);
  });

  it("reads dated lines with no sender, replies by the left arrow, and a Summary: line", () => {
    const log = [
      "# 20261217-1126-some-invite",
      "2026-12-17 11:26 → release-hub msg=1 WORKING: add invite step to the hub",
      "2026-12-17 11:27 ← release-hub msg=2 DONE: step added, no ticket edits",
      "",
      "Summary: invite step added as a hand step.",
    ].join("\n");
    const { messages, summary } = parseThreadLog("20261217-1126-some-invite", log);
    expect(messages.map((message) => [message.n, message.from, message.to, message.state, message.atLabel])).toEqual([
      [1, "unknown", "release-hub", "WORKING", "11:26"],
      [2, "release-hub", "unknown", "DONE", "11:27"],
    ]);
    expect(messages[1].atMs).toBe(localMs(11, 27, 0));
    expect(summary).toBe("invite step added as a hand step.");
  });

  it("uses the requester= header for a missing sender and numbers unnumbered lines by order", () => {
    const log = ["- 09:00:00 requester=Main Session peer=helper mode=pair", "- 09:01 → helper WORKING brief sent", "- helper -> Main Session BLOCKED"].join("\n");
    const { messages } = parseThreadLog("20261217-0900-pair", log);
    expect(messages.map((message) => [message.n, message.from, message.to, message.state, message.progress])).toEqual([
      [1, "Main Session", "helper", "WORKING", "brief sent"],
      [2, "helper", "Main Session", "BLOCKED", ""],
    ]);
  });

  it("skips arrow lines whose state is lowercase or part of a name", () => {
    expect(parseThreadLog("x", "a -> done-bot working: hi\na -> DONE-bot ok").messages).toEqual([]);
  });

  it("reads an optional peer_name from the header, with spaces, apart from peer", () => {
    const header = "# t1 requester=release peer=codex-01a2 peer_name=Spike Runner mode=consult peer_kind=codex";
    expect(parseThreadLog("t1", header)).toMatchObject({ peerName: "codex-01a2", peerDisplayName: "Spike Runner", peerKind: "codex" });
    expect(parseThreadLog("t1", "# t1 requester=release peer=helper").peerDisplayName).toBeUndefined();
  });
});

describe("thread states", () => {
  it("parses the state file word and knows which are open", () => {
    expect(parseThreadState("DONE\n")).toBe("DONE");
    expect(parseThreadState("stop")).toBe("STOPPED");
    expect(parseThreadState("whatever")).toBeUndefined();
    expect(["WORKING", "INPUT_REQUIRED", "BLOCKED"].every((state) => isOpenThreadState(state as never))).toBe(true);
    expect(["DONE", "DECLINED", "STOPPED"].some((state) => isOpenThreadState(state as never))).toBe(false);
  });
});

describe("readInboxThreads", () => {
  it("reads each thread folder, takes the state file first, and skips folders without a log", () => {
    const inboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-inbox-"));
    const toyDir = path.join(inboxDir, "20261217-test-toy-answer");
    const openDir = path.join(inboxDir, "20261217-0900-open");
    fs.mkdirSync(toyDir);
    fs.mkdirSync(openDir);
    fs.mkdirSync(path.join(inboxDir, "empty"));
    fs.writeFileSync(path.join(toyDir, "log.md"), TOY_LOG);
    fs.writeFileSync(path.join(toyDir, "state"), "DONE\n");
    const openHeader = "# open requester=a peer=b mode=pair peer_kind=codex peer_model=gpt-6-luna";
    fs.writeFileSync(path.join(openDir, "log.md"), `${openHeader}\n- 09:00:00 msg=1 a -> b WORKING: started\n`);

    const threads = readInboxThreads(inboxDir).sort((first, second) => first.id.localeCompare(second.id));
    expect(threads.map((thread) => [thread.id, thread.state, thread.messages.length])).toEqual([
      ["20261217-0900-open", "WORKING", 1],
      ["20261217-test-toy-answer", "DONE", 3],
    ]);
    expect(threads[0]).toMatchObject({ peerName: "b", peerKind: "codex", peerModel: "gpt-6-luna" });
    expect(threads[1].lastActivityMs).toBeGreaterThan(0);
    expect(readInboxThreads(path.join(inboxDir, "missing"))).toEqual([]);
  });
});
