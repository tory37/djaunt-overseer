import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUsage, MINUTE_MS, UsageWindow } from "../../src/usageLimits";
import { usageHtml } from "../../src/usageWebview";

const now = new Date(2026, 2, 13, 8, 0);
const row: UsageWindow = {
  kind: "short", windowMinutes: 300, group: null, usedPercent: 68,
  resetsAtMs: new Date(2026, 2, 13, 14, 20).getTime(), measuredAtMs: now.getTime(),
};
const html = usageHtml("example", "test:", "media:");

// Run the shipped script with only text nodes and attributes available for outside values.
class FakeElement {
  children: FakeElement[] = [];
  attributes: Record<string, string> = {};
  style = {};
  textContent = "";
  className = "";

  constructor(readonly tag: string) {}
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  append(...children: FakeElement[]) { this.children.push(...children); }
  replaceChildren(...children: FakeElement[]) { this.children = children; }
  all(): FakeElement[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text() { return this.all().map(node => node.textContent).filter(Boolean).join(" "); }
}

function webview() {
  const main = new FakeElement("main");
  const status = new FakeElement("p");
  const postMessage = vi.fn();
  const scrollTo = vi.fn();
  const addEventListener = vi.fn();
  const script = html.match(/<script nonce="example">([\s\S]*?)<\/script>/)![1];
  runInNewContext(script, {
    acquireVsCodeApi: () => ({ postMessage }),
    document: {
      createElement: (tag: string) => new FakeElement(tag),
      querySelector: () => main,
      getElementById: () => status,
    },
    window: { addEventListener, scrollY: 84, scrollTo },
    Date, setInterval,
  });
  const receive = addEventListener.mock.calls[0][1];
  const send = (ais?: AiUsage[], refreshing = false) =>
    receive({ data: { type: "state", usage: ais && { readAtMs: Date.now(), ais }, refreshing } });
  const meters = () => main.all().filter(node => node.attributes.role === "meter");
  return { main, status, postMessage, scrollTo, send, meters };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

describe("Usage webview", () => {
  it("allows only nonce scripts and shows loading until a report arrives", () => {
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-example'");
    expect(html).not.toContain("unsafe-inline");
    const view = webview();
    expect(view.postMessage).toHaveBeenCalledWith({ type: "ready" });
    view.send();
    expect(view.status.textContent).toBe("Loading usage…");
    view.send([]);
    expect(view.status.textContent).toBe("");
  });

  it("keeps the last values during refresh and restores the scroll position", () => {
    const view = webview();
    view.send([{ ai: "claude", windows: [row], unavailable: null }], true);
    expect(view.status.textContent).toBe("Refreshing…");
    expect(view.main.text()).toContain("5 hours 68% used");
    expect(view.scrollTo).toHaveBeenCalledWith(0, 84);
    expect(view.meters()[0].attributes).toMatchObject({
      "aria-label": expect.stringMatching(/^Claude, 5 hours, resets at .+, Updated just now$/),
      "aria-valuenow": "68", "aria-valuetext": "68 percent used",
    });
  });

  it("uses local time and adds a weekday or date for later resets", () => {
    const view = webview();
    const times = [13, 14, 20].map(day => new Date(2026, 2, day, 14, 20));
    const windows = times.map(date => ({ ...row, resetsAtMs: date.getTime() }));
    view.send([{ ai: "codex", windows, unavailable: null }]);
    const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
    const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
    expect(view.meters().map(meter => meter.text())).toEqual([
      "5 hours 68% used Resets " + time.format(times[0]),
      "5 hours 68% used Resets " + weekday.format(times[1]) + " " + time.format(times[1]),
      "5 hours 68% used Resets " + date.format(times[2]) + " " + time.format(times[2]),
    ]);
  });

  it("ages different measurements independently without requesting another read", () => {
    const view = webview();
    const weekly = { ...row, kind: "weekly" as const, measuredAtMs: now.getTime() - 59 * MINUTE_MS };
    view.send([{ ai: "codex", windows: [row, weekly], unavailable: null }]);
    expect(view.main.text()).toContain("Updated 59m ago");
    vi.advanceTimersByTime(2 * MINUTE_MS);
    expect(view.main.text()).toContain("Updated 2m ago");
    expect(view.main.text()).toContain("Old · 1h ago");
    expect(view.meters()[1].attributes["aria-label"]).toMatch(/^GPT, Weekly, .+Old · 1h ago$/);
    expect(view.postMessage).toHaveBeenCalledTimes(1);
  });

  it("groups by literal model names, shares one age and shows the actual window length", () => {
    const group = '<img src=x onerror="run()">&</script>';
    const first = { ...row, group, windowMinutes: 1501, usedPercent: 63.25 };
    const view = webview();
    view.send([{ ai: "agy", windows: [first, { ...row, group: "Other" }, first], unavailable: null }]);
    expect(view.main.all().filter(node => node.tag === "h3").map(node => node.textContent)).toEqual([group, "Other"]);
    expect(view.main.text()).toContain("1 day 1 hour 1 minute 63.25% used");
    expect(view.main.text().match(/Updated just now/g)).toHaveLength(1);
    expect(view.meters()[1].attributes["aria-label"]).toContain(group);
    expect(view.main.all().find(node => node.className === "fill")?.style).toEqual({ width: "63.25%" });
    expect(html).not.toContain("innerHTML");
  });

  it("never draws a bar or a percentage for a reset window or a missing AI", () => {
    const view = webview();
    view.send([{ ai: "claude", windows: [{ ...row, usedPercent: null }], unavailable: null }]);
    expect(view.main.text()).toContain("5 hours Window reset");
    expect(view.main.text()).toContain("Usage is unavailable for GPT.");
    expect(view.main.text()).not.toMatch(/%|Resets/);
    expect(view.meters()).toHaveLength(0);
    expect(view.main.all().some(node => node.className === "track")).toBe(false);
  });

  it("keeps a measured zero and omits an unknown reset time", () => {
    const view = webview();
    view.send([{ ai: "codex", windows: [{ ...row, usedPercent: 0, resetsAtMs: null }], unavailable: null }]);
    expect(view.main.text()).toContain("0% used");
    expect(view.main.text()).not.toContain("Resets");
    expect(view.meters()[0].attributes["aria-valuenow"]).toBe("0");
  });

  it.each([
    ["claude", "noData", "Claude usage comes only from Claude sessions run through Overseer Mobile."],
    ["codex", "noData", "No usage data from this PC yet."],
    ["agy", "notInstalled", "Antigravity isn’t installed on this PC."],
    ["agy", "tooOld", "Update the Antigravity CLI on this PC."],
    ["agy", "failed", "The PC couldn’t read Antigravity usage."],
  ] as const)("explains %s %s without implying zero usage", (ai, unavailable, message) => {
    const view = webview();
    view.send([{ ai, windows: [], unavailable }]);
    expect(view.main.text()).toContain(message);
    expect(view.main.text()).not.toContain("%");
    expect(view.meters()).toHaveLength(0);
  });
});
