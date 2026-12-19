import { randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { createInterface } from "readline";
import { pathToFileURL } from "url";
import { pairingLink } from "../src/phoneProtocol";
import { PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

// The Android test sends one JSON command a line and gets one JSON line back for each. When its side closes, the rig ends.
type Command = { command: string } & Record<string, any>;

const RELEASE_SCRIPT = path.join(__dirname, "..", "..", "mobile", "scripts", "releaseFolder.mjs");

function forwarderFiles(rig: PhoneRig): string[] {
  return fs.readdirSync(rig.tailscaleDir).filter((fileName) => /^foreground-\d+\.json$/.test(fileName));
}

// The whole network path dies, as when a phone loses its signal. The host opens a new one by itself.
function dropConnections(rig: PhoneRig): void {
  for (const fileName of forwarderFiles(rig)) {
    process.kill(Number(/\d+/.exec(fileName)?.[0]));
    fs.rmSync(path.join(rig.tailscaleDir, fileName));
  }
}

function addMessages(rig: PhoneRig, { sessionId, texts }: Command): void {
  const records = texts.map((text: string) => ({ type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: text } }));
  rig.writeClaudeTranscript(sessionId, records);
}

async function publishApp(rig: PhoneRig, { versionCode, sizeBytes }: Command): Promise<void> {
  const { publishRelease } = await import(pathToFileURL(RELEASE_SCRIPT).href);
  const apkSource = path.join(rig.workDir, "built.apk");
  fs.writeFileSync(apkSource, randomBytes(sizeBytes));
  await publishRelease({ appDir: path.join(rig.directory, "app"), apkSource, versionCode, versionName: `1.0.${versionCode}`, text: "Newer" });
}

async function revokePhones(rig: PhoneRig): Promise<void> {
  for (const { phoneId } of (await rig.status()).phones ?? []) {
    await rig.ask({ type: "revokePhone", phoneId });
  }
}

function writeTools(rig: PhoneRig): void {
  const options = [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }];
  rig.writeTool("push", "Bash", { command: "git push" });
  rig.writeTool("question", "AskUserQuestion", { questions: [{ question: "Which color?", header: "Color", options, multiSelect: false }] });
}

async function claudeDecisions(rig: PhoneRig, count: number): Promise<string[]> {
  const decided = () => rig.notes().flatMap(({ decision }) => decision ?? []);
  await waitUntil(() => decided().length >= count, "the decisions");
  return decided().map(({ behavior, updatedInput }) => [behavior].concat(Object.values(updatedInput?.answers ?? {})).join(" "));
}

async function run(rig: PhoneRig, command: Command): Promise<unknown> {
  switch (command.command) {
    case "offerPairing":
      return pairingLink(await rig.offer());
    case "publishSidebar": {
      const { sessionId, title } = command;
      const saved = { groups: [{ title: "Work", sessionIds: [sessionId] }], sessions: [{ sessionId, title, state: "suspended" as const, cli: "claude" }] };
      return rig.publish(sessionId === undefined ? {} : saved);
    }
    case "addMessages":
      return addMessages(rig, command);
    case "dropConnections":
      return dropConnections(rig);
    case "revokePhones":
      return revokePhones(rig);
    case "waitForPhone":
      return waitUntil(async () => (await rig.status()).phones?.some(({ isConnected }) => isConnected) === command.isConnected, "the phone");
    case "submittedPrompts":
      return rig.notes().flatMap(({ submitted }) => submitted ?? []);
    case "writeTools":
      return writeTools(rig);
    case "decisions":
      return claudeDecisions(rig, 2);
    case "writeUsage": {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const five_hour = { used_percentage: command.usedPercent, resets_at: nowSeconds + 3600 };
      return rig.writeClaudeLimits("one", { api_ms: 1, measured_at: nowSeconds, five_hour });
    }
    case "pushes":
      return rig.pushes;
    case "publishApp":
      return publishApp(rig, command);
    default:
      throw new Error(`There is no ${command.command} command`);
  }
}

async function serve(): Promise<void> {
  const rig = await PhoneRig.start();
  rig.hasPushKey = true;
  const answer = (content: object): void => console.log(JSON.stringify(content));
  answer({ result: "ready" });
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      answer({ result: (await run(rig, JSON.parse(line) as Command)) ?? null });
    } catch (error) {
      answer({ error: String(error) });
    }
  }
  await rig.stop();
  process.exit(0);
}

void serve();
