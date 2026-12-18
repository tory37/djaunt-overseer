import { describe, expect, it } from "vitest";
import type * as vscode from "vscode";
import { CorePanelProvider } from "../../src/corePanel";
import { DragonPanelProvider } from "../../src/dragonPanel";
import type { SceneEventDirector } from "../../src/sceneEvents";
import { EVENT_SECONDS } from "../../src/sceneEventSchedule";
import { FakeBattery, SceneHost, SceneHostOptions } from "../fakes/sceneHost";
import { Disposable, FakeWebviewView, Uri } from "../fakes/vscode";

const noEvents = { attach: () => undefined } as unknown as SceneEventDirector;
const EXTENSION_URI = Uri.file("/extension") as unknown as vscode.Uri;
const noSessions = { turnStatuses: () => new Map(), onDidChange: () => new Disposable() };
const noFocus = { focusedSessionId: () => undefined, onDidChange: () => new Disposable() };
const djauntProvider = () =>
  new DragonPanelProvider({ extensionUri: EXTENSION_URI, sceneEvents: noEvents, liveMonitor: noSessions, sessionFocus: noFocus });
const djauntScene = (options?: SceneHostOptions) => new SceneHost((view) => djauntProvider().resolveWebviewView(view), options);
const coreScene = (options?: SceneHostOptions) => new SceneHost((view) => new CorePanelProvider(noEvents).resolveWebviewView(view), options);

function resolvedView(provider: vscode.WebviewViewProvider): FakeWebviewView {
  const view = new FakeWebviewView();
  void provider.resolveWebviewView(view as unknown as vscode.WebviewView, {} as vscode.WebviewViewResolveContext, {} as vscode.CancellationToken);
  return view;
}

function contentSecurityPolicy(html: string): { policy: string; nonce: string } {
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)![1];
  const nonce = /'nonce-([^']*)'/.exec(policy)![1];
  return { policy, nonce };
}

describe("decorative scene media", () => {
  it("keeps Core's page closed to every file", () => {
    const view = resolvedView(new CorePanelProvider(noEvents));
    const { policy, nonce } = contentSecurityPolicy(view.webview.html);
    expect(policy).toBe(`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`);
    expect(view.webview.options).toEqual({ enableScripts: true, localResourceRoots: [] });
    expect(view.webview.html).not.toContain('id="backdrop"');
  });

  it("lets Djaunt load only the helmet folder from the webview's own source", () => {
    const view = resolvedView(djauntProvider());
    const { policy, nonce } = contentSecurityPolicy(view.webview.html);
    expect(policy).toBe(`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}' fake-csp; connect-src fake-csp;`);
    const { localResourceRoots } = view.webview.options as { localResourceRoots: Uri[] };
    expect(localResourceRoots.map((root) => root.fsPath)).toEqual(["/extension/media/helmet"]);
    expect(view.webview.html).toContain(`<script src="file:///extension/media/helmet/viewer.js" nonce="${nonce}"></script>`);
  });
});

function framesIn(scene: SceneHost, seconds: number): number {
  const before = scene.frameTimes.length;
  scene.play(seconds);
  return scene.frameTimes.length - before;
}

async function sceneOnBattery(battery: FakeBattery): Promise<SceneHost> {
  const scene = djauntScene({ getBattery: async () => battery });
  await settle();
  scene.play(0.5);
  return scene;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function expectFramesPerSecond(scene: SceneHost, expected: number): void {
  const perSecond = framesIn(scene, 2) / 2;
  expect(Math.abs(perSecond - expected)).toBeLessThanOrEqual(1);
}

describe("decorative scene pacing", () => {
  it("draws about 30 times a second without a battery API", async () => {
    const scene = djauntScene();
    await settle();
    expectFramesPerSecond(scene, 30);
  });

  it("keeps its rate when the browser runs a frame at once with an old time", async () => {
    const battery = new FakeBattery(true);
    const scene = djauntScene({ immediateFrames: true, getBattery: async () => battery });
    await settle();
    expectFramesPerSecond(scene, 30);
    battery.setCharging(false);
    scene.play(0.5);
    expectFramesPerSecond(scene, 15);
  });

  it("keeps the normal rate when the battery API rejects", async () => {
    const scene = djauntScene({ getBattery: () => Promise.reject(new Error("not allowed")) });
    await settle();
    expectFramesPerSecond(scene, 30);
  });

  it("draws about 15 times a second on battery and follows the charger", async () => {
    const battery = new FakeBattery(false);
    const scene = await sceneOnBattery(battery);
    expectFramesPerSecond(scene, 15);
    battery.setCharging(true);
    scene.play(0.5);
    expectFramesPerSecond(scene, 30);
    battery.setCharging(false);
    scene.play(0.5);
    expectFramesPerSecond(scene, 15);
  });

  it("stops while hidden and draws again when shown", () => {
    const scene = djauntScene();
    scene.play(1);
    scene.setHidden(true);
    expect(framesIn(scene, 5)).toBe(0);
    scene.setHidden(false);
    expectFramesPerSecond(scene, 30);
  });

  it("runs one loop however fast the view hides and shows", () => {
    const scene = djauntScene();
    for (let round = 0; round < 40; round++) {
      scene.setHidden(true);
      scene.play(0.003);
      scene.setHidden(false);
      scene.setHidden(false);
      scene.play(0.007);
    }
    expectFramesPerSecond(scene, 30);
  });
});

// Each canvas call crosses to the GPU process, and thousands of them per frame are what made these views expensive.
describe("canvas calls per frame", () => {
  const busiestFrame = (scene: SceneHost, seconds: number) =>
    Math.max(...Array.from({ length: seconds * 10 }, () => scene.callsPerFrame(0.1)));

  it("stays under 50 through a whole Djaunt loop", () => {
    expect(busiestFrame(djauntScene(), 16)).toBeLessThan(50);
  });

  it("stays under 200 for the idle Core", () => {
    const secondsBeforeFirstCreature = 4.8;
    expect(busiestFrame(coreScene(), secondsBeforeFirstCreature)).toBeLessThan(200);
  });
});

function wordsPerFrame(scene: SceneHost, seconds = 0.5): number {
  scene.callsPerFrame(seconds);
  return (scene.calls.get("fillText") ?? 0) / scene.frameTimes.length;
}

describe("scene events", () => {
  // A fixed roll keeps the creatures that write letters away.
  const globals = { Math: Object.create(Math, { random: { value: () => 0.5 } }) };

  for (const kind of Object.keys(EVENT_SECONDS) as (keyof typeof EVENT_SECONDS)[]) {
    it(`plays ${kind} in both views and goes back to idle`, () => {
      for (const scene of [djauntScene({ globals }), coreScene({ globals })]) {
        scene.play(0.5);
        const wordsWhenIdle = wordsPerFrame(scene);
        scene.send({ type: "sceneEvent", kind, variant: 1 });
        expect(wordsPerFrame(scene, EVENT_SECONDS[kind])).toBeGreaterThan(wordsWhenIdle);
        scene.play(0.1);
        expect(wordsPerFrame(scene)).toBe(wordsWhenIdle);
      }
    });
  }
});

type HelmetPose = { jaw: number; position: number[] };

function fakeHelmetViewer(poses: HelmetPose[], options: { fails?: boolean } = {}) {
  const viewer = { draw: (pose: HelmetPose) => poses.push(pose) };
  return { HelmetViewer: { create: () => (options.fails ? Promise.reject(new Error("WebGL 2 is unavailable")) : Promise.resolve(viewer)) } };
}

describe("Djaunt helmet", () => {
  const widestJaw = (poses: HelmetPose[]) => Math.max(...poses.map((pose) => pose.jaw));

  it("talks while an agent works and stops once it is idle", async () => {
    const poses: HelmetPose[] = [];
    const scene = djauntScene({ windowProperties: fakeHelmetViewer(poses) });
    await settle();
    scene.play(1);
    expect(poses.length).toBeGreaterThan(20);
    const idleJaw = widestJaw(poses);
    poses.length = 0;
    scene.send({ type: "working", isWorking: true });
    scene.play(2);
    expect(widestJaw(poses)).toBeGreaterThan(idleJaw + 0.3);
    scene.send({ type: "working", isWorking: false });
    scene.play(2);
    poses.length = 0;
    scene.play(1);
    expect(widestJaw(poses)).toBeLessThan(idleJaw + 0.02);
  });

  it("keeps the view running when the helmet can't load", async () => {
    const scene = djauntScene({ windowProperties: fakeHelmetViewer([], { fails: true }) });
    await settle();
    expectFramesPerSecond(scene, 30);
  });

  it("keeps the 2D canvas under budget while the helmet draws", async () => {
    const scene = djauntScene({ windowProperties: fakeHelmetViewer([]) });
    await settle();
    scene.send({ type: "working", isWorking: true });
    const busiestFrame = Math.max(...Array.from({ length: 40 }, () => scene.callsPerFrame(0.1)));
    expect(busiestFrame).toBeLessThan(50);
  });
});
