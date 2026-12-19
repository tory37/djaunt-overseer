import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsageReport } from "../../src/usageLimits";
import { LiveSocket, Phone, PhoneRig } from "./phoneRig";

const HOUR_SECONDS = 3600;
let rig: PhoneRig;

beforeEach(async () => {
  rig = await PhoneRig.start();
});

afterEach(() => rig.stop());

function writeLimits(usedPercent: number, apiMs: number): void {
  const measured_at = Math.floor(Date.now() / 1000);
  rig.writeClaudeLimits("one", { api_ms: apiMs, measured_at, five_hour: { used_percentage: usedPercent, resets_at: measured_at + HOUR_SECONDS } });
}

const claudePercent = ({ ais }: UsageReport): number | null | undefined => ais[0].windows[0]?.usedPercent;
const seesPercent = (socket: LiveSocket, percent: number | null): Promise<unknown> =>
  socket.sees("usage", ({ usage }: { usage: UsageReport }) => claudePercent(usage) === percent);

describe("usage limits on a phone", () => {
  it("need a paired phone", async () => {
    await rig.offer();
    expect((await new Phone(rig, undefined).get("/v1/usage")).status).toBe(401);
    expect(rig.agyUsageAsks).toBe(0);
  });

  it("say why there are none, and agy isn't asked again within a minute", async () => {
    const phone = await rig.pair();
    const { status, body } = await phone.get("/v1/usage");
    expect(status).toBe(200);
    expect(body.usage.ais.map(({ ai, unavailable }: UsageReport["ais"][number]) => [ai, unavailable])).toEqual([
      ["claude", "noData"],
      ["codex", "noData"],
      ["agy", "notInstalled"],
    ]);
    await phone.get("/v1/usage");
    expect(rig.agyUsageAsks).toBe(1);
  });

  it("come with a live connection, again after a change, and without a number once the window has reset", async () => {
    const phone = await rig.pair();
    writeLimits(20, 1);
    const socket = await phone.live();
    await seesPercent(socket, 20);
    const count = socket.ofType("usage").length;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(socket.ofType("usage")).toHaveLength(count);
    writeLimits(30, 2);
    await seesPercent(socket, 30);

    const second = await phone.live();
    await seesPercent(second, 30);
    rig.clockOffsetMs = 2 * HOUR_SECONDS * 1000;
    await seesPercent(socket, null);
  });

  it("are read by nobody while no phone is connected", async () => {
    await rig.pair();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(rig.agyUsageAsks).toBe(0);
  });
});
