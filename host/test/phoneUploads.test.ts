import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, safeFileName } from "../src/phoneUploads";
import { Answer, HOST_NAME, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const DAY_MS = 24 * 60 * 60_000;
let rig: PhoneRig;
let phone: Phone;

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
});

afterEach(() => rig.stop());

const uploadsFolder = (): string => path.join(rig.directory, "uploads");
const uploadFolders = (): string[] => (fs.existsSync(uploadsFolder()) ? fs.readdirSync(uploadsFolder()) : []);

function upload(name: string, content: string, headers: Record<string, string | undefined> = {}): Promise<Answer> {
  return phone.send("POST", `/v1/files?name=${encodeURIComponent(name)}`, content, { "content-type": "application/octet-stream", ...headers });
}

// Sends the headers and a first piece, and leaves the rest to the test.
function beginUpload(): http.ClientRequest {
  const request = http.request({
    host: "127.0.0.1",
    port: rig.port,
    method: "POST",
    path: "/v1/files?name=part.bin",
    agent: false,
    headers: {
      host: `${HOST_NAME}:${rig.port}`,
      "x-overseer-protocol": "1",
      authorization: `Bearer ${phone.token}`,
      "content-type": "application/octet-stream",
    },
  });
  request.on("error", () => undefined);
  request.write("the first piece");
  return request;
}

describe("a file from the phone", () => {
  it("is saved under its name, and the same name again doesn't replace it", async () => {
    const first = await upload("google-services.json", '{"one": 1}');
    const second = await upload("google-services.json", '{"two": 2}');
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(path.basename(first.body.path)).toBe("google-services.json");
    expect(fs.readFileSync(first.body.path, "utf8")).toBe('{"one": 1}');
    expect(fs.readFileSync(second.body.path, "utf8")).toBe('{"two": 2}');
    expect(path.dirname(path.dirname(first.body.path))).toBe(uploadsFolder());
  });

  it("keeps every byte of a large file", async () => {
    const content = "0123456789abcdef".repeat(512 * 1024);
    const { body } = await upload("large.bin", content);
    expect(fs.readFileSync(body.path, "utf8") === content).toBe(true);
  });

  it("can be empty", async () => {
    const { status, body } = await upload("empty.txt", "");
    expect([status, fs.statSync(body.path).size]).toEqual([200, 0]);
  });

  it("stays in its own folder, whatever its name is", async () => {
    for (const name of ["..\\..\\evil.js", "../../evil.js", "C:\\Windows\\evil.js", "..", "", "a:stream", "\u0000"]) {
      const { status, body } = await upload(name, "x");
      expect([name, status]).toEqual([name, 200]);
      expect(path.dirname(path.dirname(body.path))).toBe(uploadsFolder());
      expect(fs.readFileSync(body.path, "utf8")).toBe("x");
    }
    expect(fs.readdirSync(rig.directory).some((name) => name.includes("evil"))).toBe(false);
  });

  it("needs a name and a binary body", async () => {
    expect((await phone.send("POST", "/v1/files", "x", { "content-type": "application/octet-stream" })).status).toBe(400);
    expect((await upload("a.txt", "x", { "content-type": "application/json" })).status).toBe(400);
    expect(uploadFolders()).toEqual([]);
  });

  it("is refused when it says that it is too large", async () => {
    const request = beginUploadOfSize(MAX_UPLOAD_BYTES + 1);
    expect(await statusOf(request)).toBe(413);
    expect(uploadFolders()).toEqual([]);
  });

  it("leaves nothing behind when it turns out too large", async () => {
    const request = beginUpload();
    await waitUntil(() => uploadFolders().length === 1, "the upload to start");
    const piece = Buffer.alloc(1024 * 1024);
    for (let sent = 0; sent <= MAX_UPLOAD_BYTES && !request.destroyed; sent += piece.length) {
      await new Promise((resolve) => request.write(piece, resolve));
    }
    await waitUntil(() => uploadFolders().length === 0, "the file to go");
    request.destroy();
  });

  it("leaves nothing behind when the phone goes away", async () => {
    const request = beginUpload();
    await waitUntil(() => uploadFolders().length === 1, "the upload to start");
    request.destroy();
    await waitUntil(() => uploadFolders().length === 0, "the part to go");
    expect((await phone.get("/v1/status")).status).toBe(200);
  });

  it("ends when the phone is revoked", async () => {
    beginUpload();
    await waitUntil(() => uploadFolders().length === 1, "the upload to start");
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    await waitUntil(() => uploadFolders().length === 0, "the part to go");
  });

  it("is removed after 30 days", async () => {
    const { body } = await upload("old.txt", "old");
    rig.clockOffsetMs = 29 * DAY_MS;
    await upload("newer.txt", "newer");
    expect(fs.existsSync(body.path)).toBe(true);
    rig.clockOffsetMs = 31 * DAY_MS;
    await upload("newest.txt", "newest");
    expect(fs.existsSync(body.path)).toBe(false);
  });
});

describe("the saved name", () => {
  it("keeps a usual name as it is", () => {
    for (const name of ["google-services.json", "Résumé (1).pdf", "写真.png", ".env", "no extension"]) {
      expect(safeFileName(name)).toBe(name);
    }
  });

  it("has nothing that Windows refuses, that hides text, or that could end the quote in a prompt", () => {
    expect(safeFileName("a`b'c\"d.txt")).toBe("a_b_c_d.txt");
    expect(safeFileName("line\nbreak.txt")).toBe("line_break.txt");
    expect(safeFileName("photo\u202Egnp.exe")).toBe("photo_gnp.exe");
    expect(safeFileName("con.txt")).toBe("_con.txt");
    expect(safeFileName("dots... ")).toBe("dots");
    expect(safeFileName("...")).toBe("file");
  });

  it("is shortened before its extension", () => {
    const name = safeFileName(`${"x".repeat(300)}.json`);
    expect(name).toHaveLength(100);
    expect(name.endsWith("x.json")).toBe(true);
  });
});

function beginUploadOfSize(sizeBytes: number): http.ClientRequest {
  const headers = {
    host: `${HOST_NAME}:${rig.port}`,
    "x-overseer-protocol": "1",
    authorization: `Bearer ${phone.token}`,
    "content-type": "application/octet-stream",
    "content-length": String(sizeBytes),
  };
  const request = http.request({ host: "127.0.0.1", port: rig.port, method: "POST", path: "/v1/files?name=big.bin", agent: false, headers });
  request.on("error", () => undefined);
  request.flushHeaders();
  return request;
}

function statusOf(request: http.ClientRequest): Promise<number | undefined> {
  return new Promise((resolve) =>
    request.on("response", (response) => {
      response.resume();
      resolve(response.statusCode);
    }),
  );
}
