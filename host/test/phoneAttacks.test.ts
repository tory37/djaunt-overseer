import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADDRESS, HOST_NAME, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const SESSION_ID = "0a1b2c3d-0a1b-4a1b-8a1b-0a1b2c3d4e5f";
const BIG_TEXT = "x".repeat(2 * 1024 * 1024);
let rig: PhoneRig;

function canConnect(address: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port, timeout: 1_000 });
    const finish = (isConnected: boolean): void => {
      socket.destroy();
      resolve(isConnected);
    };
    socket.on("connect", () => finish(true));
    socket.on("error", () => finish(false));
    socket.on("timeout", () => finish(false));
  });
}

beforeEach(async () => {
  rig = await PhoneRig.start();
});

afterEach(() => rig.stop());

describe("a phone that is removed while its file can't be written", () => {
  it("is cut off at once, and the removal is saved later", async () => {
    const phone = await rig.pair();
    const other = await rig.pair("Other");
    const live = await phone.live();
    const blocker = path.join(rig.directory, "phones.json.tmp");
    fs.mkdirSync(blocker);
    await expect(rig.ask({ type: "revokePhone", phoneId: phone.phoneId })).rejects.toThrow(/cut off/);
    await waitUntil(() => live.closeCode !== undefined, "the phone to be cut off");
    expect((await phone.get("/v1/sessions")).status).toBe(401);
    expect((await other.get("/v1/sessions")).status).toBe(200);
    fs.rmdirSync(blocker);
    const savedPhones = (): string => fs.readFileSync(path.join(rig.directory, "phones.json"), "utf8");
    await waitUntil(() => !savedPhones().includes(phone.phoneId), "the removal to be saved");
    expect(savedPhones()).toContain(other.phoneId);
  });
});

describe("tokens", () => {
  it("are needed on every route and on the live socket", async () => {
    await rig.pair();
    const routes = [
      ["GET", "/v1/status"],
      ["GET", "/v1/sessions"],
      ["GET", "/v1/asks"],
      ["POST", `/v1/sessions/${SESSION_ID}/asks/an-ask/answer`],
      ["GET", "/v1/start-options"],
      ["POST", "/v1/sign-in"],
      ["POST", "/v1/sign-in/code"],
      ["POST", "/v1/sign-in/cancel"],
      ["POST", "/v1/files?name=a.txt"],
      ["POST", "/v1/notifications"],
      ["POST", "/v1/notifications/test"],
      ["GET", "/v1/app"],
      ["GET", "/v1/app/apk"],
      ["POST", "/v1/sessions"],
      ["GET", `/v1/sessions/${SESSION_ID}/messages`],
      ["POST", `/v1/sessions/${SESSION_ID}/prompt`],
      ["POST", `/v1/sessions/${SESSION_ID}/stop`],
      ["POST", `/v1/sessions/${SESSION_ID}/suspend`],
      ["POST", `/v1/sessions/${SESSION_ID}/resume`],
      ["GET", "/v1/no-such-route"],
      ["GET", "/v1/status?token=anything"],
    ];
    const stranger = new Phone(rig, undefined);
    for (const [method, route] of routes) {
      const { status } = await stranger.send(method, route, method === "POST" ? "{}" : undefined);
      expect([route, status]).toEqual([route, 401]);
    }
    await expect(stranger.live()).rejects.toThrow("refused 401");
  });

  it("are refused when wrong, cut short or mixed with another phone's", async () => {
    const phone = await rig.pair("One");
    const other = await rig.pair("Two");
    const otherSecret = (other.token ?? "").split(".")[1];
    const wrongTokens = [
      "",
      "x",
      phone.phoneId,
      `${phone.phoneId}.`,
      `${phone.phoneId}.${otherSecret}`,
      (phone.token ?? "").slice(0, -1),
      `${phone.token}a`,
      "__proto__.x",
    ];
    for (const token of wrongTokens) {
      expect([token, (await new Phone(rig, token).get("/v1/status")).status]).toEqual([token, 401]);
    }
    expect((await phone.get("/v1/status")).status).toBe(200);
  });

  it("stop working when revoked, also after a restart, and the phone's open connections drop at once", async () => {
    const phone = await rig.pair("One");
    const other = await rig.pair("Two");
    const socket = await phone.live();
    const otherSocket = await other.live();
    expect((await rig.status()).phones).toMatchObject([{ name: "One", isConnected: true }, { name: "Two", isConnected: true }]);
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    await waitUntil(() => socket.closeCode !== undefined, "the revoked phone's socket to close");
    expect((await phone.get("/v1/status")).status).toBe(401);
    await expect(phone.live()).rejects.toThrow("refused 401");
    expect((await other.get("/v1/status")).status).toBe(200);
    expect(otherSocket.closeCode).toBeUndefined();

    await rig.stopHost();
    await rig.startHost();
    await waitUntil(async () => (await rig.status()).phoneLink?.kind === "open", "the port to open again");
    expect((await phone.get("/v1/status")).status).toBe(401);
    expect((await other.get("/v1/status")).status).toBe(200);
  });

  it("are stored only as a hash, and no token, pairing secret or chat text is logged", async () => {
    const { secret } = await rig.offer();
    const { body } = await new Phone(rig, undefined).post("/v1/pair", { secret, phoneName: "Pixel" });
    const phone = new Phone(rig, body.token);
    await rig.publish({});
    await phone.startSession({ prompt: "private words" });
    await phone.send("POST", "/v1/sessions", '{"text": private words');
    const tokenSecret = body.token.split(".")[1];
    const saved = fs.readFileSync(path.join(rig.directory, "phones.json"), "utf8");
    expect(saved).toContain("tokenHash");
    for (const text of [saved, rig.logLines.join("\n")]) {
      expect(text).not.toContain(tokenSecret);
      expect(text).not.toContain(secret);
      expect(text).not.toContain("private words");
    }
  });

  it("can't be guessed at speed, and guessing never locks out a paired phone", async () => {
    const phone = await rig.pair();
    const guessers = Array.from({ length: 60 }, (_, guess) => new Phone(rig, `${phone.phoneId}.guess${guess}`));
    const statuses = await Promise.all(guessers.map((guesser) => guesser.get("/v1/status").then(({ status }) => status, () => 429)));
    expect(new Set(statuses)).toEqual(new Set([401, 429]));
    expect((await phone.get("/v1/status")).status).toBe(200);
  });
});

describe("a pairing code", () => {
  const redeem = async (secret: string): Promise<number> => {
    return (await new Phone(rig, undefined).post("/v1/pair", { secret, phoneName: "Pixel" })).status;
  };

  it("works once, even when used twice at the same moment", async () => {
    const { secret } = await rig.offer();
    const statuses = await Promise.all([redeem(secret), redeem(secret)]);
    expect(statuses.sort()).toEqual([200, 403]);
    expect(await redeem(secret)).toBe(403);
    expect((await rig.status()).phones).toHaveLength(1);
  });

  it("expires, is replaced by a newer one, and can be withdrawn", async () => {
    await rig.pair();
    const expired = await rig.offer();
    expect(expired.expiresAtMs - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    rig.clockOffsetMs = expired.expiresAtMs - Date.now() + 1;
    expect(await redeem(expired.secret)).toBe(403);
    const replaced = await rig.offer();
    const withdrawn = await rig.offer();
    expect(await redeem(replaced.secret)).toBe(403);
    await rig.ask({ type: "withdrawPairing" });
    expect(await redeem(withdrawn.secret)).toBe(403);
  });

  it("can't be blocked by wrong guesses, which are slowed down and never hold up a right code or a paired phone", async () => {
    const phone = await rig.pair();
    const { secret } = await rig.offer();
    const statuses: number[] = [];
    for (let guess = 0; guess < 60; guess++) {
      statuses.push(await redeem(`wrong${guess}`));
    }
    expect(new Set(statuses)).toEqual(new Set([403, 429]));
    expect((await phone.get("/v1/status")).status).toBe(200);
    expect(await redeem(secret)).toBe(200);
  });

  it("is never given out by the phone API, and nothing pairs without one", async () => {
    const phone = await rig.pair();
    expect((await phone.post("/v1/pair", {})).status).toBe(400);
    expect(await redeem("")).toBe(403);
    expect(await redeem("undefined")).toBe(403);
    expect((await rig.status()).phones).toHaveLength(1);
  });
});

describe("browsers and other origins", () => {
  it("are refused even with a valid token", async () => {
    const phone = await rig.pair();
    const ownOrigin = `http://${HOST_NAME}:${rig.port}`;
    for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { origin: ownOrigin }, { "sec-fetch-site": "same-origin" }]) {
      expect((await phone.get("/v1/status", headers)).body.error).toBe("browserBlocked");
      await expect(phone.live(headers)).rejects.toThrow("refused 403");
    }
    const preflight = await phone.send("OPTIONS", "/v1/sessions", undefined, { origin: "https://evil.example" });
    expect(preflight.status).toBe(403);
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("can't reach the host through a name that isn't this computer's on Tailscale", async () => {
    const phone = await rig.pair();
    for (const host of ["evil.example", `evil.example:${rig.port}`, `127.0.0.1:${rig.port}`, `localhost:${rig.port}`, `${HOST_NAME}:1`]) {
      expect([host, (await phone.get("/v1/status", { host })).status]).toEqual([host, 403]);
    }
    expect((await phone.get("/v1/status", { host: `${ADDRESS}:${rig.port}` })).status).toBe(200);
  });
});

describe("oversized and malformed input", () => {
  it("is refused without harm", async () => {
    const phone = await rig.pair();
    const oversized = phone.send("POST", `/v1/sessions/${SESSION_ID}/prompt`, JSON.stringify({ text: BIG_TEXT, requestId: "r" }));
    expect(await oversized.then(({ status }) => status, () => 413)).toBe(413);
    for (const content of ["", "{", "[]", "null", '"text"']) {
      expect([content, (await phone.send("POST", "/v1/sessions", content)).status]).toEqual([content, 400]);
    }
    expect((await phone.send("POST", "/v1/sessions", "{}", { "content-type": "text/plain" })).status).toBe(400);
    const longHeader = phone.get("/v1/status", { "x-filler": "x".repeat(64 * 1024) });
    expect(await longHeader.then(({ status }) => status, () => 431)).toBe(431);
    expect((await phone.get("/v1/status")).status).toBe(200);
  });

  it("closes a live socket that sends too much or floods, and answers garbage with an error", async () => {
    const phone = await rig.pair();
    const oversized = await phone.live();
    oversized.send(BIG_TEXT);
    await waitUntil(() => oversized.closeCode !== undefined, "the oversized socket to close");
    const garbage = await phone.live();
    garbage.send("not json");
    garbage.send({ type: "attach", sessionId: "../../x", cols: 80, rows: 24 });
    garbage.send({ type: "resize", cols: 1e9, rows: 24 });
    await waitUntil(() => garbage.ofType("error").length === 3, "three errors");
    expect(garbage.ofType("error").map(({ code }) => code)).toEqual(["badRequest", "badRequest", "badRequest"]);
    const flood = await phone.live();
    for (let message = 0; message < 3_000; message++) {
      flood.send({ type: "detach" });
    }
    await waitUntil(() => flood.closeCode !== undefined, "the flooding socket to close");
    expect((await phone.get("/v1/status")).status).toBe(200);
  });

  it("limits one phone's request rate and its number of live sockets", async () => {
    const phone = await rig.pair();
    const sockets = await Promise.allSettled(Array.from({ length: 12 }, () => phone.live()));
    expect(sockets.some(({ status }) => status === "rejected")).toBe(true);
    const statuses = await Promise.all(Array.from({ length: 200 }, () => phone.get("/v1/status").then(({ status }) => status, () => 0)));
    expect(statuses).toContain(429);
  });

  it("answers an unreadable path without writing to the log", async () => {
    const phone = await rig.pair();
    const logBefore = [...rig.logLines];
    const stranger = new Phone(rig, undefined);
    for (const requestPath of ["//", "//?", "///", "http://[", "//:0"]) {
      expect([requestPath, (await stranger.get(requestPath)).body.error]).toEqual([requestPath, "badRequest"]);
      expect((await phone.get(requestPath)).body.error).toBe("badRequest");
    }
    expect(rig.logLines).toEqual(logBefore);
  });

  it("frees a refused live connection whose client never closes, so a paired phone still gets in", async () => {
    const phone = await rig.pair();
    const strangers = Array.from({ length: 140 }, () => {
      const socket = net.connect({ host: "127.0.0.1", port: rig.localPort(), allowHalfOpen: true });
      const request = ["GET /v1/live HTTP/1.1", `Host: ${HOST_NAME}:${rig.port}`, "Connection: Upgrade", "Upgrade: websocket", "", ""];
      socket.on("error", () => undefined).on("connect", () => socket.write(request.join("\r\n")));
      return socket.resume();
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const live = await phone.live();
      await live.sees("sessions");
      const httpServer = (rig.phones as unknown as { server: { server: http.Server } }).server.server;
      const connectionCount = (): Promise<number> => new Promise((resolve) => httpServer.getConnections((_error, count) => resolve(count)));
      expect(await connectionCount()).toBe(1);
      live.socket.close();
      await waitUntil(async () => (await connectionCount()) === 0, "every connection to leave the count");
    } finally {
      strangers.forEach((socket) => socket.destroy());
    }
  });

  it("drops a connection that never finishes its request", async () => {
    await rig.pair();
    const socket = net.connect(rig.port, "127.0.0.1");
    socket.on("error", () => undefined);
    const closed = new Promise((resolve) => socket.resume().on("close", resolve));
    socket.write("GET /v1/status HTTP/1.1\r\nHost: ");
    await closed;
  }, 30_000);
});

describe("path tricks", () => {
  it("in a session id or cursor reach no file", async () => {
    const phone = await rig.pair();
    fs.writeFileSync(path.join(rig.workDir, "secret.jsonl"), '{"type":"user","message":{"content":"hidden words"}}\n');
    for (const sessionId of ["..%2f..%2fsecret", "..%5c..%5csecret", "%2e%2e", "a%00b", "%zz", "x".repeat(500), "*", SESSION_ID]) {
      const { status, text } = await phone.get(`/v1/sessions/${sessionId}/messages`);
      expect([sessionId, [400, 404].includes(status)]).toEqual([sessionId, true]);
      expect(text).not.toContain("hidden words");
    }
    await rig.publish({
      groups: [{ title: "Work", sessionIds: [SESSION_ID, "../../../secret"] }],
      sessions: [
        { sessionId: SESSION_ID, title: "One", state: "suspended", cli: "claude" },
        { sessionId: "../../../secret", title: "Two", state: "suspended", cli: "claude" },
      ],
    });
    expect((await phone.get("/v1/sessions/..%2f..%2f..%2fsecret/messages")).status).toBe(400);
    for (const cursor of ["../../x", "-1", "12345678-99999999999999999999"]) {
      const { status } = await phone.get(`/v1/sessions/${SESSION_ID}/messages?before=${encodeURIComponent(cursor)}`);
      expect([cursor, status]).toEqual([cursor, 400]);
    }
  });

  it("in a folder start nothing outside the offered folders", async () => {
    const phone = await rig.pair();
    const inside = path.join(rig.project, "inside");
    const gone = path.join(rig.workDir, "gone");
    fs.mkdirSync(inside);
    await rig.publish({ recentFolders: [rig.project, gone, "\\\\evil\\share"] });
    const folders = [
      rig.workDir,
      inside,
      `${rig.project}\\..`,
      `${rig.project}/../host`,
      "\\\\evil\\share",
      "\\\\?\\C:\\",
      "C:",
      "",
      ".",
      gone,
      `${rig.project}\u0000`,
    ];
    for (const folder of folders) {
      expect([folder, (await phone.startSession({ folder })).body.error]).toEqual([folder, "folderNotOffered"]);
    }
    expect(rig.notes()).toEqual([]);
  });
});

describe("command injection", () => {
  it("through the folder, name or first prompt runs nothing and reaches the CLI as plain text", async () => {
    const phone = await rig.pair();
    const marker = path.join(rig.workDir, "injected");
    const posixMarker = marker.replace(/\\/g, "/");
    const oddFolder = path.join(rig.workDir, "it's $(touch injected) & `x`; %PATH%");
    fs.mkdirSync(oddFolder);
    await rig.publish({ recentFolders: [oddFolder] });
    const attacks = [
      `'; touch "${posixMarker}"; '`,
      `$(touch ${posixMarker})`,
      `\`touch ${posixMarker}\``,
      `" & echo x > "${marker}" & "`,
      `\\'; touch ${posixMarker} #`,
    ];
    for (const attack of attacks) {
      const answer = await phone.startSession({ folder: oddFolder, name: attack, prompt: attack });
      expect([attack, answer.status]).toEqual([attack, 200]);
      await waitUntil(() => rig.notes().some(({ args }) => args?.at(-1)?.trim() === attack), "the CLI to start with the prompt");
      const start = rig.notes().find(({ args }) => args?.at(-1)?.trim() === attack);
      expect(start?.args?.[start.args.indexOf("-n") + 1]).toBe(attack);
      expect(start?.cwd).toBe(oddFolder);
      expect((await phone.post(`/v1/sessions/${answer.body.sessionId}/suspend`)).status).toBe(200);
    }
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readdirSync(oddFolder)).toEqual([]);
  }, 120_000);

  it("can't turn a name or prompt into a CLI option, or an AI into another program", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    expect((await phone.startSession({ name: "--dangerously-skip-permissions" })).status).toBe(400);
    expect((await phone.startSession({ name: "two\nlines" })).status).toBe(400);
    for (const cli of ["cmd", "claude; calc", "__proto__", "", 7]) {
      expect([cli, (await phone.startSession({ cli })).status]).toEqual([cli, 400]);
    }
    await phone.startSession({ prompt: "--dangerously-skip-permissions" });
    await waitUntil(() => rig.notes().length > 0, "the CLI to start");
    expect(rig.notes()[0].args).not.toContain("--dangerously-skip-permissions");
  });

  it("can't hide key presses in a prompt", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const { body } = await phone.startSession();
    const answer = await phone.prompt(body.sessionId, "line one\x1b[201~\r/exit\r\x03\nline two");
    expect(answer.status).toBe(200);
    await waitUntil(() => rig.notes().some(({ submitted }) => submitted !== undefined), "the prompt");
    const submitted = rig.notes().filter((note) => note.submitted !== undefined);
    expect(submitted.map((note) => note.submitted)).toEqual(["line one[201~\n/exit\n\nline two"]);
    expect(rig.notes().map(({ typed }) => typed).join("")).not.toContain("\x03");
  });

  it("can't answer a permission question by accident with a prompt", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const { body } = await phone.startSession({ prompt: "ask-permission" });
    await waitUntil(() => rig.notes().length > 0, "the CLI to start");
    expect((await phone.prompt(body.sessionId, "keep going")).body.error).toBe("notAtPrompt");
    expect(rig.notes().some(({ typed }) => typed?.includes("\r"))).toBe(false);
  });
});

describe("a permission question that appears while a prompt is typed", () => {
  function keysTyped(): string {
    const typed = rig.notes().map((entry) => entry.typed ?? "").join("");
    return typed.replace(/\x1b\[200~[\s\S]*?\x1b\[201~/g, "");
  }

  it("is never answered, though the screen already shows the same text", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const { body } = await phone.startSession({ prompt: "ask-when-marker-erased" });
    await waitUntil(() => rig.notes().length > 0, "the CLI to start");
    expect((await phone.prompt(body.sessionId, "yes")).body.error).toBe("notAtPrompt");
    expect(keysTyped()).not.toContain("\r");
  }, 60_000);

  it("is never answered by a suspend, which ends the session directly", async () => {
    const phone = await rig.pair();
    await rig.publish({});
    const { body } = await phone.startSession({ prompt: "ask-when-marker-erased" });
    await waitUntil(() => rig.notes().length > 0, "the CLI to start");
    expect((await phone.post(`/v1/sessions/${body.sessionId}/suspend`)).status).toBe(200);
    expect((await rig.ask({ type: "list" })).sessions).toEqual([]);
    expect(keysTyped()).toContain("/exit");
    expect(keysTyped()).not.toContain("\r");
  }, 60_000);
});

describe("a phone revoked while its request waits", () => {
  it("starts and resumes nothing, and another phone's start goes on", async () => {
    const phone = await rig.pair("One");
    const other = await rig.pair("Two");
    const transcriptDir = path.join(rig.home, ".agy", "brain", SESSION_ID, ".system_generated", "logs");
    fs.mkdirSync(transcriptDir, { recursive: true });
    fs.writeFileSync(path.join(transcriptDir, "transcript.jsonl"), '{"type":"USER_INPUT","content":"hello"}\n');
    const saved = { sessionId: SESSION_ID, title: "Old", state: "suspended" as const, cli: "agy", folder: rig.project };
    await rig.publish({ groups: [{ title: "Work", sessionIds: [SESSION_ID] }], sessions: [saved] });
    let finishLookup: () => void = () => undefined;
    rig.cliLookup = new Promise((resolve) => (finishLookup = resolve));
    const lost = [phone.startSession({ prompt: "never" }), phone.post(`/v1/sessions/${SESSION_ID}/resume`)].map((request) => request.catch(() => undefined));
    const kept = other.startSession({ prompt: "still wanted" });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await rig.ask({ type: "revokePhone", phoneId: phone.phoneId });
    finishLookup();
    expect(await Promise.all(lost)).toEqual([undefined, undefined]);
    expect((await kept).status).toBe(200);
    await waitUntil(() => rig.notes().length > 0, "the other phone's session");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(rig.notes().flatMap(({ args }) => args?.at(-1) ?? [])).toEqual(["still wanted"]);
    expect((await rig.ask({ type: "list" })).sessions).toHaveLength(1);
  }, 60_000);
});

describe("the network", () => {
  it("offers nothing on this computer's own network addresses", async () => {
    const phone = await rig.pair();
    expect((await phone.get("/v1/status")).status).toBe(200);
    const localPort = rig.localPort();
    expect(await canConnect("127.0.0.1", localPort)).toBe(true);
    const networkAddresses = Object.values(os.networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter(({ internal, family }) => !internal && family === "IPv4")
      .map(({ address }) => address);
    for (const address of networkAddresses) {
      expect([address, await canConnect(address, localPort)]).toEqual([address, false]);
    }
  }, 60_000);
});
