import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_MODELS } from "../../src/claudeModels";
import { ChatMessage, PhoneSession } from "../src/phoneProtocol";
import { CliNote, LiveSocket, Phone, PhoneRig, SIGN_IN_CODE } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const SIZE = { cols: 100, rows: 30 };
let rig: PhoneRig;
let phone: Phone;

function userRecord(text: string): object {
  return { type: "user", timestamp: "2026-01-02T03:04:05.000Z", message: { role: "user", content: text } };
}

function textsOf(messages: ChatMessage[]): string[] {
  return messages.map((message) => ("text" in message ? message.text : ""));
}

function streamedTexts(socket: LiveSocket): string[] {
  return socket.ofType("messages").flatMap(({ messages }) => textsOf(messages));
}

// Polling faster than this runs into the phone's request limit.
async function phoneSees(isDone: () => Promise<boolean>, what: string): Promise<void> {
  await waitUntil(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return isDone();
  }, what);
}

async function sessionOnPhone(sessionId: string): Promise<PhoneSession | undefined> {
  const { body } = await phone.get("/v1/sessions");
  return body.sessions.find((session: PhoneSession) => session.sessionId === sessionId);
}

async function startedNote(sessionId: string): Promise<CliNote> {
  const isStart = ({ args }: CliNote): boolean => args?.includes(sessionId) === true;
  await waitUntil(() => rig.notes().some(isStart), "the CLI to start");
  return rig.notes().filter(isStart).at(-1) as CliNote;
}

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
  await rig.publish({});
});

afterEach(() => rig.stop());

describe("the session list", () => {
  it("keeps a subagent linked until the phone moves it to a named group", async () => {
    const parentSessionId = randomUUID();
    const child = randomUUID();
    const groupId = randomUUID();
    await rig.publish({
      groups: [
        { title: "Work", groupId, sessionIds: [parentSessionId] },
        { title: "Ungrouped", groupId: null, sessionIds: [child] },
      ],
      sessions: [
        { sessionId: parentSessionId, title: "Parent", state: "working", cli: "codex" },
        { sessionId: child, parentSessionId, title: "Child", state: "working", cli: "codex" },
      ],
    });
    expect(await sessionOnPhone(child)).toMatchObject({ sessionId: child, parentSessionId, groupId: null });
    const move = await phone.post(`/v1/sessions/${child}/move`, { requestId: randomUUID(), groupId });
    expect(move.body).toEqual({});
    const moved = await sessionOnPhone(child);
    expect(moved).toMatchObject({ sessionId: child, groupId });
    expect(moved).not.toHaveProperty("parentSessionId");
  });

  it("follows the sidebar's order and groups, and marks what runs outside the host as read-only", async () => {
    const [asleep, elsewhere, home] = [randomUUID(), randomUUID(), randomUUID()];
    rig.writeClaudeTranscript(elsewhere, [userRecord("from a terminal")]);
    const sessionsDir = path.join(rig.home, ".claude", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const sessionFile = { pid: process.pid, sessionId: elsewhere, status: "busy" };
    fs.writeFileSync(path.join(sessionsDir, `${process.pid}.json`), `${JSON.stringify(sessionFile)}\0\0`);
    await rig.publish({
      groups: [
        { title: "Work", sessionIds: [elsewhere, asleep] },
        { title: "Home", sessionIds: [home] },
      ],
      sessions: [
        { sessionId: home, title: "Third", state: "suspended", cli: "codex" },
        { sessionId: asleep, title: "Second", state: "suspended", status: "Blocked", folder: rig.project },
        { sessionId: elsewhere, title: "First", state: "idle", cli: "claude" },
      ],
    });
    const { body } = await phone.get("/v1/sessions");
    const shared = { isHosted: false, groupId: null };
    expect(body.sessions).toEqual([
      { ...shared, sessionId: elsewhere, title: "First", group: "Work", status: null, ai: "claude", folder: null, state: "working" },
      { ...shared, sessionId: asleep, title: "Second", group: "Work", status: "Blocked", ai: "claude", folder: rig.project, state: "suspended" },
      { ...shared, sessionId: home, title: "Third", group: "Home", status: null, ai: "codex", folder: null, state: "suspended" },
    ]);
    expect(textsOf((await phone.get(`/v1/sessions/${elsewhere}/messages`)).body.messages)).toEqual(["from a terminal"]);
    expect((await phone.prompt(elsewhere, "hello")).body.error).toBe("notHosted");
    expect((await phone.post(`/v1/sessions/${elsewhere}/stop`)).body.error).toBe("notHosted");
    expect((await phone.post(`/v1/sessions/${elsewhere}/resume`)).body.error).toBe("alreadyRunning");
    expect((await phone.prompt(asleep, "hello")).body.error).toBe("notRunning");
    const socket = await phone.live();
    socket.send({ type: "attach", sessionId: elsewhere, ...SIZE });
    expect((await socket.sees("error")).code).toBe("notHosted");
  });

  it("is pushed when a session changes, and survives a host restart", async () => {
    const socket = await phone.live();
    expect((await socket.sees("sessions")).sessions).toEqual([]);
    const { body } = await phone.startSession({ name: "Fix it" });
    const isListed = ({ sessions }: { sessions: PhoneSession[] }): boolean => sessions.some(({ sessionId }) => sessionId === body.sessionId);
    expect((await socket.sees("sessions", isListed)).sessions).toMatchObject([{ title: "Fix it", group: null, isHosted: true, folder: rig.project }]);
    const sleeping = { sessionId: randomUUID(), title: "Kept", state: "idle" as const };
    await rig.publish({ groups: [{ title: "Work", sessionIds: [sleeping.sessionId] }], sessions: [sleeping] });
    await rig.stopHost();
    await rig.startHost();
    await waitUntil(async () => (await rig.status()).phoneLink?.kind === "open", "the port to open again");
    expect((await sessionOnPhone(sleeping.sessionId))?.title).toBe("Kept");
  });
});

describe("a session from start to resume", () => {
  it("starts with a name and a prompt, answers, suspends and resumes in the host", async () => {
    const { body } = await phone.startSession({ name: "Fix it", prompt: "first prompt" });
    const start = await startedNote(body.sessionId);
    const hookArgs = ["--settings", path.join(rig.directory, "claude-settings-limits.json")];
    expect(start.args).toEqual([...hookArgs, "--session-id", body.sessionId, "-n", "Fix it", "first prompt"]);
    expect(start.cwd).toBe(rig.project);
    expect((await phone.prompt(body.sessionId, "say hello")).status).toBe(200);
    const readTexts = async (): Promise<string[]> => textsOf((await phone.get(`/v1/sessions/${body.sessionId}/messages`)).body.messages);
    await phoneSees(async () => (await readTexts()).length === 2, "the answer");
    expect(await readTexts()).toEqual(["say hello", "Answer to say hello"]);
    expect((await phone.post(`/v1/sessions/${body.sessionId}/resume`)).body.error).toBe("alreadyRunning");

    const saved = { sessionId: body.sessionId, title: "Fix it", state: "idle" as const, cli: "claude" };
    await rig.publish({ groups: [{ title: "Work", sessionIds: [body.sessionId] }], sessions: [saved] });
    expect((await phone.post(`/v1/sessions/${body.sessionId}/suspend`)).status).toBe(200);
    expect(rig.notes().some(({ submitted }) => submitted === "/exit")).toBe(true);
    expect((await rig.ask({ type: "list" })).sessions).toEqual([]);
    await rig.publish({ groups: [{ title: "Work", sessionIds: [body.sessionId] }], sessions: [{ ...saved, state: "suspended" }] });
    expect((await sessionOnPhone(body.sessionId))?.state).toBe("suspended");

    expect(rig.logLines).toContain(`session ${body.sessionId} ended because a phone asked, exit code 0`);
    const resumes = await Promise.all([1, 2].map(() => phone.post(`/v1/sessions/${body.sessionId}/resume`)));
    expect(resumes.map(({ status }) => status).sort()).toEqual([200, 409]);
    await waitUntil(() => rig.notes().some(({ args }) => args?.includes("--resume")), "the resumed CLI");
    expect(rig.notes().filter(({ args }) => args?.includes("--resume")).map(({ args }) => args)).toEqual([[...hookArgs, "--resume", body.sessionId]]);
    expect((await phone.prompt(body.sessionId, "still there?")).status).toBe(200);
  }, 60_000);

  it("runs a repeated request once", async () => {
    const requestId = randomUUID();
    const starts = await Promise.all([1, 2].map(() => phone.startSession({ requestId })));
    expect(starts[0].body.sessionId).toBe(starts[1].body.sessionId);
    const { sessionId } = starts[0].body;
    const promptId = randomUUID();
    await Promise.all([1, 2].map(() => phone.prompt(sessionId, "only once", promptId)));
    await phone.prompt(sessionId, "only once", promptId);
    await phone.prompt(sessionId, "another");
    await waitUntil(() => rig.notes().some(({ submitted }) => submitted === "another"), "the second prompt");
    expect(rig.notes().filter(({ args }) => args !== undefined)).toHaveLength(1);
    expect(rig.notes().flatMap(({ submitted }) => submitted ?? [])).toEqual(["only once", "another"]);
    expect((await phone.post(`/v1/sessions/${sessionId}/prompt`, { text: "no id" })).status).toBe(400);
  }, 60_000);

  it("sends an emoji, the same words twice, and a long prompt through a real terminal", async () => {
    const { body } = await phone.startSession();
    const long = `${"fix the parser ".repeat(160)}and stop`;
    for (const prompt of ["\u{1f44d}", "yes", "yes", long, long]) {
      expect([prompt.slice(0, 20), (await phone.prompt(body.sessionId, prompt)).status]).toEqual([prompt.slice(0, 20), 200]);
    }
    await waitUntil(() => rig.notes().filter(({ submitted }) => submitted !== undefined).length === 5, "every prompt");
    expect(rig.notes().flatMap(({ submitted }) => submitted ?? [])).toEqual(["\u{1f44d}", "yes", "yes", long, long]);
  }, 60_000);

  it("stops a turn with Escape", async () => {
    const { body } = await phone.startSession();
    await phone.prompt(body.sessionId, "stay busy");
    await phoneSees(async () => (await sessionOnPhone(body.sessionId))?.state === "working", "the turn to start");
    expect((await phone.post(`/v1/sessions/${body.sessionId}/stop`)).status).toBe(200);
    await waitUntil(() => rig.notes().some(({ isStopped }) => isStopped === true), "the Escape key");
    await phoneSees(async () => (await sessionOnPhone(body.sessionId))?.state === "ready", "the finished turn");
  });

  it("ends a session that doesn't answer /exit, without pressing Enter on its question", async () => {
    const { body } = await phone.startSession({ prompt: "ask-permission" });
    await startedNote(body.sessionId);
    expect((await phone.post(`/v1/sessions/${body.sessionId}/suspend`)).status).toBe(200);
    expect((await rig.ask({ type: "list" })).sessions).toEqual([]);
    expect(rig.notes().some(({ typed }) => typed?.includes("\r"))).toBe(false);
  }, 60_000);

  it("follows the session that /clear moves to", async () => {
    const { body } = await phone.startSession();
    const clearedId = randomUUID();
    await phone.prompt(body.sessionId, "before");
    await phone.prompt(body.sessionId, `/clear ${clearedId}`);
    await phoneSees(async () => (await sessionOnPhone(clearedId))?.isHosted === true, "the new session");
    expect((await phone.prompt(clearedId, "after")).status).toBe(200);
    await phoneSees(async () => (await phone.get(`/v1/sessions/${clearedId}/messages`)).body.messages.length === 2, "the new chat");
    const saved = { sessionId: body.sessionId, title: "Old", state: "suspended" as const, cli: "claude" };
    await rig.publish({ groups: [{ title: "Work", sessionIds: [body.sessionId] }], sessions: [saved] });
    expect((await phone.post(`/v1/sessions/${body.sessionId}/resume`)).status).toBe(200);
    expect((await sessionOnPhone(body.sessionId))?.isHosted).toBe(true);
    expect((await sessionOnPhone(clearedId))?.isHosted).toBe(true);
  }, 60_000);

  it("starts Codex and Antigravity with their own prompt arguments, and a slash command stays one", async () => {
    const codex = await phone.startSession({ cli: "codex", prompt: "look at src/app" });
    const agy = await phone.startSession({ cli: "agy", prompt: "hello" });
    const claude = await phone.startSession({ prompt: "/review now" });
    const startOf = (cli: string): CliNote | undefined => rig.notes().find((note) => note.cli === cli && note.args !== undefined);
    await waitUntil(() => ["codex", "agy", "claude"].every((cli) => startOf(cli) !== undefined), "the CLIs to start");
    expect(startOf("codex")?.args?.map((argument) => argument.trim())).toEqual(["look at src/app"]);
    expect(startOf("agy")?.args).toEqual(["-i", "hello"]);
    expect(startOf("claude")?.args?.at(-1)).toBe("/review now");
    expect(await sessionOnPhone(codex.body.sessionId)).toMatchObject({ ai: "codex", title: "GPT", launchId: codex.body.sessionId });
    expect(await sessionOnPhone(agy.body.sessionId)).toMatchObject({ ai: "agy", title: "Antigravity" });
    expect(claude.status).toBe(200);
  });

  it("gives a new Codex session its own id once it has one, and keeps the launch id working", async () => {
    const { body } = await phone.startSession({ cli: "codex" });
    const nowHex = Date.now().toString(16).padStart(12, "0");
    const codexId = `${nowHex.slice(0, 8)}-${nowHex.slice(8)}-7abc-8abc-0123456789ab`;
    const now = new Date();
    const dayParts = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0"));
    const dayDir = path.join(rig.home, ".codex", "sessions", ...dayParts);
    fs.mkdirSync(dayDir, { recursive: true });
    const records = [
      { timestamp: now.toISOString(), type: "session_meta", payload: { id: codexId, cwd: rig.project, originator: "codex_cli" } },
      { timestamp: now.toISOString(), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] } },
    ];
    const socket = await phone.live();
    socket.send({ type: "watchChat", sessionId: body.sessionId, after: "start" });
    fs.writeFileSync(path.join(dayDir, `rollout-x-${codexId}.jsonl`), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    await phoneSees(async () => (await sessionOnPhone(codexId))?.launchId === body.sessionId, "the Codex session's own id");
    await socket.sees("messages");
    expect(streamedTexts(socket)).toEqual(["hi"]);
  });
});

describe("the chat", () => {
  it("is paged backwards and then streamed, and a reconnect loses and repeats nothing", async () => {
    const sessionId = randomUUID();
    const texts = Array.from({ length: 25 }, (_, index) => `message ${index} \u00e9\u4e16`);
    const file = rig.writeClaudeTranscript(sessionId, texts.map(userRecord));
    await rig.publish({ groups: [{ title: "Work", sessionIds: [sessionId] }], sessions: [{ sessionId, title: "Chat", state: "suspended" }] });
    const pages = [(await phone.get(`/v1/sessions/${sessionId}/messages?limit=10`)).body];
    while (pages[0].before !== null) {
      pages.unshift((await phone.get(`/v1/sessions/${sessionId}/messages?limit=10&before=${pages[0].before}`)).body);
    }
    expect(pages.map(({ messages }) => messages.length)).toEqual([5, 10, 10]);
    expect(pages.flatMap(({ messages }) => textsOf(messages))).toEqual(texts);

    const first = await phone.live();
    first.send({ type: "watchChat", sessionId, after: pages[2].after });
    rig.writeClaudeTranscript(sessionId, [userRecord("live 1"), userRecord("live 2")]);
    const halfLine = JSON.stringify(userRecord("live 3"));
    fs.appendFileSync(file, halfLine.slice(0, 20));
    await waitUntil(() => streamedTexts(first).length === 2, "two live messages");
    first.socket.terminate();
    fs.appendFileSync(file, `${halfLine.slice(20)}\n`);
    rig.writeClaudeTranscript(sessionId, [userRecord("live 4")]);

    const second = await phone.live();
    second.send({ type: "watchChat", sessionId, after: first.ofType("messages").at(-1).after });
    await waitUntil(() => streamedTexts(second).length === 2, "the missed messages");
    expect([...streamedTexts(first), ...streamedTexts(second)]).toEqual(["live 1", "live 2", "live 3", "live 4"]);
    const everyId = [...pages, ...first.ofType("messages"), ...second.ofType("messages")].flatMap(({ messages }) => messages.map(({ id }: ChatMessage) => id));
    expect(new Set(everyId).size).toBe(29);

    const replacement = `${file}.new`;
    fs.writeFileSync(replacement, `${JSON.stringify(userRecord("another file"))}\n`);
    fs.renameSync(replacement, file);
    await second.sees("chatReset");
    expect((await phone.get(`/v1/sessions/${sessionId}/messages?before=${pages[2].before}`)).body.error).toBe("chatChanged");
  });

  it("starts empty for a session without a transcript and streams from its first message", async () => {
    const { body } = await phone.startSession();
    const page = (await phone.get(`/v1/sessions/${body.sessionId}/messages`)).body;
    expect(page).toEqual({ messages: [], before: null, after: "start" });
    const socket = await phone.live();
    socket.send({ type: "watchChat", sessionId: body.sessionId, after: page.after });
    await phone.prompt(body.sessionId, "hello");
    await waitUntil(() => streamedTexts(socket).length === 2, "the first messages");
    expect(streamedTexts(socket)).toEqual(["hello", "Answer to hello"]);
  });
});

describe("the raw terminal", () => {
  it("shows the screen, takes keys and sizes, and never lets a phone pass for a VS Code window", async () => {
    const { body } = await phone.startSession();
    await startedNote(body.sessionId);
    const socket = await phone.live();
    socket.send({ type: "input", data: "typed before attaching" });
    socket.send({ type: "attach", sessionId: body.sessionId, ...SIZE });
    await socket.sees("screen");
    socket.send({ type: "input", data: "raw keys" });
    await waitUntil(() => socket.ofType("output").map(({ data }) => data).join("").includes("raw keys"), "the echo");
    socket.send({ type: "resize", cols: 44, rows: 20 });
    await waitUntil(async () => ((await rig.ask({ type: "list" })).sessions ?? [])[0].cols === 44, "the new size");
    expect(((await rig.ask({ type: "list" })).sessions ?? [])[0].clientPids).toEqual([]);
    expect(rig.notes().map(({ typed }) => typed).join("")).not.toContain("before attaching");
    await rig.ask({ type: "end", sessionId: body.sessionId });
    await socket.sees("exit");
  });
});

describe("start options", () => {
  it("offer the recent folders that exist, the installed AIs and the saved commands", async () => {
    await rig.publish({ recentFolders: [rig.project, path.join(rig.workDir, "gone")], sessionCommands: [{ name: "Triage", prompt: "Triage {ticket link}" }] });
    expect((await phone.get("/v1/start-options")).body).toEqual({
      folders: [rig.project],
      projects: [],
      places: [],
      ais: ["claude", "codex", "agy"],
      claudeModels: CLAUDE_MODELS,
      commands: [{ name: "Triage", prompt: "Triage {ticket link}", parameters: ["ticket link"] }],
    });
  });
});

describe("project folders", () => {
  let code: string;

  function makeFolder(...names: string[]): string {
    const folder = path.join(code, ...names);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  beforeEach(async () => {
    code = path.join(rig.workDir, "code");
    makeFolder("Apps", "shop", ".git");
    makeFolder("Apps", "notes");
    makeFolder("tool", ".git");
    makeFolder("tool", "src");
    makeFolder("node_modules", "x", ".git");
    makeFolder(".cache");
    fs.writeFileSync(path.join(code, "readme.txt"), "");
    fs.symlinkSync(rig.project, path.join(code, "link"), "junction");
    await rig.publish({ mainFolders: [code, "\\\\evil\\share", path.join(rig.workDir, "gone")] });
  });

  it("are found as they are now, with their categories", async () => {
    const apps = path.join(code, "Apps");
    const { body } = await phone.get("/v1/start-options");
    expect(body).toMatchObject({ projects: [path.join(apps, "notes"), path.join(apps, "shop"), path.join(code, "tool")], places: [code, apps] });
    const added = makeFolder("brand new");
    expect((await phone.get("/v1/start-options")).body.projects).toContain(added);
  });

  it("can be started in", async () => {
    const folder = path.join(code, "Apps", "shop");
    const { body } = await phone.startSession({ folder });
    expect((await startedNote(body.sessionId)).cwd).toBe(folder);
  });

  it("can be made, once", async () => {
    const newFolder = { place: code, name: "My new app" };
    const { status, body } = await phone.startSession({ folder: undefined, newFolder });
    expect(status).toBe(200);
    expect((await startedNote(body.sessionId)).cwd).toBe(path.join(code, "My new app"));
    expect((await phone.startSession({ folder: undefined, newFolder })).body.error).toBe("folderExists");
  });

  it("are gone again after a failed start, unless something is in them", async () => {
    const newFolder = { place: code, name: "unlucky" };
    const made = path.join(code, "unlucky");
    const startSession = vi.spyOn(rig["host"], "startSession");
    startSession.mockRejectedValueOnce(new Error("no"));
    expect((await phone.startSession({ newFolder })).status).toBe(500);
    expect(fs.existsSync(made)).toBe(false);
    startSession.mockImplementationOnce(async () => {
      fs.writeFileSync(path.join(made, "kept.txt"), "");
      throw new Error("no");
    });
    expect((await phone.startSession({ newFolder })).status).toBe(500);
    expect(fs.readdirSync(made)).toEqual(["kept.txt"]);
  });

  it("are not made outside the offered places or with an odd name", async () => {
    const before = fs.readdirSync(code);
    for (const place of [rig.workDir, path.join(code, "tool"), `${code}\\..`, "\\\\evil\\share", "", null]) {
      expect([place, (await phone.startSession({ newFolder: { place, name: "x" } })).body.error]).toEqual([place, "folderNotOffered"]);
    }
    const oddNames = ["..", ".", "", "a/b", "a\\b", "..\\x", "C:x", "a:stream", "con", "nul.txt", "x ", "x.", " x", "-x", ".git", "a\u0000b", "x".repeat(101), 5, null];
    for (const name of oddNames) {
      expect([name, (await phone.startSession({ newFolder: { place: code, name } })).body.error]).toEqual([name, "badRequest"]);
    }
    for (const newFolder of ["x", [], 1]) {
      expect((await phone.startSession({ newFolder })).body.error).toBe("badRequest");
    }
    expect(fs.readdirSync(code)).toEqual(before);
    expect(rig.notes()).toEqual([]);
  });
});

describe("signing in to Claude", () => {
  const seen = (): string[] => (fs.existsSync(rig.signInLog) ? fs.readFileSync(rig.signInLog, "utf8").trim().split("\n") : []);
  const finish = (from: Phone, signInId: string, code: unknown) => from.post("/v1/sign-in/code", { requestId: randomUUID(), signInId, code });

  it("gives the phone Claude's link and takes the code once", async () => {
    const { status, body } = await phone.post("/v1/sign-in");
    expect([status, body.url]).toEqual([200, "https://claude.ai/oauth/authorize?state=x"]);
    expect((await finish(phone, body.signInId, ` ${SIGN_IN_CODE}\n`)).status).toBe(200);
    expect(seen()).toEqual(["started", SIGN_IN_CODE]);
    expect((await finish(phone, body.signInId, SIGN_IN_CODE)).body.error).toBe("signInFailed");
  });

  it("passes on nothing that isn't a code, and the same link still works after it", async () => {
    const { body } = await phone.post("/v1/sign-in");
    for (const code of ["", "half", "a#b\nsecond line", "a#b; calc", "a b#c", "a#b#c", "\u0003#x", `${"x".repeat(2001)}#y`, 5, null]) {
      expect([code, (await finish(phone, body.signInId, code)).body.error]).toEqual([code, "codeIncomplete"]);
    }
    expect(seen()).toEqual(["started"]);
    expect((await finish(phone, body.signInId, SIGN_IN_CODE)).status).toBe(200);
  });

  it("needs a new link after a wrong code, and never logs a code", async () => {
    const { body } = await phone.post("/v1/sign-in");
    expect((await finish(phone, body.signInId, "wrong-code#state")).body.error).toBe("signInFailed");
    expect((await finish(phone, body.signInId, SIGN_IN_CODE)).body.error).toBe("signInFailed");
    expect(rig.logLines.join("\n")).not.toContain("-code#");
  });

  it("belongs to the phone that asked, and a new one ends it", async () => {
    const other = await rig.pair("Other");
    const { body } = await phone.post("/v1/sign-in");
    expect((await finish(other, body.signInId, SIGN_IN_CODE)).body.error).toBe("signInFailed");
    const newer = await phone.post("/v1/sign-in");
    expect((await finish(phone, body.signInId, SIGN_IN_CODE)).body.error).toBe("signInFailed");
    expect(seen()).toEqual(["started", "started"]);
    expect((await finish(phone, newer.body.signInId, SIGN_IN_CODE)).status).toBe(200);
  });
});

describe("protocol versions", () => {
  it("say which side must update, and a mismatch doesn't use up a pairing code", async () => {
    const old = await phone.get("/v1/sessions", { "x-overseer-protocol": "0" });
    expect([old.status, old.body.error, old.body.update]).toEqual([426, "updateNeeded", "phone"]);
    expect((await phone.get("/v1/sessions", { "x-overseer-protocol": undefined })).body.update).toBe("phone");
    expect((await phone.get("/v1/sessions", { "x-overseer-protocol": "99" })).body.update).toBe("computer");
    await expect(phone.live({ "x-overseer-protocol": "99" })).rejects.toThrow("refused 426");
    const { secret } = await rig.offer();
    const newPhone = new Phone(rig, undefined);
    expect((await newPhone.post("/v1/pair", { secret, phoneName: "New" }, { "x-overseer-protocol": "99" })).status).toBe(426);
    expect((await newPhone.post("/v1/pair", { secret, phoneName: "New" })).status).toBe(200);
  });
});

describe("turning the switch off", () => {
  it("drops a prompt that is still being typed", async () => {
    const { body } = await phone.startSession();
    await startedNote(body.sessionId);
    const lostAnswer = phone.prompt(body.sessionId, "too late").catch(() => undefined);
    await waitUntil(() => rig.notes().some(({ typed }) => typed !== undefined), "the first key");
    await rig.ask({ type: "drain" });
    await lostAnswer;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(rig.notes().flatMap(({ submitted }) => submitted ?? [])).toEqual([]);
  });

  it("cuts phones off at once and closes the port, while a session keeps running, and on again needs no new pairing", async () => {
    const { body } = await phone.startSession();
    const socket = await phone.live();
    await rig.ask({ type: "drain" });
    await waitUntil(() => socket.closeCode !== undefined, "the phone's connection to close");
    await waitUntil(() => phone.get("/v1/status").then(() => false, () => true), "the port to close");
    await expect(rig.offer()).rejects.toThrow("Overseer Mobile is off");
    expect((await rig.ask({ type: "list" })).sessions).toMatchObject([{ sessionId: body.sessionId }]);
    await rig.ask({ type: "cancelDrain" });
    await waitUntil(async () => (await rig.status()).phoneLink?.kind === "open", "the port to open again");
    expect((await phone.get("/v1/status")).status).toBe(200);
  });
});
