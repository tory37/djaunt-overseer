import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_DIR_ENV_VAR, newHostEndpoint, writeHostEndpoint } from "../../host/src/hostEndpoint";
import { FrontTabPublisher } from "../../src/frontTabPublisher";
import { askHost } from "../../src/hostedSessions";
import { fake } from "../fakes/vscode";

vi.mock("../../src/hostedSessions", () => ({ askHost: vi.fn(async () => undefined) }));

let directory: string;
let publisher: FrontTabPublisher;

beforeEach(() => {
  fake.reset();
  vi.mocked(askHost).mockClear();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-front-"));
  vi.stubEnv(HOST_DIR_ENV_VAR, directory);
  writeHostEndpoint(directory, newHostEndpoint(directory));
  fake.settings.set("overseer.mobile.enabled", true);
  publisher = new FrontTabPublisher(() => undefined);
});

afterEach(() => {
  publisher.dispose();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

function publishedPids(): unknown[] {
  return vi.mocked(askHost).mock.calls.map(([request]) => (request.type === "frontTab" ? request.tabPid : request.type));
}

describe.runIf(process.platform === "win32")("the tab in front", () => {
  it("is sent when it changes, and is nobody's once the user leaves the window", async () => {
    fake.setActiveTerminal({ processId: Promise.resolve(42) });
    await vi.waitFor(() => expect(publishedPids()).toEqual([42]));
    fake.setWindowState({ focused: true, active: false });
    await vi.waitFor(() => expect(publishedPids()).toEqual([42, null]));
    fake.setWindowState({ focused: true, active: true });
    await vi.waitFor(() => expect(publishedPids()).toEqual([42, null, 42]));
    fake.setWindowState({ focused: false, active: true });
    await vi.waitFor(() => expect(publishedPids()).toEqual([42, null, 42, null]));
  });

  it("is the latest one when changes overtake each other", async () => {
    let finishSlowly: (pid: number) => void = () => undefined;
    fake.setActiveTerminal({ processId: new Promise<number>((resolve) => (finishSlowly = resolve)) });
    fake.setActiveTerminal({ processId: Promise.resolve(2) });
    await vi.waitFor(() => expect(publishedPids()).toEqual([2]));
    finishSlowly(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(publishedPids()).toEqual([2]);
  });

  it("is never sent while the switch is off or without a host", async () => {
    fake.settings.set("overseer.mobile.enabled", false);
    await publisher.publish();
    fake.settings.set("overseer.mobile.enabled", true);
    fs.rmSync(directory, { recursive: true });
    await publisher.publish();
    expect(askHost).not.toHaveBeenCalled();
  });
});
