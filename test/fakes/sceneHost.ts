import type * as vscode from "vscode";
import { FakeWebviewView } from "./vscode";

// Runs a decorative view's real generated script against a fake page, a fake clock, and a canvas that counts calls.

const DISPLAY_FRAME_MS = 1000 / 60;
const STALE_FRAME_MS = 11;
// These only add to a path inside the page. The GPU process hears about it once, at the stroke or fill.
const PATH_BUILDING_CALLS = new Set(["moveTo", "lineTo", "closePath", "rect", "arc", "ellipse"]);

type Handler = (argument?: unknown) => void;
type FakeCanvas = { width: number; height: number; clientWidth: number; clientHeight: number; getContext: () => unknown };

export interface SceneHostOptions {
  width?: number;
  height?: number;
  devicePixelRatio?: number;
  // As Chromium does when nothing else on the page moves: the frame runs at once, with a time from the past.
  immediateFrames?: boolean;
  getBattery?: () => Promise<unknown>;
  createCanvas?: (width: number, height: number) => unknown;
  globals?: Record<string, unknown>;
  windowProperties?: Record<string, unknown>;
}

export class FakeBattery {
  private readonly listeners: Handler[] = [];
  constructor(public charging: boolean) {}
  addEventListener(_type: string, listener: Handler): void {
    this.listeners.push(listener);
  }
  setCharging(charging: boolean): void {
    this.charging = charging;
    this.listeners.forEach((listener) => listener());
  }
}

export class SceneHost {
  readonly calls = new Map<string, number>();
  readonly frameTimes: number[] = [];
  readonly canvas: FakeCanvas;
  private readonly document: { hidden: boolean; [key: string]: unknown };
  private readonly documentListeners: Handler[] = [];
  private readonly windowListeners: Handler[] = [];
  private pending: { id: number; at: number; isFrame: boolean; run: Handler }[] = [];
  private readonly immediateFrames: boolean;
  private lastId = 0;
  private now = 0;

  constructor(attach: (view: vscode.WebviewView) => void, options: SceneHostOptions = {}) {
    const { width = 290, height = 205, devicePixelRatio = 1, getBattery, createCanvas = () => this.countingCanvas() } = options;
    this.immediateFrames = options.immediateFrames ?? false;
    const view = new FakeWebviewView();
    attach(view as unknown as vscode.WebviewView);
    const script = /<script nonce="[^"]*">([\s\S]*)<\/script>/.exec(view.webview.html)![1];

    this.canvas = createCanvas(width, height) as FakeCanvas;
    this.canvas.clientWidth = width;
    this.canvas.clientHeight = height;
    const labels = new Map<string, unknown>();
    this.document = {
      hidden: false,
      body: {},
      documentElement: {},
      getElementById: (id: string) => {
        if (id === "scene") return this.canvas;
        if (!labels.has(id)) labels.set(id, { style: {}, addEventListener: () => undefined });
        return labels.get(id);
      },
      createElement: () => createCanvas(1, 1),
      addEventListener: (_type: string, listener: Handler) => this.documentListeners.push(listener),
    };
    const globals: Record<string, unknown> = {
      document: this.document,
      window: { devicePixelRatio, addEventListener: (_type: string, listener: Handler) => this.windowListeners.push(listener), ...options.windowProperties },
      navigator: getBattery === undefined ? {} : { getBattery },
      performance: { now: () => this.now },
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      acquireVsCodeApi: () => ({ postMessage: () => undefined }),
      MutationObserver: class { observe(): void {} },
      ResizeObserver: class { constructor(private readonly onResize: Handler) {} observe(): void { this.onResize(); } },
      Path2D: class { moveTo(): void {} lineTo(): void {} closePath(): void {} },
      DOMPoint: class { constructor(readonly x: number, readonly y: number) {} },
      setTimeout: (run: Handler, delay: number) => this.schedule(this.now + delay, false, run),
      clearTimeout: (id: number) => this.cancel(id),
      requestAnimationFrame: (run: Handler) => this.schedule(this.immediateFrames ? this.now : (Math.floor(this.now / DISPLAY_FRAME_MS + 1e-6) + 1) * DISPLAY_FRAME_MS, true, run),
      cancelAnimationFrame: (id: number) => this.cancel(id),
      ...options.globals,
    };
    new Function(...Object.keys(globals), script)(...Object.values(globals));
  }

  // Plays the clock forward, firing timers and animation frames. A hidden page gets no animation frames.
  play(seconds: number): void {
    const end = this.now + seconds * 1000;
    for (;;) {
      const due = this.pending
        .filter((entry) => entry.at <= end && !(entry.isFrame && this.document.hidden))
        .sort((first, second) => first.at - second.at)[0];
      if (due === undefined) break;
      this.cancel(due.id);
      this.now = Math.max(this.now, due.at);
      if (due.isFrame) this.frameTimes.push(this.now);
      due.run(due.isFrame && this.immediateFrames ? this.now - STALE_FRAME_MS : this.now);
    }
    this.now = end;
  }

  setHidden(hidden: boolean): void {
    this.document.hidden = hidden;
    this.documentListeners.forEach((listener) => listener());
  }

  send(data: unknown): void {
    this.windowListeners.forEach((listener) => listener({ data }));
  }

  // Canvas calls per drawn frame over the next seconds, path building left out.
  callsPerFrame(seconds: number): number {
    this.calls.clear();
    this.frameTimes.length = 0;
    this.play(seconds);
    let total = 0;
    this.calls.forEach((count, name) => (total += PATH_BUILDING_CALLS.has(name) ? 0 : count));
    return total / this.frameTimes.length;
  }

  private schedule(at: number, isFrame: boolean, run: Handler): number {
    this.pending.push({ id: ++this.lastId, at, isFrame, run });
    return this.lastId;
  }

  private cancel(id: number): void {
    this.pending = this.pending.filter((entry) => entry.id !== id);
  }

  private countingCanvas(): FakeCanvas {
    const pixels = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
    const results: Record<string, (...args: number[]) => unknown> = {
      measureText: () => ({ width: 7 }),
      getTransform: () => ({ a: 1, e: 0, f: 0, transformPoint: (point: unknown) => point }),
      getImageData: (_x, _y, width, height) => pixels(width, height),
      createImageData: (width, height) => pixels(width, height),
      createLinearGradient: () => ({ addColorStop: () => undefined }),
    };
    const state: Record<string, unknown> = { fillStyle: "#000000" };
    const context = new Proxy(state, {
      get: (_target, key: string) => {
        if (key in state) return state[key];
        return (...args: number[]) => {
          this.calls.set(key, (this.calls.get(key) ?? 0) + 1);
          return results[key]?.(...args);
        };
      },
    });
    return { width: 0, height: 0, clientWidth: 0, clientHeight: 0, getContext: () => context };
  }
}
