import { randomUUID } from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as pty from "node-pty";
import WebSocket from "ws";
import { AgyUsageAnswer } from "../../src/agyLimits";
import { rolloutDayDirs } from "../../src/codexRollout";
import { isProcessAlive } from "../../src/processTable";
import { PushMessage, PushResult } from "../src/firebaseSender";
import { HostConnection } from "../src/hostConnection";
import { HostEndpoint, newHostEndpoint, removeHostEndpoint, writeHostEndpoint } from "../src/hostEndpoint";
import { claudeSettingsFor } from "../src/limitsStatusLine";
import { OutsidePrograms, windowsPrograms } from "../src/outsidePrograms";
import { writeClaudeSettings } from "../src/permissionHook";
import { PHONE_AIS, PHONE_PROTOCOL_VERSION } from "../src/phoneProtocol";
import { PhoneService } from "../src/phoneService";
import { HostRequest, HostStatus, PairingOffer, SidebarSnapshot } from "../src/protocol";
import { SessionHost } from "../src/sessionHost";
import { waitUntil } from "./testTerminal";

const FAKE_TAILSCALE = path.join(__dirname, "fixtures", "fakeTailscale.js");
const STAND_IN_CLI = path.join(__dirname, "fixtures", "standInCli.js");
export const HELPER_SCRIPT = path.join(__dirname, "..", "dist", "host", "src", "cli.js");
export const HOST_NAME = "pc.example.ts.net";
export const ADDRESS = "100.101.102.103";

export interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  body: any;
}

export interface BytesAnswer {
  status: number;
  headers: http.IncomingHttpHeaders;
  bytes: Buffer;
}

export interface CliNote {
  trust?: string;
  cli: string;
  pid: number;
  cwd: string;
  args?: string[];
  typed?: string;
  submitted?: string;
  isStopped?: boolean;
  model?: string;
  scope?: "session" | "default";
  isQuestionShown?: boolean;
  decidedBy?: "hook" | "terminal";
  decision?: any;
  askKey?: string;
  hookExit?: number | null;
  hookOutput?: string;
  hasExited?: boolean;
  otherWriters?: number[];
}

// A Claude that someone started in a plain terminal.
export interface OutsideClaude {
  sessionId: string;
  pid: number;
  type: (text: string) => void;
  output: () => string;
  hasEnded: () => boolean;
}
type LiveEvent = any;
type HeaderChanges = Record<string, string | undefined>;

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function posixPath(file: string): string {
  return file.replace(/\\/g, "/");
}

// A stand-in can be in the middle of writing the last line, so only whole lines count.
export function readLines(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").slice(0, -1) : [];
}

// Asks for a code as "claude auth login" does, and takes only this one.
export const SIGN_IN_CODE = "good-code#state";
const SIGN_IN_STAND_IN = `
const fs = require("fs");
const log = (text) => fs.appendFileSync(process.argv[1], text + "\\n");
log("started");
process.stdout.write("Opening browser to sign in…\\nIf the browser didn't open, visit:\\nhttps://claude.ai/oauth/authorize?state=x\\nPaste code here if prompted > ");
process.stdin.setEncoding("utf8").on("data", (line) => { log(line.trim()); process.exit(line.trim() === "${SIGN_IN_CODE}" ? 0 : 1); });
`;

export class PhoneRig {
  readonly workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "overseer-phone-")));
  readonly home = path.join(this.workDir, "home");
  readonly project = path.join(this.workDir, "project");
  readonly directory = path.join(this.workDir, "host");
  readonly tailscaleDir = path.join(this.workDir, "tailscale");
  readonly cliLog = path.join(this.workDir, "cli.log");
  readonly logLines: string[] = [];
  readonly endpoint: HostEndpoint;
  readonly sockets: LiveSocket[] = [];
  isTailscaleInstalled = true;
  clockOffsetMs = 0;
  askHoldLimitMs = 60_000;
  askReminderMs = 60_000;
  agyUsage: AgyUsageAnswer = { gap: "notInstalled" };
  agyUsageAsks = 0;
  hasPushKey = false;
  pushResult: PushResult = "sent";
  readonly pushes: (PushMessage & { pushToken: string })[] = [];
  phoneReturnMs = 300;
  cliLookup: Promise<void> = Promise.resolve();
  programs: OutsidePrograms = windowsPrograms;
  takeOverWaitLimitMs = 60_000;
  maxSentFileBytes: number | undefined;
  screenStartLimitMs = 60_000;
  screenRestMs = 60_000;
  screenAskLimitMs = 60_000;
  private readonly outsideTerminals: pty.IPty[] = [];
  host!: SessionHost;
  phones!: PhoneService;
  private control!: HostConnection;

  private constructor(readonly port: number) {
    for (const directory of [this.project, this.directory, this.tailscaleDir, path.join(this.home, "bin")]) {
      fs.mkdirSync(directory, { recursive: true });
    }
    this.endpoint = newHostEndpoint(this.directory);
    // Git Bash rebuilds PATH at login, and the real CLIs must never be found from a test.
    fs.writeFileSync(path.join(this.home, ".bash_profile"), 'export PATH="$HOME/bin:/usr/bin:/bin"\n');
    for (const cli of PHONE_AIS) {
      const command = [process.execPath, STAND_IN_CLI].map((file) => `"${posixPath(file)}"`).join(" ");
      const script = `#!/bin/bash\nexec ${command} ${cli} "${posixPath(this.home)}" "${posixPath(this.cliLog)}" "$@"\n`;
      fs.writeFileSync(path.join(this.home, "bin", cli), script);
    }
  }

  get signInLog(): string {
    return path.join(this.workDir, "sign-in.log");
  }

  static async start(changes: Partial<Pick<PhoneRig, "maxSentFileBytes" | "screenStartLimitMs" | "screenRestMs" | "screenAskLimitMs">> = {}): Promise<PhoneRig> {
    const rig = Object.assign(new PhoneRig(await freePort()), changes);
    rig.setTailscale({});
    await rig.startHost();
    return rig;
  }

  async startHost(): Promise<void> {
    removeHostEndpoint(this.directory);
    writeHostEndpoint(this.directory, this.endpoint);
    writeClaudeSettings(this.directory, process.execPath, HELPER_SCRIPT);
    this.host = new SessionHost({
      token: this.endpoint.token,
      helperScript: HELPER_SCRIPT,
      claudeSettingsFor: (folder) => claudeSettingsFor(this.directory, path.join(this.home, ".claude"), folder),
      onProblem: (line) => this.logLines.push(line),
      onSessionEnded: (line) => this.logLines.push(line),
      onAskNote: (line) => this.logLines.push(line),
      onSnapshot: (snapshot, publisherPid) => this.phones.publish(snapshot, publisherPid),
    });
    this.phones = new PhoneService({
      directory: this.directory,
      host: this.host,
      homes: { claude: path.join(this.home, ".claude"), codex: path.join(this.home, ".codex"), agy: path.join(this.home, ".agy") },
      port: this.port,
      findTailscale: () => (this.isTailscaleInstalled ? { file: process.execPath, args: [FAKE_TAILSCALE, this.tailscaleDir] } : undefined),
      launchEnvironment: { HOME: this.home },
      installedClis: () => this.cliLookup.then(() => [...PHONE_AIS]),
      agyCommand: () => this.cliLookup.then(() => "agy"),
      linkCheckMs: 150,
      sessionCheckMs: 100,
      usageCheckMs: 100,
      askAgyUsage: async () => {
        this.agyUsageAsks += 1;
        return this.agyUsage;
      },
      pushSender: {
        isSetUp: () => this.hasPushKey,
        send: async (pushToken, message) => {
          this.pushes.push({ pushToken, ...message });
          return this.pushResult;
        },
      },
      claudeSignInProgram: async () => ({ file: process.execPath, args: ["-e", SIGN_IN_STAND_IN, this.signInLog] }),
      finishedRestMs: 200,
      screenStartLimitMs: this.screenStartLimitMs,
      screenRestMs: this.screenRestMs,
      screenAskLimitMs: this.screenAskLimitMs,
      askHoldLimitMs: this.askHoldLimitMs,
      askReminderMs: this.askReminderMs,
      phoneReturnMs: this.phoneReturnMs,
      outsidePrograms: {
        inspect: (identity) => this.programs.inspect(identity),
        end: (identity, options) => this.programs.end(identity, options),
      },
      takeOverCheckMs: 50,
      takeOverWaitLimitMs: this.takeOverWaitLimitMs,
      takeOverStartLimitMs: 10_000,
      maxSentFileBytes: this.maxSentFileBytes,
      nowMs: () => Date.now() + this.clockOffsetMs,
      log: (line) => this.logLines.push(line),
    });
    this.host.usePhones(this.phones);
    await this.host.listen(this.endpoint.pipePath);
    this.phones.open();
    this.control = await HostConnection.open(this.endpoint);
  }

  async stopHost(): Promise<void> {
    this.control.close();
    await this.host.close();
  }

  async stop(): Promise<void> {
    this.sockets.forEach(({ socket }) => socket.terminate());
    await this.stopHost();
    this.outsideTerminals.filter(({ pid }) => isProcessAlive(pid)).forEach(({ pid }) => process.kill(pid));
    fs.rmSync(this.workDir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }

  setTailscale(changes: Record<string, unknown>): void {
    const state = { backendState: "Running", dnsName: `${HOST_NAME}.`, addresses: [ADDRESS, "fd7a:115c:a1e0::1"], ...changes };
    const stateFile = path.join(this.tailscaleDir, "state.json");
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  }

  // The host's own port, behind Tailscale's.
  localPort(): number {
    const serveCall = this.tailscaleCalls().filter((call) => call.startsWith("serve --tcp")).at(-1) ?? "";
    return Number(/127\.0\.0\.1:(\d+)/.exec(serveCall)?.[1]);
  }

  tailscaleCalls(): string[] {
    return readLines(path.join(this.tailscaleDir, "calls.log"));
  }

  ask(request: HostRequest): ReturnType<HostConnection["request"]> {
    return this.control.request(request);
  }

  status(): Promise<HostStatus> {
    return this.control.status();
  }

  async publish(snapshot: Partial<SidebarSnapshot>): Promise<void> {
    await this.ask({ type: "publish", snapshot: { groups: [], sessions: [], recentFolders: [this.project], ...snapshot } });
  }

  async offer(): Promise<PairingOffer> {
    const { pairing } = await this.ask({ type: "offerPairing" });
    if (pairing === undefined) {
      throw new Error("The host offered no pairing");
    }
    return pairing;
  }

  async pair(phoneName = "Pixel"): Promise<Phone> {
    const { secret } = await this.offer();
    const answer = await new Phone(this, undefined).post("/v1/pair", { secret, phoneName });
    if (answer.status !== 200) {
      throw new Error(`Pairing failed: ${answer.text}`);
    }
    return new Phone(this, answer.body.token, answer.body.phoneId);
  }

  // Runs from a folder named as npm names Claude's, which is how the host knows a script in Node as Claude.
  async startOutside(options: { sessionId?: string; args?: string[]; isStubborn?: boolean } = {}): Promise<OutsideClaude> {
    const { sessionId = randomUUID(), args = [], isStubborn = false } = options;
    const script = path.join(this.home, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    const standInArgs = ["claude", this.home, this.cliLog].map((arg) => JSON.stringify(arg)).join(", ");
    fs.writeFileSync(script, `process.argv.splice(2, 0, ${standInArgs});\nrequire(${JSON.stringify(STAND_IN_CLI)});\n`);
    const env = { ...process.env, HOME: this.home, STAND_IN_OUTSIDE: isStubborn ? "stubborn" : "polite" };
    const terminal = pty.spawn(process.execPath, [script, "--session-id", sessionId, ...args], { cwd: this.project, env, cols: 100, rows: 30 });
    this.outsideTerminals.push(terminal);
    let output = "";
    terminal.onData((chunk) => (output += chunk));
    terminal.onExit(() => this.outsideTerminals.splice(this.outsideTerminals.indexOf(terminal), 1));
    await waitUntil(() => this.notes().some(({ pid, args: startArgs }) => startArgs !== undefined && pid === terminal.pid), "the outside Claude");
    await waitUntil(() => output.includes("an earlier answer"), "its prompt box");
    return { sessionId, pid: terminal.pid, type: (text) => terminal.write(text), output: () => output, hasEnded: () => !isProcessAlive(terminal.pid) };
  }

  notes(): CliNote[] {
    return readLines(this.cliLog).map((line) => JSON.parse(line) as CliNote);
  }

  // Claude asks to use this tool when it gets the prompt "use-tool <name>".
  writeTool(name: string, toolName: string, toolInput: object, isShownAtOnce = false): void {
    const directory = path.join(this.home, "tools");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ toolName, toolInput, isShownAtOnce }));
  }

  writeClaudeLimits(sessionId: string, limits: object): void {
    const directory = path.join(this.home, ".claude", "overseer", "limits");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${sessionId}.json`), `${JSON.stringify(limits)}\n`);
  }

  writeClaudeContext(sessionId: string, context: object): void {
    this.writeClaudeLimits(`${sessionId}.context`, context);
  }

  writeClaudeModel(sessionId: string, modelId: string): void {
    this.writeClaudeLimits(`${sessionId}.model`, { id: modelId });
  }

  writeCodexLimits(measuredAtMs: number, rateLimits: object): void {
    const directory = path.join(this.home, ".codex", "sessions", ...rolloutDayDirs(Date.now(), 1)[0].split("/"));
    fs.mkdirSync(directory, { recursive: true });
    const record = { timestamp: new Date(measuredAtMs).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: rateLimits } };
    fs.appendFileSync(path.join(directory, "rollout-limits.jsonl"), `${JSON.stringify(record)}\n`);
  }

  writeClaudeTranscript(sessionId: string, records: object[], folder = this.project): string {
    const directory = path.join(this.home, ".claude", "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${sessionId}.jsonl`);
    fs.appendFileSync(file, records.map((record) => `${JSON.stringify({ cwd: folder, ...record })}\n`).join(""));
    return file;
  }
}

export class LiveSocket {
  readonly events: LiveEvent[] = [];
  closeCode: number | undefined;

  constructor(readonly socket: WebSocket) {
    socket.on("message", (data) => this.events.push(JSON.parse(String(data))));
    socket.on("close", (code) => (this.closeCode = code));
    socket.on("error", () => undefined);
  }

  send(message: object | string): void {
    this.socket.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  ofType(type: string): LiveEvent[] {
    return this.events.filter((event) => event.type === type);
  }

  async sees(type: string, isWanted: (event: LiveEvent) => boolean = () => true): Promise<LiveEvent> {
    await waitUntil(() => this.ofType(type).some(isWanted), `a ${type} event`);
    return this.ofType(type).find(isWanted);
  }
}

export class Phone {
  constructor(private readonly rig: PhoneRig, readonly token: string | undefined, readonly phoneId = "") {}

  async send(method: string, requestPath: string, content?: string, headerChanges: HeaderChanges = {}): Promise<Answer> {
    const { status, headers, bytes } = await this.sendForBytes(method, requestPath, content, headerChanges);
    const text = bytes.toString("utf8");
    return { status, headers, text, body: text.startsWith("{") ? JSON.parse(text) : undefined };
  }

  private sendForBytes(method: string, requestPath: string, content?: string, headerChanges: HeaderChanges = {}): Promise<BytesAnswer> {
    const contentHeaders = content === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(content)) };
    const headers = this.headers({ ...contentHeaders, ...headerChanges });
    return new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port: this.rig.port, method, path: requestPath, agent: false, headers }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, bytes: Buffer.concat(chunks) }));
      });
      request.on("error", reject);
      request.end(content);
    });
  }

  get(requestPath: string, headerChanges?: HeaderChanges): Promise<Answer> {
    return this.send("GET", requestPath, undefined, headerChanges);
  }

  // A download, whose bytes must not go through text.
  getBytes(requestPath: string): Promise<BytesAnswer> {
    return this.sendForBytes("GET", requestPath);
  }

  // A phone that goes away once the first bytes of a download arrive.
  hangUpDuringDownload(requestPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port: this.rig.port, method: "GET", path: requestPath, agent: false, headers: this.headers({}) }, (response) => {
        response.once("data", () => {
          request.destroy();
          resolve();
        });
      });
      request.on("error", () => undefined);
      request.on("close", () => reject(new Error("The download ended before any bytes came")));
      request.end();
    });
  }

  post(requestPath: string, body: object = {}, headerChanges?: HeaderChanges): Promise<Answer> {
    return this.send("POST", requestPath, JSON.stringify(body), headerChanges);
  }

  prompt(sessionId: string, text: string, requestId: string = randomUUID()): Promise<Answer> {
    return this.post(`/v1/sessions/${sessionId}/prompt`, { text, requestId });
  }

  switchModel(sessionId: string, model: unknown, requestId: string = randomUUID()): Promise<Answer> {
    return this.post(`/v1/sessions/${sessionId}/model`, { model, requestId });
  }

  answer(ask: { sessionId: string; askId: string }, body: object, requestId: string = randomUUID()): Promise<Answer> {
    return this.post(`/v1/sessions/${ask.sessionId}/asks/${ask.askId}/answer`, { requestId, ...body });
  }

  startSession(options: Record<string, unknown> = {}): Promise<Answer> {
    return this.post("/v1/sessions", { requestId: randomUUID(), folder: this.rig.project, cli: "claude", ...options });
  }

  live(headerChanges: HeaderChanges = {}): Promise<LiveSocket> {
    const socket = new WebSocket(`ws://127.0.0.1:${this.rig.port}/v1/live`, { headers: this.headers(headerChanges) });
    return new Promise((resolve, reject) => {
      const liveSocket = new LiveSocket(socket);
      this.rig.sockets.push(liveSocket);
      socket.on("open", () => resolve(liveSocket));
      socket.on("unexpected-response", (_request, response) => reject(new Error(`refused ${response.statusCode}`)));
      socket.on("error", reject);
    });
  }

  private headers(changes: HeaderChanges): Record<string, string> {
    const headers = {
      host: `${HOST_NAME}:${this.rig.port}`,
      "x-overseer-protocol": String(PHONE_PROTOCOL_VERSION),
      authorization: this.token === undefined ? undefined : `Bearer ${this.token}`,
      ...changes,
    };
    return Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined));
  }
}
