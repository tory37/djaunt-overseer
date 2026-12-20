import { createHash, randomBytes } from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HOST_NAME, Phone, PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

const RELEASE_SCRIPT = pathToFileURL(path.join(__dirname, "..", "..", "mobile", "scripts", "releaseFolder.mjs")).href;
const BIG_APK_BYTES = 64 * 1024 * 1024;
let rig: PhoneRig;
let phone: Phone;

interface Download {
  response: http.IncomingMessage;
  isClosed: () => boolean;
}

function appFolder(): string {
  return path.join(rig.directory, "app");
}

async function publish(versionCode: number, apk: Buffer): Promise<void> {
  const { publishRelease } = await import(RELEASE_SCRIPT);
  const apkSource = path.join(rig.workDir, "built.apk");
  fs.writeFileSync(apkSource, apk);
  await publishRelease({ appDir: appFolder(), apkSource, versionCode, versionName: `1.0.${versionCode}`, text: `Change ${versionCode}` });
}

function startDownload(token: string | undefined): Promise<Download> {
  const headers = { host: `${HOST_NAME}:${rig.port}`, "x-overseer-protocol": "1", authorization: `Bearer ${token}` };
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port: rig.port, path: "/v1/app/apk", agent: false, headers }, (response) => {
      let isClosed = false;
      response.on("error", () => undefined);
      response.on("close", () => (isClosed = true));
      resolve({ response, isClosed: () => isClosed });
    });
    request.on("error", reject);
  });
}

beforeEach(async () => {
  rig = await PhoneRig.start();
  phone = await rig.pair();
});

afterEach(() => rig.stop());

describe("the app's updates", () => {
  it("offer nothing without a published app, or with one that doesn't match its release file", async () => {
    expect((await phone.get("/v1/app")).body).toEqual({ release: null });
    expect((await phone.get("/v1/app/apk")).body.error).toBe("notFound");
    await publish(7, Buffer.from("an apk"));
    const releaseFile = path.join(appFolder(), "release.json");
    const release = JSON.parse(fs.readFileSync(releaseFile, "utf8"));
    const unusable = [{ apkFile: "../phones.json" }, { apkFile: "C:\\secret.apk" }, { apkFile: "gone.apk" }, { sizeBytes: 1 }, { sha256: "short" }, { versionCode: "7" }];
    for (const change of unusable) {
      fs.writeFileSync(releaseFile, JSON.stringify({ ...release, ...change }));
      expect([change, (await phone.get("/v1/app")).body]).toEqual([change, { release: null }]);
      expect([change, (await phone.get("/v1/app/apk")).status]).toEqual([change, 404]);
    }
    fs.writeFileSync(releaseFile, "{");
    expect((await phone.get("/v1/app")).body).toEqual({ release: null });
  });

  it("give a paired phone the newest APK with its notes, also when the phone's app is too old for the host", async () => {
    await publish(7, Buffer.from("first apk"));
    const apk = randomBytes(300_000);
    await publish(8, apk);
    await expect(publish(8, apk)).rejects.toThrow("isn't newer");
    const oldApp = { "x-overseer-protocol": "0" };
    expect((await phone.get("/v1/status", oldApp)).status).toBe(426);
    const { release } = (await phone.get("/v1/app", oldApp)).body;
    expect(release).toEqual({
      versionCode: 8,
      versionName: "1.0.8",
      sizeBytes: apk.length,
      sha256: createHash("sha256").update(apk).digest("hex"),
      notes: [
        { versionCode: 8, versionName: "1.0.8", text: "Change 8" },
        { versionCode: 7, versionName: "1.0.7", text: "Change 7" },
      ],
    });
    const { response } = await startDownload(phone.token);
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      chunks.push(chunk as Buffer);
    }
    expect(response.headers["content-length"]).toBe(String(apk.length));
    expect(Buffer.concat(chunks).equals(apk)).toBe(true);
    expect(fs.readdirSync(appFolder()).sort()).toEqual(["overseer-mobile-8.apk", "release.json"]);
  });

  it("are refused to a stranger, and stream instead of filling memory", async () => {
    await publish(7, Buffer.alloc(BIG_APK_BYTES, 1));
    const stranger = new Phone(rig, undefined);
    expect((await stranger.get("/v1/app")).status).toBe(401);
    expect((await stranger.get("/v1/app/apk")).status).toBe(401);
    const bufferBytesBefore = process.memoryUsage().arrayBuffers;
    const { response } = await startDownload(phone.token);
    response.pause();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(process.memoryUsage().arrayBuffers - bufferBytesBefore).toBeLessThan(BIG_APK_BYTES / 4);
    response.destroy();
  });

  it.each([
    ["the phone is revoked", () => rig.ask({ type: "revokePhone", phoneId: phone.phoneId })],
    ["Overseer Mobile is turned off", () => rig.ask({ type: "drain" })],
  ])("stop in the middle when %s", async (_reason, cutOff) => {
    await publish(7, Buffer.alloc(BIG_APK_BYTES, 1));
    const { response, isClosed } = await startDownload(phone.token);
    let receivedBytes = 0;
    response.on("data", (chunk: Buffer) => {
      receivedBytes += chunk.length;
      response.pause();
    });
    await waitUntil(() => receivedBytes > 0, "the first bytes");
    await cutOff();
    response.removeAllListeners("data");
    response.on("data", (chunk: Buffer) => (receivedBytes += chunk.length));
    response.resume();
    await waitUntil(isClosed, "the download to end");
    expect(receivedBytes).toBeLessThan(BIG_APK_BYTES);
    expect(rig.logLines.join("\n")).not.toContain("failed");
  });
});
