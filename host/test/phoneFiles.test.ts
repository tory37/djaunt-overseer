import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMessage } from "../src/phoneProtocol";
import { PhoneSessions } from "../src/phoneSessions";
import { Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const MAX_SENT_FILE_BYTES = 16 * 1024 * 1024;
const IMAGE_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a]);
let rig: PhoneRig;
let phone: Phone;
let sessionId: string;
let elsewhere: string;

function assistantRecord(content: object[]): object {
  return { type: "assistant", timestamp: "2026-01-02T03:04:05.000Z", message: { role: "assistant", content } };
}

function writeFile(file: string, content: string | Buffer = "x"): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function fileRoute(filePath: string): string {
  return `/v1/sessions/${sessionId}/file?path=${encodeURIComponent(filePath)}`;
}

function filesRoute(dir?: string): string {
  return `/v1/sessions/${sessionId}/files${dir === undefined ? "" : `?dir=${encodeURIComponent(dir)}`}`;
}

function modifiedAtMsOf(file: string): number {
  return Math.floor(fs.statSync(file).mtimeMs);
}

async function readPage(): Promise<ChatMessage[]> {
  return (await phone.get(`/v1/sessions/${sessionId}/messages`)).body.messages;
}

beforeEach(async () => {
  rig = await PhoneRig.start({ maxSentFileBytes: MAX_SENT_FILE_BYTES });
  phone = await rig.pair();
  sessionId = randomUUID();
  elsewhere = path.join(rig.workDir, "elsewhere");
  await rig.publish({ groups: [{ title: "Work", sessionIds: [sessionId] }], sessions: [{ sessionId, title: "Files", state: "suspended", folder: rig.project }] });
});

afterEach(() => rig.stop());

describe("files in the chat", () => {
  it("are named in a page and in the live chat alike", async () => {
    const shot = writeFile(path.join(elsewhere, "frames", "variant_1.png"), IMAGE_BYTES);
    writeFile(path.join(elsewhere, "frames", "variant_2.png"), IMAGE_BYTES);
    writeFile(path.join(rig.project, "notes.md"), "# notes");
    rig.writeClaudeTranscript(sessionId, [
      assistantRecord([{ type: "tool_use", id: "call-1", name: "Read", input: { file_path: shot } }]),
      assistantRecord([{ type: "text", text: "See notes.md and gone.png" }]),
    ]);
    const page = (await phone.get(`/v1/sessions/${sessionId}/messages`)).body;
    expect(page.messages[0].files).toEqual([{ path: shot, name: "variant_1.png", kind: "image", sizeBytes: IMAGE_BYTES.length, modifiedAtMs: modifiedAtMsOf(shot) }]);
    expect(page.messages[1].files).toEqual([{ path: path.join(rig.project, "notes.md"), name: "notes.md", kind: "text", sizeBytes: 7, modifiedAtMs: modifiedAtMsOf(path.join(rig.project, "notes.md")) }]);

    const socket = await phone.live();
    socket.send({ type: "watchChat", sessionId, after: page.after });
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: "Made **variant_2.png** too." }])]);
    const { messages } = await socket.sees("messages");
    const second = path.join(elsewhere, "frames", "variant_2.png");
    expect(messages[0].files).toEqual([{ path: second, name: "variant_2.png", kind: "image", sizeBytes: IMAGE_BYTES.length, modifiedAtMs: modifiedAtMsOf(second) }]);
  });

  it("know the folders named before a saved cursor, after a host restart", async () => {
    const first = writeFile(path.join(elsewhere, "frames", "v1.png"), IMAGE_BYTES);
    writeFile(path.join(elsewhere, "frames", "v2.png"), IMAGE_BYTES);
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: `Saved ${first}` }])]);
    const { after } = (await phone.get(`/v1/sessions/${sessionId}/messages`)).body;
    await rig.stopHost();
    await rig.startHost();
    await waitUntil(async () => (await rig.status()).phoneLink?.kind === "open", "the port to open again");
    const socket = await phone.live();
    socket.send({ type: "watchChat", sessionId, after });
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: "and v2.png" }])]);
    const { messages } = await socket.sees("messages");
    expect(messages[0].files).toMatchObject([{ path: path.join(elsewhere, "frames", "v2.png") }]);
  });

  it("share one session's files between two first reads", async () => {
    const { sessions } = rig.phones as unknown as { sessions: PhoneSessions };
    const [one, other] = await Promise.all([sessions.filesOf(sessionId), sessions.filesOf(sessionId)]);
    expect(one).toBe(other);
  });

  it("name a file that was made between two live messages", async () => {
    const page = (await phone.get(`/v1/sessions/${sessionId}/messages`)).body;
    const socket = await phone.live();
    socket.send({ type: "watchChat", sessionId, after: page.after });
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: "Making later.png" }])]);
    await socket.sees("messages");
    writeFile(path.join(rig.project, "later.png"), IMAGE_BYTES);
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: "Made later.png" }])]);
    await waitUntil(() => socket.ofType("messages").length === 2, "the second message");
    const [first, second] = socket.ofType("messages").map(({ messages }) => messages[0]);
    expect(first).not.toHaveProperty("files");
    expect(second.files).toMatchObject([{ name: "later.png", sizeBytes: IMAGE_BYTES.length }]);
  });
});

describe("the file route", () => {
  it("sends a file the chat named, with its exact bytes, and never renders it", async () => {
    const shot = writeFile(path.join(elsewhere, "shot.png"), IMAGE_BYTES);
    expect((await phone.get(fileRoute(shot))).body.error).toBe("notFound");
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: `Saved \`${shot}\`` }])]);
    expect((await readPage())[0]).toHaveProperty("files");
    const download = await phone.getBytes(fileRoute(shot));
    expect(download.status).toBe(200);
    expect(download.bytes.equals(IMAGE_BYTES)).toBe(true);
    expect(download.headers).toMatchObject({
      "content-type": "image/png",
      "content-length": String(IMAGE_BYTES.length),
      "content-disposition": "attachment",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-file-modified-ms": String(modifiedAtMsOf(shot)),
    });
    const notes = writeFile(path.join(rig.project, "docs", "notes.md"), "# notes");
    const notesDownload = await phone.getBytes(fileRoute(notes));
    expect([notesDownload.headers["content-type"], notesDownload.bytes.toString("utf8")]).toEqual(["text/markdown; charset=utf-8", "# notes"]);
  });

  it.each(["voice note.mp3", "export.custom"])("downloads %s from an agent message without a preview", async (name) => {
    const bytes = Buffer.from([0x49, 0x44, 0x33, 0x00, 0xff]);
    const saved = writeFile(path.join(elsewhere, name), bytes);
    rig.writeClaudeTranscript(sessionId, [assistantRecord([{ type: "text", text: "Saved `" + saved + "`" }])]);
    expect((await readPage())[0]).toMatchObject({ files: [{ name, kind: "other", sizeBytes: bytes.length }] });
    const download = await phone.getBytes(fileRoute(saved));
    expect(download.status).toBe(200);
    expect(download.headers["content-disposition"]).toBe("attachment");
    expect(download.bytes.equals(bytes)).toBe(true);
  });

  it("refuses what the phone may not read, and a file over the limit", async () => {
    const unnamed = writeFile(path.join(elsewhere, "other.png"));
    writeFile(path.join(elsewhere, "linked.txt"), "outside");
    fs.symlinkSync(elsewhere, path.join(rig.project, "link"), "junction");
    const refused = [
      `${rig.project}${path.sep}..${path.sep}elsewhere${path.sep}other.png`,
      unnamed,
      path.join(rig.project, "link", "linked.txt"),
      writeFile(path.join(rig.project, ".env"), "KEY=1"),
      writeFile(path.join(rig.project, "keys", "server.pem")),
      path.join(rig.project, "keys"),
      path.join(rig.project, "missing.txt"),
      path.join(rig.directory, "phones.json"),
      "notes.md",
    ];
    for (const filePath of refused) {
      const answer = await phone.get(fileRoute(filePath));
      expect([filePath, answer.status, answer.body.error]).toEqual([filePath, 404, "notFound"]);
    }
    const large = writeFile(path.join(rig.project, "large.bin"), Buffer.alloc(MAX_SENT_FILE_BYTES + 1));
    expect((await phone.get(fileRoute(large))).body.error).toBe("tooLarge");
    expect((await phone.get(`/v1/sessions/${sessionId}/file`)).body.error).toBe("badRequest");
  });

  it("refuses a stream, a trailing dot or space and a short name of a refused file", async () => {
    const plain = writeFile(path.join(rig.project, "plain.txt"), "plain");
    writeFile(path.join(rig.project, ".env"), "KEY=1");
    writeFile(path.join(rig.project, "server.pem"));
    expect((await phone.get(fileRoute(plain))).status).toBe(200);
    const tricks = [`${plain}::$DATA`, `${path.join(rig.project, ".env")}::$DATA`, `${path.join(rig.project, "server.pem")}::$DATA`];
    const aliases = [".env.", ".env ", "ENV~1"].map((name) => `${rig.project}${path.sep}${name}`);
    for (const filePath of [...tricks, ...aliases]) {
      const answer = await phone.get(fileRoute(filePath));
      expect([filePath, answer.status, answer.body.error]).toEqual([filePath, 404, "notFound"]);
    }
    expect((await phone.get(filesRoute(`${rig.project}::$INDEX_ALLOCATION`))).body.error).toBe("notFound");
  });

  it("closes the file when the phone goes away in the middle of it", async () => {
    const large = writeFile(path.join(rig.project, "large.bin"), Buffer.alloc(8 * 1024 * 1024, 7));
    const openSpy = vi.spyOn(fs.promises, "open");
    try {
      await phone.hangUpDuringDownload(fileRoute(large));
      const handle = await openSpy.mock.results.find((_, index) => String(openSpy.mock.calls[index][0]) === fs.realpathSync.native(large))?.value;
      expect(handle).toBeDefined();
      await waitUntil(() => handle.fd === -1, "the file to close");
    } finally {
      openSpy.mockRestore();
    }
  });
});

describe("the folder route", () => {
  it("lists the session's folder and the folders in it, and nothing outside", async () => {
    ["src", ".git"].forEach((name) => fs.mkdirSync(path.join(rig.project, name)));
    writeFile(path.join(rig.project, "src", "main.ts"), "let a = 1;");
    writeFile(path.join(rig.project, "README.md"), "# app");
    writeFile(path.join(rig.project, ".env"), "KEY=1");
    const top = (await phone.get(filesRoute())).body;
    expect(top).toMatchObject({ folder: rig.project, dir: rig.project, parent: null, isCut: false });
    expect(top.entries.map(({ name }: { name: string }) => name)).toEqual([".git", "src", "README.md"]);
    const inner = (await phone.get(filesRoute(path.join(rig.project, "src")))).body;
    expect(inner).toMatchObject({ parent: rig.project, entries: [{ name: "main.ts", path: path.join(rig.project, "src", "main.ts"), isFolder: false, sizeBytes: 10, kind: "text" }] });
    expect((await phone.get(filesRoute(rig.workDir))).body.error).toBe("notFound");
    fs.rmSync(rig.project, { recursive: true });
    expect((await phone.get(filesRoute())).body.error).toBe("folderMissing");
  });
});
