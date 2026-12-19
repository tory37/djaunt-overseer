// Plays claude, codex or agy: it echoes typing as a prompt box does, and as claude it writes the files the real one would.
const { spawn } = require("child_process");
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

const TOOL_PROMPT = /^use-tool (\S+)$/;
// Claude ignores an allow for these that brings no input of its own.
const TOOLS_THAT_NEED_INPUT = ["AskUserQuestion", "ExitPlanMode"];
let openTool;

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

function hookDecision(tool, output) {
  try {
    const { hookEventName, decision } = JSON.parse(output).hookSpecificOutput;
    const isIgnored = decision.behavior === "allow" && TOOLS_THAT_NEED_INPUT.includes(tool.toolName) && decision.updatedInput === undefined;
    return hookEventName === "PermissionRequest" && !isIgnored ? decision : undefined;
  } catch {
    return undefined;
  }
}

function closeTool(decidedBy, decision) {
  openTool.hook?.kill();
  openTool = undefined;
  note({ decidedBy, decision });
  setStatus("idle");
}

function showToolQuestion() {
  openTool.isShown = true;
  process.stdout.write(`\r\n${QUESTION}`);
  note({ isQuestionShown: true });
}

// Runs the hook as the Claude Code docs describe one with args: no shell, the request on stdin, and a decision only from exit code 0.
function useTool(name) {
  const tool = JSON.parse(fs.readFileSync(path.join(home, "tools", `${name}.json`), "utf8"));
  openTool = { isShown: false };
  setStatus("busy");
  const settingsFile = valueAfter("--settings");
  const [hook] = settingsFile === undefined ? [] : JSON.parse(fs.readFileSync(settingsFile, "utf8")).hooks.PermissionRequest[0].hooks;
  if (tool.isShownAtOnce || hook === undefined) {
    showToolQuestion();
  }
  if (hook === undefined) {
    return;
  }
  const hookProcess = spawn(hook.command, hook.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const thisTool = openTool;
  thisTool.hook = hookProcess;
  let output = "";
  const timeout = setTimeout(() => hookProcess.kill(), hook.timeout * 1000);
  hookProcess.stdout.on("data", (chunk) => (output += chunk));
  hookProcess.on("close", (code) => {
    clearTimeout(timeout);
    if (openTool !== thisTool) {
      return;
    }
    const decision = code === 0 ? hookDecision(tool, output) : undefined;
    note({ hookExit: code, hookOutput: output });
    if (decision !== undefined) {
      closeTool("hook", decision);
    } else if (!thisTool.isShown) {
      showToolQuestion();
    }
  });
  const input = { session_id: sessionId, cwd: process.cwd(), permission_mode: "default", hook_event_name: "PermissionRequest" };
  hookProcess.stdin.end(JSON.stringify({ ...input, tool_name: tool.toolName, tool_input: tool.toolInput }));
}

function submit(prompt) {
  note({ submitted: prompt });
  if (TOOL_PROMPT.test(prompt)) {
    useTool(TOOL_PROMPT.exec(prompt)[1]);
    return;
  }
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

note({ args, askKey: process.env.OVERSEER_ASK_KEY });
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
  if (openTool?.isShown) {
    if (key === "1" || key === "\r") {
      closeTool("terminal", "allow");
    } else if (key === "2" || key === "\x1b") {
      closeTool("terminal", "deny");
    }
    return;
  }
  if (openTool !== undefined && key === "\x1b") {
    closeTool("terminal", "stopped");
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

if (TOOL_PROMPT.test(firstPrompt)) {
  submit(firstPrompt);
}
