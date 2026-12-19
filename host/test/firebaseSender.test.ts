import { generateKeyPairSync, verify } from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FirebaseSender } from "../src/firebaseSender";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = {
  project_id: "my-project",
  client_email: "sender@my-project.example.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
};
const PUSH_TOKEN = "the-phone's-address";
const MESSAGE = { data: { kind: "finished" }, lifetimeSeconds: 60 };

let workDir: string;
let google: http.Server;
let requests: { url: string; authorization: string | undefined; body: string }[];
let answers: { status: number; body: object }[];
let logLines: string[];
let nowMs: number;

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-firebase-"));
  [requests, answers, logLines, nowMs] = [[], [], [], 1_767_323_000_000];
  google = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    requests.push({ url: request.url ?? "", authorization: request.headers.authorization, body });
    const accessCount = requests.filter(({ url }) => url === "/token").length;
    const answer = request.url === "/token" ? { status: 200, body: { access_token: `access-${accessCount}`, expires_in: 3600 } } : answers.shift();
    response.writeHead(answer?.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer?.body ?? {}));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  google.closeAllConnections();
  await new Promise((resolve) => google.close(resolve));
  fs.rmSync(workDir, { recursive: true, force: true });
});

function senderWith(key: object | string | undefined): FirebaseSender {
  const keyPath = path.join(workDir, "key.json");
  if (key !== undefined) {
    fs.writeFileSync(keyPath, typeof key === "string" ? key : JSON.stringify(key));
  }
  const origin = `http://127.0.0.1:${(google.address() as net.AddressInfo).port}`;
  return new FirebaseSender({
    keyPath,
    log: (line) => logLines.push(line),
    nowMs: () => nowMs,
    tokenUrl: `${origin}/token`,
    sendUrl: `${origin}/v1`,
    retryDelaysMs: [1, 1],
  });
}

const sends = (): typeof requests => requests.filter(({ url }) => url !== "/token");
const refusal = (status: number, errorCode: string): (typeof answers)[number] => ({ status, body: { error: { status: "X", details: [{ errorCode }] } } });

describe("sending through Firebase", () => {
  it("signs in as Google describes and sends data that the app shows itself", async () => {
    expect(await senderWith(KEY).send(PUSH_TOKEN, MESSAGE)).toBe("sent");
    const form = new URLSearchParams(requests[0].body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, claims, signature] = (form.get("assertion") ?? "").split(".");
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: KEY.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowMs / 1000,
      exp: nowMs / 1000 + 3600,
    });
    expect(requests[1]).toMatchObject({ url: "/v1/projects/my-project/messages:send", authorization: "Bearer access-1" });
    expect(JSON.parse(requests[1].body)).toEqual({ message: { token: PUSH_TOKEN, data: MESSAGE.data, android: { priority: "HIGH", ttl: "60s" } } });
  });

  it("keeps its access until shortly before it ends", async () => {
    const sender = senderWith(KEY);
    await sender.send(PUSH_TOKEN, MESSAGE);
    nowMs += 50 * 60_000;
    await sender.send(PUSH_TOKEN, MESSAGE);
    nowMs += 6 * 60_000;
    await sender.send(PUSH_TOKEN, MESSAGE);
    expect(sends().map(({ authorization }) => authorization)).toEqual(["Bearer access-1", "Bearer access-1", "Bearer access-2"]);
  });

  it("tries again after trouble at Google or a refused access, and not after a refused message", async () => {
    answers = [refusal(503, "UNAVAILABLE"), refusal(401, "UNAUTHENTICATED")];
    expect(await senderWith(KEY).send(PUSH_TOKEN, MESSAGE)).toBe("sent");
    expect(sends().map(({ authorization }) => authorization)).toEqual(["Bearer access-1", "Bearer access-1", "Bearer access-2"]);
    requests = [];
    answers = [refusal(400, "INVALID_ARGUMENT")];
    expect(await senderWith(KEY).send(PUSH_TOKEN, MESSAGE)).toBe("failed");
    expect(sends()).toHaveLength(1);
    answers = [refusal(503, "UNAVAILABLE"), refusal(503, "UNAVAILABLE"), refusal(503, "UNAVAILABLE")];
    expect(await senderWith(KEY).send(PUSH_TOKEN, MESSAGE)).toBe("failed");
    expect(logLines).toEqual(["a notification was not sent: Firebase answered 400", "a notification was not sent: Firebase answered 503"]);
  });

  it("tells a phone that is gone from any other refusal", async () => {
    answers = [refusal(404, "UNREGISTERED"), refusal(404, "NOT_FOUND")];
    const sender = senderWith(KEY);
    expect(await sender.send(PUSH_TOKEN, MESSAGE)).toBe("phoneGone");
    expect(await sender.send(PUSH_TOKEN, MESSAGE)).toBe("failed");
  });

  it("needs a whole key, and never logs any of it", async () => {
    for (const key of [undefined, "not json", {}, { ...KEY, private_key: undefined }, { ...KEY, project_id: "../other" }]) {
      fs.rmSync(path.join(workDir, "key.json"), { force: true });
      const sender = senderWith(key);
      expect([sender.isSetUp(), await sender.send(PUSH_TOKEN, MESSAGE)]).toEqual([false, "failed"]);
    }
    const damaged = senderWith({ ...KEY, private_key: "-----BEGIN PRIVATE KEY-----\nc2VjcmV0\n-----END PRIVATE KEY-----" });
    expect(await damaged.send(PUSH_TOKEN, MESSAGE)).toBe("failed");
    expect(requests).toEqual([]);
    expect(logLines.at(-1)).toBe("a notification was not sent: the Firebase key is damaged");
    expect(logLines.join()).not.toMatch(/c2VjcmV0|address/);
  });
});
