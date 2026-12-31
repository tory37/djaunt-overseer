import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LaunchScreen } from "../src/launchScreen";
import { HostedSession } from "../src/protocol";
import { PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const LAUNCH_ID = "codex-launch-1";
const STAND_IN_CLI = path.join(__dirname, "fixtures", "standInCli.js");
const SILENT_PROGRAM = ["-e", "setInterval(() => {}, 1000)"];
let rig: PhoneRig;

// No phone is paired in these tests, because VS Code pairs a launch with its chat without one.
beforeEach(async () => (rig = await PhoneRig.start()));
afterEach(() => rig.stop());

const start = (args: string[], sessionId = LAUNCH_ID, cli = "codex") =>
  rig.ask({ type: "start", launch: { sessionId, cli, file: process.execPath, args, cwd: rig.project, env: {}, cols: 60, rows: 30 } });
const codexArgs = (): string[] => [STAND_IN_CLI, "codex", rig.home, rig.cliLog, "plan the week"];

async function launched(): Promise<HostedSession> {
  const { sessions } = await rig.ask({ type: "list" });
  return sessions![0];
}

describe("what the host tells about a launch's first screen", () => {
  it.each(["", "  This folder has hooks"])("is when it asked whether to trust its folder%s", async (warning) => {
    fs.writeFileSync(path.join(rig.project, ".untrusted"), warning);
    await start(codexArgs());
    await waitUntil(async () => (await launched()).trustAskedAtMs !== undefined, "the question");
    const { trustAskedAtMs, startedAtMs } = await launched();
    expect(trustAskedAtMs).toBeGreaterThanOrEqual(startedAtMs);
    await rig.ask({ type: "type", sessionId: LAUNCH_ID, data: "\r" });
    await waitUntil(() => rig.notes().some(({ trust }) => trust === "yes"), "the answer");
    const answered = await launched();
    expect(answered.trustAskedAtMs).toBe(trustAskedAtMs);
    expect(answered.answeredAtMs![0]).toBeGreaterThanOrEqual(trustAskedAtMs!);
    expect(rig.logLines.join("\n")).not.toContain("Trust");
  });

  it("is that it could still ask, until it has drawn something and some seconds have passed", async () => {
    await start(codexArgs());
    expect((await launched()).isStarting).toBe(true);
    await waitUntil(async () => (await launched()).isStarting === undefined, "the start to be over");
    const { startedAtMs, trustAskedAtMs } = await launched();
    expect(Date.now() - startedAtMs).toBeGreaterThanOrEqual(5_000);
    expect(trustAskedAtMs).toBeUndefined();
  });

  it("stays open for a program that has drawn nothing yet", async () => {
    await start(SILENT_PROGRAM);
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect((await launched()).isStarting).toBe(true);
  });

  it("is left out for another AI, and once the session has its chat's id", async () => {
    await start(SILENT_PROGRAM, "agy-launch-1", "agy");
    expect(await launched()).not.toHaveProperty("isStarting");
    await rig.ask({ type: "end", sessionId: "agy-launch-1" });
    await start(SILENT_PROGRAM);
    await rig.ask({ type: "rename", sessionId: LAUNCH_ID, newSessionId: "chat" });
    expect(await launched()).not.toHaveProperty("isStarting");
  });
});

describe("how long a launch's screen is followed", () => {
  const question = "Trust this folder? Codex can read, edit, and run files here\n1. Trust and continue\nenter continue · esc back · ctrl+c quit";
  let text = "";
  let screen: LaunchScreen;

  beforeEach(() => {
    vi.useFakeTimers();
    text = "";
    screen = new LaunchScreen(async () => ({ text, isPasteBracketed: false }));
  });
  afterEach(() => vi.useRealTimers());

  const draw = async (drawn: string): Promise<void> => {
    text = drawn;
    screen.noteOutput();
    await vi.advanceTimersByTimeAsync(200);
  };

  it("counts the start from the first thing it draws", async () => {
    await vi.advanceTimersByTimeAsync(4_000);
    await draw("Loading");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(screen.describe()).toEqual({ isStarting: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(screen.describe()).toEqual({});
  });

  it("never takes a chat that quotes the question for the question", async () => {
    await draw(`${question}\n› Ask Codex to do anything\n? for shortcuts`);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(screen.describe()).toEqual({});
  });

  it.each(["enter continue · esc back", "enter continue"])("sees the question on a narrow screen that ends with: %s", async (hints) => {
    await draw(question.replace("enter continue · esc back · ctrl+c quit", hints));
    expect(screen.describe()).toHaveProperty("trustAskedAtMs");
  });

  it("still sees the question after another one was open for minutes", async () => {
    await draw("Update available\n1. Update now\n2. Skip");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await draw(question);
    expect(screen.describe()).toHaveProperty("trustAskedAtMs");
  });

  it("still sees the question of a program that drew nothing for minutes", async () => {
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await draw(question);
    expect(screen.describe()).toHaveProperty("trustAskedAtMs");
  });
});

it("keeps a launch's first and latest answers, because either can have started its chat", async () => {
  await start(SILENT_PROGRAM);
  const answer = () => rig.ask({ type: "type", sessionId: LAUNCH_ID, data: "\r" });
  await answer();
  const [firstAtMs] = (await launched()).answeredAtMs!;
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (let count = 0; count < 60; count++) {
    await answer();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  const lastSentAtMs = Date.now();
  await answer();
  const { answeredAtMs } = await launched();
  expect(answeredAtMs!.at(-1)).toBeGreaterThanOrEqual(lastSentAtMs);
  expect(answeredAtMs![0]).toBe(firstAtMs);
  expect(answeredAtMs).toHaveLength(50);
});
