import { spawn } from "child_process";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostStatus } from "../src/protocol";
import { findTailscale } from "../src/tailnetLink";
import { PhoneRig } from "./phoneRig";
import { waitUntil } from "./testTerminal";

let rig: PhoneRig;

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("connect", () => resolve(true) ?? socket.destroy());
    socket.on("error", () => resolve(false));
  });
}

async function linkBecomes(isReached: (link: NonNullable<HostStatus["phoneLink"]>) => boolean, what: string): Promise<void> {
  await waitUntil(async () => {
    const { phoneLink } = await rig.status();
    return phoneLink !== undefined && isReached(phoneLink);
  }, what);
}

function waitsBecause(reason: string): Promise<void> {
  return linkBecomes((link) => link.kind === "waiting" && link.reason.includes(reason), `"${reason}"`);
}

function forwarderPids(): number[] {
  return fs.readdirSync(rig.tailscaleDir).flatMap((fileName) => /^foreground-(\d+)\.json$/.exec(fileName)?.slice(1).map(Number) ?? []);
}

beforeEach(async () => {
  rig = await PhoneRig.start();
});

afterEach(() => rig.stop());

describe("the connection state", () => {
  it("gives a plain reason for everything that keeps Tailscale from working, and recovers from each", async () => {
    await linkBecomes(({ kind }) => kind === "ready", "a working Tailscale");
    rig.isTailscaleInstalled = false;
    await waitsBecause("isn't installed");
    await expect(rig.offer()).rejects.toThrow("Tailscale isn't installed");
    rig.isTailscaleInstalled = true;
    rig.setTailscale({ isServiceDown: true });
    await waitsBecause("isn't running");
    for (const [backendState, reason] of [["NeedsLogin", "signed out"], ["Stopped", "turned off"], ["Starting", "starting"], ["NeedsMachineAuth", "approval"]]) {
      rig.setTailscale({ backendState });
      await waitsBecause(reason);
    }
    rig.setTailscale({ addresses: [] });
    await waitsBecause("no address");
    rig.setTailscale({});
    await linkBecomes(({ kind }) => kind === "ready", "a working Tailscale again");
  });
});

describe("the open port", () => {
  it("is closed until a phone pairs, and again after the last one is removed", async () => {
    await linkBecomes(({ kind }) => kind === "ready", "a working Tailscale");
    expect(await isPortOpen(rig.port)).toBe(false);
    expect(rig.tailscaleCalls().some((call) => call.startsWith("serve"))).toBe(false);
    const { phoneId } = await rig.pair();
    expect(await isPortOpen(rig.port)).toBe(true);
    await rig.ask({ type: "revokePhone", phoneId });
    await waitUntil(async () => !(await isPortOpen(rig.port)), "the port to close");
  });

  it("comes back by itself after Tailscale restarts or starts late", async () => {
    const phone = await rig.pair();
    rig.setTailscale({ isServiceDown: true });
    await waitsBecause("isn't running");
    await waitUntil(async () => !(await isPortOpen(rig.port)), "the port to close");
    rig.setTailscale({});
    await linkBecomes(({ kind }) => kind === "open", "the connection to return");
    expect((await phone.get("/v1/status")).status).toBe(200);
    forwarderPids().forEach((pid) => {
      try {
        process.kill(pid);
      } catch {
        // It already ended with the earlier outage.
      }
    });
    await waitUntil(async () => (await phone.get("/v1/status").catch(() => undefined))?.status === 200, "the forwarder to be replaced");
  });

  it("never takes a port from the user's own Serve settings, and refuses one that Funnel exposes", async () => {
    const userServe = { TCP: { [rig.port]: { TCPForward: "127.0.0.1:9" } } };
    rig.setTailscale({ userServe });
    await expect(rig.offer()).rejects.toThrow("Serve settings already use port");
    rig.setTailscale({ userServe: { AllowFunnel: { [`pc.example.ts.net:${rig.port}`]: true } } });
    await expect(rig.offer()).rejects.toThrow("Funnel opens port");
    rig.setTailscale({ userServe: { TCP: { 443: { HTTPS: true } } } });
    await rig.pair();
    await rig.ask({ type: "drain" });
    const changingCalls = rig.tailscaleCalls().filter((call) => !call.endsWith("status --json"));
    expect(changingCalls.length).toBeGreaterThan(0);
    changingCalls.forEach((call) => expect(call).toMatch(new RegExp(`^serve --tcp=${rig.port} tcp://127\\.0\\.0\\.1:\\d+$`)));
  });

  it("closes when the host crashes", async () => {
    const crashing = spawn(process.execPath, [path.join(__dirname, "fixtures", "crashingLink.js"), rig.tailscaleDir, String(rig.port), "127.0.0.1:9"]);
    await waitUntil(() => isPortOpen(rig.port), "the port to open");
    crashing.kill("SIGKILL");
    await waitUntil(async () => !(await isPortOpen(rig.port)), "the port to close");
  });
});

describe("finding Tailscale", () => {
  it("looks in its install folder and then on PATH", () => {
    const programFiles = path.join(rig.workDir, "programs");
    const pathDir = path.join(rig.workDir, "bin");
    [path.join(programFiles, "Tailscale"), pathDir].forEach((directory) => fs.mkdirSync(directory, { recursive: true }));
    const environment = { ProgramFiles: programFiles, PATH: pathDir };
    expect(findTailscale(environment)).toBeUndefined();
    fs.writeFileSync(path.join(pathDir, "tailscale.exe"), "");
    expect(findTailscale(environment)?.file).toBe(path.join(pathDir, "tailscale.exe"));
    fs.writeFileSync(path.join(programFiles, "Tailscale", "tailscale.exe"), "");
    expect(findTailscale(environment)?.file).toBe(path.join(programFiles, "Tailscale", "tailscale.exe"));
  });
});
