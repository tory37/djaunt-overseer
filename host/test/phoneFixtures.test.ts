import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatMessagesOfLine } from "../src/chatMessages";
import { ChatMessage, PHONE_AIS, PHONE_PROTOCOL_VERSION, PhoneAi, pairingLink, PhoneSession } from "../src/phoneProtocol";
import { Answer, Phone, PhoneRig, SIGN_IN_CODE } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const FIXTURE_DIR = path.join(__dirname, "fixtures", "phone");
const SAVED_SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const HOST_MESSAGES = ["sessions", "usage", "asks", "askClosed", "messages", "attached", "screen", "output", "exit", "chatReset", "error"];

function readFixture<Content>(fileName: string): Content {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, fileName), "utf8")) as Content;
}

interface ApiFixture {
  protocol: number;
  pairingLink: string;
  responses: Record<string, unknown>;
  errors: Record<string, { status: number; body: unknown }>;
  liveRequests: { type: string }[];
  liveEvents: { type: string }[];
}

// The Android tests read the same files, so a sample that drifts from the host fails here.
const api = readFixture<ApiFixture>("api.json");

function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(shapeOf);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([field, fieldValue]) => [field, shapeOf(fieldValue)]));
  }
  return value === null ? "null" : typeof value;
}

describe("the sample chats", () => {
  it.each(PHONE_AIS)("show what the host reads from a %s transcript", (ai: PhoneAi) => {
    const { transcript, messages } = readFixture<{ transcript: object[]; messages: ChatMessage[] }>(`chat-${ai}.json`);
    let endOffsetBytes = 0;
    const readMessages = transcript.flatMap((record) => {
      const line = JSON.stringify(record);
      endOffsetBytes += Buffer.byteLength(line) + 1;
      return chatMessagesOfLine(ai, line, endOffsetBytes);
    });
    expect(readMessages).toEqual(messages);
  });

  it.each(PHONE_AIS)("leave hidden context out of a %s chat", (ai: PhoneAi) => {
    expect(JSON.stringify(readFixture<{ messages: ChatMessage[] }>(`chat-${ai}.json`).messages)).not.toContain("hidden");
  });

  it("say when Claude has to be signed in to again", () => {
    const record = { type: "assistant", isApiErrorMessage: true, error: "authentication_failed", message: { content: [{ type: "text", text: "Please run /login" }] } };
    expect(chatMessagesOfLine("claude", JSON.stringify(record), 1)).toMatchObject([{ kind: "assistant", text: "Please run /login", needsSignIn: true }]);
    const [quoted] = chatMessagesOfLine("claude", JSON.stringify({ ...record, isApiErrorMessage: undefined }), 1);
    expect(quoted).not.toHaveProperty("needsSignIn");
  });

  it("never fail on a line the host doesn't know, and cut a long text short", () => {
    for (const line of ["", "null", "[]", '"text"', "{", '{"type":"user"}', '{"type":"assistant","message":{"content":[null,7,{"type":"tool_use"}]}}', '{"type":"response_item"}']) {
      PHONE_AIS.forEach((ai) => expect(() => chatMessagesOfLine(ai, line, 1)).not.toThrow());
    }
    const [message] = chatMessagesOfLine("claude", JSON.stringify({ type: "user", message: { content: "x".repeat(100_000) } }), 1);
    expect(message).toMatchObject({ kind: "user", isTruncated: true });
  });
});

describe("the sample API messages", () => {
  let rig: PhoneRig;

  beforeEach(async () => {
    rig = await PhoneRig.start({ screenStartLimitMs: 100, screenRestMs: 100 });
  });

  afterEach(() => rig.stop());

  it("have the host's shape", async () => {
    const pairing = await rig.offer();
    const paired = await new Phone(rig, undefined).post("/v1/pair", { secret: pairing.secret, phoneName: "Pixel" });
    const phone = new Phone(rig, paired.body.token);
    const folder = rig.project;
    rig.writeClaudeTranscript(SAVED_SESSION_ID, [{ type: "user", timestamp: "2026-01-02T03:04:01.000Z", message: { content: "Fix the failing test" } }]);
    const code = path.join(rig.workDir, "code");
    fs.mkdirSync(path.join(code, "app"), { recursive: true });
    const outside = await rig.startOutside();
    outside.type("stay busy\r");
    await rig.publish({
      groups: [
        { groupId: randomUUID(), title: "Later", sessionIds: [] },
        { groupId: randomUUID(), title: "Work", sessionIds: [SAVED_SESSION_ID, outside.sessionId] },
      ],
      sessions: [
        { sessionId: SAVED_SESSION_ID, title: "Fix the build", state: "suspended", status: "Blocked", cli: "claude", folder },
        { sessionId: outside.sessionId, title: "Started in a terminal", state: "working", cli: "claude", folder },
      ],
      mainFolders: [code],
      sessionCommands: [{ name: "Triage", prompt: "Triage {ticket link}" }],
    });
    const { publishRelease } = await import(pathToFileURL(path.join(__dirname, "..", "..", "mobile", "scripts", "releaseFolder.mjs")).href);
    const apkSource = path.join(rig.workDir, "built.apk");
    fs.writeFileSync(apkSource, "an apk");
    await publishRelease({ appDir: path.join(rig.directory, "app"), apkSource, versionCode: 8, versionName: "1.0.8", text: "Faster reconnects." });
    const started = await phone.startSession({ cli: "codex", prompt: "Plan the week" });
    const socket = await phone.live();
    await socket.sees("sessions", ({ sessions: listed }) => listed.some(({ needsScreen }: PhoneSession) => needsScreen === true));
    const isAsked = (count: number) => (event: { asks: object[] }): boolean => event.asks.length === count;
    rig.writeTool("push", "Bash", { command: "git push", description: "Push the work" });
    const options = [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold", preview: "~~~" }];
    rig.writeTool("question", "AskUserQuestion", { questions: [{ question: "Which color?", header: "Color", options, multiSelect: false }] });
    await phone.startSession({ name: "Push it", prompt: "use-tool push" });
    await socket.sees("asks", isAsked(1));
    const takeOverPath = `/v1/sessions/${outside.sessionId}/take-over`;
    await waitUntil(async () => (await phone.get(takeOverPath)).body.activity === "busy", "the outside turn");
    const takeOverCheck = await phone.get(takeOverPath);
    const takeOver = await phone.post(takeOverPath, { requestId: randomUUID(), when: "idle" });
    const sessions = await phone.get("/v1/sessions");
    await phone.startSession({ prompt: "use-tool question" });
    await socket.sees("asks", isAsked(2));
    const asks = await phone.get("/v1/asks");
    const nowSeconds = Math.floor(Date.now() / 1000);
    rig.writeClaudeLimits(SAVED_SESSION_ID, {
      measured_at: nowSeconds - 120,
      five_hour: { used_percentage: 23.5, resets_at: nowSeconds + 3600 },
      seven_day: { used_percentage: 41.2, resets_at: nowSeconds + 86_400 },
    });
    rig.writeCodexLimits(Date.now() - 7_200_000, {
      primary: { used_percent: 62.5, window_minutes: 300, resets_at: nowSeconds - 60 },
      secondary: { used_percent: 18.5, window_minutes: 10_080, resets_at: nowSeconds + 86_400 },
    });
    const signIn = await phone.post("/v1/sign-in");
    const answers: Record<string, Answer> = {
      "POST /v1/sign-in": signIn,
      "POST /v1/sign-in/code": await phone.post("/v1/sign-in/code", { requestId: randomUUID(), signInId: signIn.body.signInId, code: SIGN_IN_CODE }),
      "POST /v1/pair": paired,
      "POST /v1/sessions": started,
      "POST /v1/groups": await phone.post("/v1/groups", { requestId: randomUUID(), name: "Errands" }),
      "GET /v1/status": await phone.get("/v1/status"),
      "GET /v1/sessions": sessions,
      "GET /v1/asks": asks,
      "POST /v1/sessions/:id/asks/:askId/answer": await phone.answer(asks.body.asks[0], { decision: "deny" }),
      "GET /v1/usage": await phone.get("/v1/usage"),
      "GET /v1/start-options": await phone.get("/v1/start-options"),
      "GET /v1/app": await phone.get("/v1/app"),
      "GET /v1/sessions/:id/messages": await phone.get(`/v1/sessions/${SAVED_SESSION_ID}/messages`),
      "GET /v1/sessions/:id/take-over": takeOverCheck,
      "POST /v1/sessions/:id/take-over": takeOver,
      "POST /v1/sessions/:id/take-over/cancel": await phone.post(`${takeOverPath}/cancel`, { requestId: randomUUID() }),
      "POST /v1/sessions/:id/stop": await phone.post(`/v1/sessions/${started.body.sessionId}/stop`),
    };
    expect(Object.keys(answers).sort()).toEqual(Object.keys(api.responses).sort());
    for (const [request, { status, body }] of Object.entries(answers)) {
      expect([request, status, shapeOf(body)]).toEqual([request, 200, shapeOf(api.responses[request])]);
    }
    const refusals = {
      unauthorized: await new Phone(rig, undefined).get("/v1/status"),
      updateNeeded: await phone.get("/v1/status", { "x-overseer-protocol": "0" }),
    };
    for (const [name, { status, body }] of Object.entries(refusals)) {
      expect({ status, body }).toEqual(api.errors[name]);
    }
    const offer = { hostName: "pc.example.ts.net", address: "100.101.102.103", port: 47653, secret: "one-time-secret", expiresAtMs: 1767323345000 };
    expect(pairingLink(offer)).toBe(api.pairingLink);
    expect(api.protocol).toBe(PHONE_PROTOCOL_VERSION);
  });

  it("are live requests the host takes, and name every live event", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const { body } = await phone.startSession();
    const socket = await phone.live();
    api.liveRequests.forEach((request) => socket.send("sessionId" in request ? { ...request, sessionId: body.sessionId } : request));
    await socket.sees("screen");
    expect(socket.ofType("error")).toEqual([]);
    expect(api.liveEvents.map(({ type }) => type).sort()).toEqual([...HOST_MESSAGES].sort());
  });
});
