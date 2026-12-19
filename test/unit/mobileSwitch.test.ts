import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostStatus, PairedPhone, PairingOffer } from "../../host/src/protocol";
import { SetupOutcome } from "../../src/hostSetupLock";
import { mobileStateOf, mobileStateText } from "../../src/mobileState";
import { MobileSwitch } from "../../src/mobileSwitch";
import { env, fake, window } from "../fakes/vscode";

const SETTING = "overseer.mobile.enabled";

class FakeHost {
  applied: boolean[] = [];
  removals = 0;
  hasLeftovers = false;
  isElsewhere = false;
  failure: string | undefined;
  hostStatus: HostStatus | undefined;
  finishApply: Promise<void> = Promise.resolve();

  async apply(isWanted: () => boolean): Promise<SetupOutcome> {
    await this.finishApply;
    const isTurnedOn = isWanted();
    this.applied.push(isTurnedOn);
    this.hostStatus = isTurnedOn && this.failure === undefined ? { sessionCount: 0, isDraining: false } : undefined;
    return { isTurnedOn, failure: this.failure };
  }
  async remove(): Promise<SetupOutcome> {
    this.removals++;
    return { isTurnedOn: false, failure: this.failure };
  }
  status = vi.fn(async () => this.hostStatus);
  offerPairing = vi.fn(async (): Promise<PairingOffer> => ({ address: "100.101.102.103", port: 1, secret: "s", expiresAtMs: Date.now() + 60_000 }));
  withdrawPairing = vi.fn(async () => undefined);
  revokePhone = vi.fn(async () => undefined);
  isTurnOffNeeded(): boolean {
    return this.hasLeftovers;
  }
  isTurnedOnElsewhere(): boolean {
    return this.isElsewhere;
  }
}

let host: FakeHost;
const openSwitches: MobileSwitch[] = [];

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function openWindow(platform: NodeJS.Platform = "win32"): Promise<MobileSwitch> {
  const mobileSwitch = new MobileSwitch(host, platform);
  openSwitches.push(mobileSwitch);
  await settle();
  return mobileSwitch;
}

async function stateText(mobileSwitch: MobileSwitch): Promise<string> {
  return mobileStateText(await mobileSwitch.readState());
}

beforeEach(() => {
  fake.reset();
  window.state.focused = true;
  host = new FakeHost();
});

afterEach(() => {
  openSwitches.splice(0).forEach((mobileSwitch) => mobileSwitch.dispose());
});

describe("the manifest", () => {
  const { contributes } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));

  it("keeps the switch off by default and out of Settings Sync", () => {
    expect(contributes.configuration.properties[SETTING]).toMatchObject({ type: "boolean", default: false, scope: "machine" });
  });

  it("declares every command the switch registers", async () => {
    await openWindow();
    const declared = contributes.commands.map(({ command }: { command: string }) => command);
    expect(fake.registered.size).toBe(3);
    expect(declared).toEqual(expect.arrayContaining([...fake.registered.keys()]));
  });
});

describe("pairing a phone", () => {
  const pixel: PairedPhone = { phoneId: "p1", name: "Pixel", pairedAtMs: Date.now(), isConnected: true };

  async function openRunning(): Promise<MobileSwitch> {
    fake.setSetting(SETTING, true);
    const mobileSwitch = await openWindow();
    host.hostStatus = { sessionCount: 0, isDraining: false, phoneLink: { kind: "ready" }, phones: [] };
    return mobileSwitch;
  }

  it("shows a code until a new phone has used it", async () => {
    const mobileSwitch = await openRunning();
    await mobileSwitch.pairPhone();
    expect((await mobileSwitch.readOverview()).pairing?.qrImage).toMatch(/^data:image\/gif;base64,/);
    host.hostStatus = { sessionCount: 0, isDraining: false, phoneLink: { kind: "open", address: "pc.ts.net", port: 1 }, phones: [pixel] };
    const { pairing, phones } = await mobileSwitch.readOverview();
    expect(pairing).toBeUndefined();
    expect(phones).toEqual({
      linkText: "Open on Tailscale at pc.ts.net:1",
      canPair: true,
      phones: [{ phoneId: "p1", name: "Pixel", seenText: "Connected" }],
    });
  });

  it("withdraws the code when it is cancelled, and drops it when the switch goes off", async () => {
    const mobileSwitch = await openRunning();
    await mobileSwitch.pairPhone();
    await mobileSwitch.cancelPairing();
    expect(host.withdrawPairing).toHaveBeenCalledTimes(1);
    expect((await mobileSwitch.readOverview()).pairing).toBeUndefined();
    await mobileSwitch.pairPhone();
    host.hostStatus = { sessionCount: 1, isDraining: true, phones: [pixel] };
    expect(await mobileSwitch.readOverview()).toMatchObject({ phones: undefined, pairing: undefined });
  });

  it("copies the pairing link only while a code is showing", async () => {
    const writeText = vi.spyOn(env.clipboard, "writeText");
    const mobileSwitch = await openRunning();
    await mobileSwitch.copyPairingLink();
    expect(writeText).not.toHaveBeenCalled();
    await mobileSwitch.pairPhone();
    await mobileSwitch.copyPairingLink();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^overseer:\/\/pair\?.*host=100\.101\.102\.103.*secret=s/));
  });

  it("says why the host can't pair, and passes a revoke on", async () => {
    const mobileSwitch = await openRunning();
    host.offerPairing.mockRejectedValueOnce(new Error("Tailscale isn't installed on this computer."));
    await mobileSwitch.pairPhone();
    expect(fake.errors.at(-1)).toContain("Tailscale isn't installed");
    host.hostStatus = { sessionCount: 0, isDraining: false, phoneLink: { kind: "waiting", reason: "Tailscale isn't installed on this computer." } };
    expect((await mobileSwitch.readOverview()).phones).toMatchObject({ linkText: "Tailscale isn't installed on this computer.", canPair: false });
    host.hostStatus = { sessionCount: 0, isDraining: false };
    expect((await mobileSwitch.readOverview()).phones?.linkText).toContain("older Overseer");
    await mobileSwitch.revokePhone("p1");
    expect(host.revokePhone).toHaveBeenCalledWith("p1");
  });
});

describe("with the switch off", () => {
  it("asks nothing of the host and says nothing when VS Code starts", async () => {
    await openWindow();
    expect(host.applied).toEqual([]);
    expect(host.status).not.toHaveBeenCalled();
    expect([...fake.shown, ...fake.warned, ...fake.errors]).toEqual([]);
  });

  it("finishes turning off when the setting was changed while VS Code was closed", async () => {
    host.hasLeftovers = true;
    await openWindow();
    expect(host.applied).toEqual([false]);
  });
});

describe("with the switch on in another profile or edition", () => {
  it("leaves the host alone when VS Code starts, and still turns it off when asked", async () => {
    host.hasLeftovers = true;
    host.isElsewhere = true;
    const mobileSwitch = await openWindow();
    expect(host.applied).toEqual([]);
    await mobileSwitch.setEnabled(false);
    expect(host.applied).toEqual([false]);
  });
});

describe("turning on and off", () => {
  it("does the same for a command, the panel and a setting changed by hand", async () => {
    const mobileSwitch = await openWindow();
    await fake.registered.get("overseer.turnOnMobile")?.();
    await settle();
    expect(fake.settings.get(SETTING)).toBe(true);
    expect(await stateText(mobileSwitch)).toBe("Running, 0 sessions");
    host.hasLeftovers = true;
    await fake.registered.get("overseer.turnOffMobile")?.();
    await settle();
    expect(await stateText(mobileSwitch)).toBe("Off");
    fake.setSetting(SETTING, true);
    await settle();
    await mobileSwitch.setEnabled(false);
    await settle();
    expect(host.applied).toEqual([true, false, true, false]);
  });

  it("ends at the latest choice when the setting changes during an install", async () => {
    let finish: () => void = () => undefined;
    host.finishApply = new Promise((resolve) => (finish = resolve));
    const mobileSwitch = await openWindow();
    fake.setSetting(SETTING, true);
    await settle();
    expect(await stateText(mobileSwitch)).toContain("Installing");
    host.hasLeftovers = true;
    fake.setSetting(SETTING, false);
    finish();
    await settle();
    expect(host.applied.at(-1)).toBe(false);
    expect(await stateText(mobileSwitch)).toBe("Off");
  });

  it("shows a failure with its reason, and tries again when turned on again", async () => {
    host.failure = "npm was not found.";
    const mobileSwitch = await openWindow();
    await mobileSwitch.setEnabled(true);
    await settle();
    expect(await stateText(mobileSwitch)).toBe("Failed. npm was not found.");
    expect(fake.errors).toEqual(["Overseer Mobile: npm was not found."]);
    host.failure = undefined;
    await mobileSwitch.setEnabled(true);
    await settle();
    expect(await stateText(mobileSwitch)).toBe("Running, 0 sessions");
  });

  it("speaks in the focused window only", async () => {
    await openWindow();
    window.state.focused = false;
    fake.setSetting(SETTING, true);
    await settle();
    expect(host.applied).toEqual([true]);
    expect([...fake.shown, ...fake.errors]).toEqual([]);
  });
});

describe("removing", () => {
  it("says how many sessions end, and does nothing without a yes", async () => {
    fake.settings.set(SETTING, true);
    const mobileSwitch = await openWindow();
    host.hostStatus = { sessionCount: 2, isDraining: false };
    await mobileSwitch.remove();
    expect(fake.warned[0]).toContain("2 sessions");
    expect(host.removals).toBe(0);
    expect(fake.settings.get(SETTING)).toBe(true);
    fake.warningAnswer = "End Sessions and Remove";
    await mobileSwitch.remove();
    expect(host.removals).toBe(1);
    expect(fake.settings.get(SETTING)).toBeUndefined();
  });

  it("does not ask when no session is running", async () => {
    const mobileSwitch = await openWindow();
    await mobileSwitch.remove();
    expect(fake.warned).toEqual([]);
    expect(host.removals).toBe(1);
  });
});

describe("on macOS and Linux", () => {
  it.each(["darwin", "linux"] as const)("says it isn't supported yet on %s and changes nothing", async (platform) => {
    const mobileSwitch = await openWindow(platform);
    await mobileSwitch.setEnabled(true);
    await mobileSwitch.remove();
    expect(fake.settings.has(SETTING)).toBe(false);
    expect(fake.warned).toHaveLength(2);
    fake.setSetting(SETTING, true);
    await settle();
    expect(await stateText(mobileSwitch)).toContain("isn't supported on macOS or Linux yet");
    expect(host.applied).toEqual([]);
    expect(host.removals).toBe(0);
    expect(host.status).not.toHaveBeenCalled();
  });
});

describe("mobileStateText", () => {
  const facts = { isEnabled: false, isWorking: false, failure: undefined, hostStatus: undefined };

  it("tells a draining host from one that is off, and a crashed host from a running one", () => {
    const draining = { sessionCount: 1, isDraining: true };
    expect(mobileStateText(mobileStateOf({ ...facts, hostStatus: draining }))).toBe(
      "Off. 1 session still running. The host stops after the last one ends.",
    );
    expect(mobileStateText(mobileStateOf({ ...facts, isEnabled: true }))).toContain("Failed. The host is not running");
  });
});
