import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneSession } from "../src/phoneProtocol";
import { CliNote, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

let rig: PhoneRig;
let phone: Phone;

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
  await rig.publish({});
});

afterEach(() => rig.stop());

const started = async (options: Record<string, unknown> = {}): Promise<string> => (await phone.startSession(options)).body.sessionId;
const switches = (): Pick<CliNote, "model" | "scope">[] => rig.notes().filter(({ model }) => model !== undefined).map(({ model, scope }) => ({ model, scope }));
// Long enough for the host's checks to see each change, and to call a turn finished.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1_000));
const makeFile = (name: string): void => fs.writeFileSync(path.join(rig.home, name), "");

describe("switching the model", () => {
  it("changes this session only, and leaves it at its prompt", async () => {
    const sessionId = await started();
    expect((await phone.switchModel(sessionId, "sonnet")).status).toBe(200);
    expect((await phone.switchModel(sessionId, "opus")).status).toBe(200);
    expect(switches()).toEqual([{ model: "Sonnet 5.6", scope: "session" }, { model: "Opus 5.6", scope: "session" }]);
    expect((await phone.prompt(sessionId, "keep going")).status).toBe(200);
    await waitUntil(() => rig.notes().some(({ submitted }) => submitted === "keep going"), "the next prompt");
  });

  it("says yes when Claude asks about a cached chat", async () => {
    makeFile("chat-is-cached");
    expect((await phone.switchModel(await started(), "fable")).status).toBe(200);
    expect(switches()).toEqual([{ model: "Fable 5.2", scope: "session" }]);
  });

  it("happens once for a repeated request", async () => {
    const sessionId = await started();
    const requestId = randomUUID();
    await Promise.all([1, 2].map(() => phone.switchModel(sessionId, "opus", requestId)));
    expect(switches()).toHaveLength(1);
  });

  it("closes a menu it doesn't know without choosing anything", async () => {
    makeFile("model-menu-changed");
    const sessionId = await started();
    const { status, body } = await phone.switchModel(sessionId, "opus");
    expect([status, body.error]).toEqual([409, "modelNotSwitched"]);
    expect(switches()).toEqual([]);
    expect((await phone.prompt(sessionId, "keep going")).status).toBe(200);
  });

  it("isn't tried while Claude works, asks, or for another AI", async () => {
    const working = await started();
    await phone.prompt(working, "stay busy");
    const isWorking = async (): Promise<boolean> =>
      (await phone.get("/v1/sessions")).body.sessions.some(({ sessionId, state }: PhoneSession) => sessionId === working && state === "working");
    await waitUntil(isWorking, "the turn");
    expect((await phone.switchModel(working, "opus")).body.error).toBe("modelNotSwitched");
    expect((await phone.switchModel(await started({ prompt: "ask-permission" }), "opus")).body.error).toBe("notAtPrompt");
    expect((await phone.switchModel(await started({ cli: "codex" }), "opus")).status).toBe(400);
    for (const model of ["opus\r", "/exit", "", undefined, { alias: "opus" }]) {
      expect((await phone.switchModel(working, model)).status).toBe(400);
    }
    expect(rig.notes().some(({ submitted }) => submitted === "/model")).toBe(false);
  });

  it("doesn't look like a finished turn", async () => {
    rig.hasPushKey = true;
    await phone.post("/v1/notifications", { token: "a-push-token-long-enough" });
    const sessionId = await started();
    await settle();
    for (const model of ["opus", "haiku", "fable"]) {
      expect((await phone.switchModel(sessionId, model)).status).toBe(200);
      await settle();
    }
    expect(rig.pushes).toEqual([]);
  });
});

describe("a session's model", () => {
  it("can be chosen for a new Claude session", async () => {
    await started({ model: "haiku", prompt: "hello" });
    await waitUntil(() => rig.notes().some(({ args }) => args !== undefined), "the start");
    const { args = [] } = rig.notes().find((entry) => entry.args !== undefined) ?? {};
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2)).toEqual(["--model", "haiku"]);
    expect(args.at(-1)).toBe("hello");
    expect((await phone.startSession({ model: "haiku; calc" })).status).toBe(400);
    expect((await phone.startSession({ model: "haiku", cli: "codex" })).status).toBe(400);
  });

  it("is in the list once Claude has said it", async () => {
    const sessionId = await started();
    const socket = await phone.live();
    const sees = (model: string | undefined): Promise<unknown> =>
      socket.sees("sessions", ({ sessions }: { sessions: PhoneSession[] }) => sessions.some((session) => session.sessionId === sessionId && session.model === model));
    await sees(undefined);
    rig.writeClaudeModel(sessionId, "claude-opus-5-6");
    await sees("Opus 5.6");
  });
});
