import { comicUsageCss } from "./comicWebviewStyles";
import { MINUTE_MS } from "./usageLimits";

export function usageHtml(nonce: string, cspSource: string, mediaUri: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Usage</title>
<style nonce="${nonce}">
  body {
    margin: 0;
    padding: 0;
    color: var(--vscode-sideBar-foreground, var(--vscode-foreground));
    background: var(--vscode-sideBar-background);
    font: var(--vscode-font-size, 13px)/1.3 var(--vscode-font-family);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  main { padding-inline: clamp(8px, 4vw, 12px); }
  main:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  section { display: grid; gap: 8px; padding-block: 12px; }
  section + section { border-top: 1px solid var(--vscode-charts-lines, var(--vscode-widget-border)); }
  header, .pair {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0 8px;
  }
  h2, h3, p { font: inherit; margin: 0; }
  h2, h3, .amount { font-weight: 600; }
  h2 { font-size: 1.08em; }
  h3 { font-size: .95em; }
  .detail, p { color: var(--vscode-descriptionForeground); }
  .detail { font-size: .92em; }
  .old { color: var(--vscode-editorWarning-foreground, currentColor); font-weight: 600; }
  .window { display: grid; gap: 4px; }
  .claude { --fill: var(--vscode-charts-orange); }
  .codex { --fill: var(--vscode-charts-blue); }
  .agy { --fill: var(--vscode-charts-green); }
  .track {
    height: 4px;
    background: var(--vscode-charts-lines, color-mix(in srgb, currentColor 18%, transparent));
    border-radius: 2px;
    overflow: hidden;
  }
  .fill { height: 100%; background: var(--fill, currentColor); }
  body:is(.vscode-high-contrast, .vscode-high-contrast-light) {
    .track { background: transparent; outline: 1px solid currentColor; }
    .fill { background: currentColor; }
    section + section { border-color: currentColor; }
    .old { color: inherit; }
  }
  @media (forced-colors: active) {
    .track { outline: 1px solid CanvasText; }
    .fill { forced-color-adjust: none; background: CanvasText; }
  }
  #status { padding: 8px; }
  #status:not(.loading) { position: absolute; padding: 0; clip-path: inset(50%); }
${comicUsageCss(mediaUri)}
</style>
</head>
<body>
<p id="status" class="loading" role="status">Loading usage…</p>
<main tabindex="0" aria-label="Usage limits"></main>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const minuteMs = ${MINUTE_MS};
  const minutesPerDay = 24 * 60;
  const names = { claude: "Claude", codex: "GPT", agy: "Antigravity" };
  const main = document.querySelector("main");
  const statusLine = document.getElementById("status");
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
  const clocks = [];

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function gapMessage(ai, gap) {
    const name = names[ai];
    switch (gap) {
      case "noData": return ai === "claude"
        ? "Claude usage comes only from Claude sessions run through Overseer Mobile."
        : "No usage data from this PC yet.";
      case "notInstalled": return name + " isn’t installed on this PC.";
      case "tooOld": return "Update the " + name + " CLI on this PC.";
      case "failed": return "The PC couldn’t read " + name + " usage.";
      default: return "Usage is unavailable for " + name + ".";
    }
  }

  function windowName(row) {
    if (row.kind === "weekly") return "Weekly";
    const minutes = row.windowMinutes;
    const parts = [
      [Math.floor(minutes / minutesPerDay), "day"],
      [Math.floor(minutes / 60) % 24, "hour"],
      [minutes % 60, "minute"],
    ];
    return parts.filter(([count]) => count > 0)
      .map(([count, unit]) => count + " " + unit + (count === 1 ? "" : "s")).join(" ");
  }

  function resetTime(timestamp, now) {
    const reset = new Date(timestamp);
    const time = timeFormat.format(reset);
    if (reset.toDateString() === now.toDateString()) return time;
    const nextWeek = new Date(now);
    nextWeek.setHours(0, 0, 0, 0);
    nextWeek.setDate(nextWeek.getDate() + 7);
    const day = reset < nextWeek ? weekdayFormat : dateFormat;
    return day.format(reset) + " " + time;
  }

  function ageLabel(minutes) {
    if (minutes >= minutesPerDay) return "Old · " + Math.floor(minutes / minutesPerDay) + "d ago";
    if (minutes >= 60) return "Old · " + Math.floor(minutes / 60) + "h ago";
    if (minutes > 0) return "Updated " + minutes + "m ago";
    return "Updated just now";
  }

  function ageNode(measuredAtMs) {
    const node = element("span");
    clocks.push(now => {
      const minutes = Math.floor((now - measuredAtMs) / minuteMs);
      const label = ageLabel(minutes);
      if (node.textContent !== label) {
        node.textContent = label;
        node.className = minutes >= 60 ? "detail old" : "detail";
      }
    });
    return node;
  }

  function limitWindow(ai, row, commonAge) {
    const name = windowName(row);
    const label = [names[ai], row.group, name].filter(Boolean).join(", ");
    const used = row.usedPercent;
    const hasValue = used != null;
    const block = element("div", "window");
    const line = element("div", "pair");
    line.setAttribute("aria-hidden", "true");
    line.append(element("span", "", name), element("span", "amount", hasValue ? used + "% used" : "Window reset"));
    block.append(line);
    if (hasValue) {
      block.setAttribute("role", "meter");
      block.setAttribute("aria-valuemin", "0");
      block.setAttribute("aria-valuemax", "100");
      block.setAttribute("aria-valuenow", used);
      block.setAttribute("aria-valuetext", used + " percent used");
      const track = element("div", "track");
      const fill = element("div", "fill");
      fill.style.width = used + "%";
      track.append(fill);
      block.append(track);
    } else {
      block.setAttribute("role", "group");
    }

    const details = element("div", "pair");
    details.setAttribute("aria-hidden", "true");
    const reset = hasValue && row.resetsAtMs != null ? element("span", "detail") : null;
    if (reset) details.append(reset);
    const age = commonAge || ageNode(row.measuredAtMs);
    if (!commonAge) details.append(age);
    if (reset || !commonAge) block.append(details);
    clocks.push(now => {
      const spoken = [label];
      if (!hasValue) spoken.push("window reset");
      if (reset) {
        const time = resetTime(row.resetsAtMs, now);
        const text = "Resets " + time;
        if (reset.textContent !== text) reset.textContent = text;
        spoken.push("resets at " + time);
      }
      spoken.push(age.textContent);
      block.setAttribute("aria-label", spoken.join(", "));
    });
    return block;
  }

  function section(ai, report) {
    const windows = report?.windows || [];
    const container = element("section", ai);
    const header = element("header");
    header.append(element("h2", "", names[ai]));
    container.append(header);
    if (!windows.length) {
      header.append(element("span", "detail", "Unavailable"));
      container.append(element("p", "", gapMessage(ai, report?.unavailable)));
      return container;
    }
    const firstTime = windows[0].measuredAtMs;
    const sameAge = windows.every(row => row.measuredAtMs === firstTime);
    const commonAge = sameAge ? ageNode(firstTime) : null;
    if (commonAge) header.append(commonAge);
    for (const [group, rows] of Map.groupBy(windows, row => row.group)) {
      if (group) container.append(element("h3", "", group));
      for (const row of rows) container.append(limitWindow(ai, row, commonAge));
    }
    return container;
  }

  function updateClocks() {
    const now = new Date();
    for (const update of clocks) update(now);
  }

  let lastReport;
  window.addEventListener("message", ({ data }) => {
    if (data?.type !== "state") return;
    const { usage, refreshing } = data;
    statusLine.className = usage ? "" : "loading";
    if (!usage) {
      statusLine.textContent = "Loading usage…";
      return;
    }
    statusLine.textContent = refreshing ? "Refreshing…" : "";
    const report = JSON.stringify(usage.ais);
    if (lastReport === report) {
      updateClocks();
      return;
    }
    lastReport = report;
    const scrollTop = window.scrollY;
    clocks.length = 0;
    main.replaceChildren(...Object.keys(names).map(ai => section(ai, usage.ais.find(item => item.ai === ai))));
    updateClocks();
    window.scrollTo(0, scrollTop);
  });
  setInterval(updateClocks, minuteMs / 2);
  vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}
