// Plays claude, codex or agy: it echoes typing as a prompt box does, and as claude it writes the files the real one would.
const fs = require("fs");
const path = require("path");

const [cli, home, logFile, ...args] = process.argv.slice(2);
const note = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ cli, pid: process.pid, cwd: process.cwd(), ...entry })}\n`);
const valueAfter = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
let sessionId = valueAfter("--session-id") ?? valueAfter("--resume") ?? valueAfter("resume");
const INPUTS = /\x1b\[200~([\s\S]*?)\x1b\[201~|\x1b|\x15|\r|\x7f|[^\x1b\x15\r\x7f]+/g;
const QUESTION = "Allow this command? yes\r\n\u276f 1. Yes\r\n  2. No";
const firstPrompt = args.at(-1) ?? "";
const asksAtErase = firstPrompt.includes("ask-when-marker-erased");
let isAskingPermission = firstPrompt.includes("ask-permission");
const sessionFile = path.join(home, ".claude", "sessions", `${process.pid}.json`);
const transcriptDir = path.join(home, ".claude", "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));

function setStatus(status) {
  if (cli === "claude") {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, sessionId, cwd: process.cwd(), kind: "interactive", status }));
  }
}

function writeMessage(type, text) {
  if (cli === "claude") {
    fs.mkdirSync(transcriptDir, { recursive: true });
    const message = { role: type, content: [{ type: "text", text }] };
    const record = { type, timestamp: new Date().toISOString(), cwd: process.cwd(), message };
    fs.appendFileSync(path.join(transcriptDir, `${sessionId}.jsonl`), `${JSON.stringify(record)}\n`);
  }
}

function submit(prompt) {
  note({ submitted: prompt });
  if (prompt === "/exit") {
    fs.rmSync(sessionFile, { force: true });
    process.exit(0);
  }
  if (prompt.startsWith("/clear ")) {
    sessionId = prompt.slice("/clear ".length);
    setStatus("idle");
    return;
  }
  writeMessage("user", prompt);
  setStatus("busy");
  if (!prompt.includes("stay busy")) {
    writeMessage("assistant", `Answer to ${prompt}`);
    setStatus("idle");
  }
}

note({ args });
setStatus("idle");
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdout.write(`\x1b[?2004h\u276f yes\r\nan earlier answer\r\n${isAskingPermission ? QUESTION : "\u276f "}`);
let draft = "";
let drawnRows = 1;
let unread = "";

function drawDraft() {
  const up = drawnRows > 1 ? `\x1b[${drawnRows - 1}A` : "";
  const shown = `\u276f ${draft.replace(/\n/g, " ")}`;
  process.stdout.write(`${up}\r\x1b[J${shown}`);
  drawnRows = Math.ceil(shown.length / process.stdout.columns);
}

function receive(key, pasted) {
  if (isAskingPermission) {
    return;
  }
  if (key === "\x7f" && asksAtErase) {
    isAskingPermission = true;
    process.stdout.write(`\r\x1b[2K${QUESTION}`);
  } else if (key === "\x15") {
    draft = "";
    drawDraft();
  } else if (key === "\x7f") {
    draft = draft.slice(0, -1);
    drawDraft();
  } else if (key === "\x1b") {
    setStatus("idle");
    note({ isStopped: true });
  } else if (key === "\r") {
    process.stdout.write("\r\n\u276f ");
    drawnRows = 1;
    const prompt = draft;
    draft = "";
    submit(prompt);
  } else {
    draft += (pasted ?? key).replace(/\r/g, "\n");
    drawDraft();
  }
}

process.stdin.on("data", (typed) => {
  note({ typed });
  unread += typed;
  // A long paste arrives in parts.
  if (unread.lastIndexOf("\x1b[200~") > unread.lastIndexOf("\x1b[201~")) {
    return;
  }
  const keys = unread.matchAll(INPUTS);
  unread = "";
  for (const [key, pasted] of keys) {
    receive(key, pasted);
  }
});
