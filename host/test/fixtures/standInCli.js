// Plays claude, codex or agy: it echoes typing as a prompt box does, and as claude it writes the files the real one would.
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const [cli, home, logFile, ...args] = process.argv.slice(2);
const note = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ cli, pid: process.pid, cwd: process.cwd(), ...entry })}\n`);
const valueAfter = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
let sessionId = valueAfter("--session-id") ?? valueAfter("--resume") ?? valueAfter("resume");
const INPUTS = /\x1b\[200~([\s\S]*?)\x1b\[201~|\x1b\[[AB]|\x1b|\x03|\x15|\r|\x7f|[^\x1b\x03\x15\r\x7f]+/g;
const QUESTION = "Allow this command? yes\r\n\u276f 1. Yes\r\n  2. No";
const firstPrompt = args.at(-1) ?? "";
const asksAtErase = firstPrompt.includes("ask-when-marker-erased");
let isAskingPermission = firstPrompt.includes("ask-permission");
const sessionFile = path.join(home, ".claude", "sessions", `${process.pid}.json`);
const transcriptDir = path.join(home, ".claude", "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));

const TOOL_PROMPT = /^use-tool (\S+)$/;
// Works for so many milliseconds, and then rests or takes the named state.
const WORK_PROMPT = /^work (\d+)(?: (\w+))?$/;
// Claude ignores an allow for these that brings no input of its own.
const TOOLS_THAT_NEED_INPUT = ["AskUserQuestion", "ExitPlanMode"];
// Set by a test that runs it outside the host: "polite" or "stubborn", which ignores Ctrl+C.
const outsideManner = process.env.STAND_IN_OUTSIDE;
const EXIT_PRESSES_WITHIN_MS = 800;
let openTool;
let status;
let lastExitPressMs = 0;

function processStart() {
  const command = `(Get-Process -Id ${process.pid}).StartTime.ToFileTimeUtc()`;
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8", windowsHide: true }).trim();
}

const outsideFields = outsideManner === undefined ? {} : { procStart: processStart(), entrypoint: "cli" };

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Two of these on one transcript at any time would show up here.
function otherWriters() {
  const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n") : [];
  const writers = lines.filter(Boolean).map((line) => JSON.parse(line)).filter(({ writes }) => writes !== undefined && writes === sessionId);
  return writers.map(({ pid }) => pid).filter(isAlive);
}

function setStatus(newStatus) {
  status = newStatus;
  if (cli === "claude") {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, sessionId, cwd: process.cwd(), kind: "interactive", status, ...outsideFields }));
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

function exit() {
  fs.rmSync(sessionFile, { force: true });
  note({ hasExited: true });
  process.exit(0);
}

// As Claude does: it stops a turn first, then clears a draft, and leaves on two presses in a row.
function pressCtrlC() {
  if (outsideManner === "stubborn") {
    return;
  }
  if (status === "busy") {
    setStatus("idle");
    note({ isStopped: true });
  } else if (draft !== "") {
    draft = "";
    drawDraft();
  } else if (Date.now() - lastExitPressMs < EXIT_PRESSES_WITHIN_MS) {
    exit();
  } else {
    lastExitPressMs = Date.now();
  }
}

// Claude's own model menu. A test asks for the question about a cached chat, or for a menu the host doesn't know, with a file in the home folder.
const MODEL_ROWS = ["Default (recommended)  Opus 5.6", "Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5 \u2714"];
let modelMenu;

function drawModelMenu() {
  const isUnknown = fs.existsSync(path.join(home, "model-menu-changed"));
  const name = MODEL_ROWS[modelMenu.index].replace(" \u2714", "");
  const lines = modelMenu.isConfirming
    ? ["  Switch model?", "  Your next response will be slower and use more tokens", `  \u276f 1. Yes, switch to ${name}`, "    2. No, go back", "  enter to confirm \u00b7 esc to cancel"]
    : [
        "  Select model",
        ...MODEL_ROWS.map((row, index) => `  ${index === modelMenu.index ? "\u276f" : " "} ${index + 1}.  ${row}   For some work`),
        `  \u2191/\u2193 to navigate \u00b7 ${isUnknown ? "o to use it once" : "s to use this session only"} \u00b7 enter to save \u00b7 esc to cancel`,
      ];
  process.stdout.write(`\x1b[2J\x1b[H\u276f /model\r\n${lines.join("\r\n")}`);
}

function closeModelMenu(answer) {
  modelMenu = undefined;
  setStatus("idle");
  process.stdout.write(`\x1b[2J\x1b[H\u276f /model\r\n${answer}\r\n\u276f `);
}

function finishModelSwitch(scope) {
  const name = MODEL_ROWS[modelMenu.index].replace(" \u2714", "");
  note({ model: name, scope });
  closeModelMenu(`  \u23bf  Set model to ${name}${scope === "session" ? " for this session only" : " and saved as your default for new sessions"}`);
}

function receiveModelKey(key) {
  if (key === "\x1b") {
    if (modelMenu.isConfirming) {
      modelMenu.isConfirming = false;
      drawModelMenu();
    } else {
      closeModelMenu("  \u23bf  Kept the model");
    }
  } else if (modelMenu.isConfirming) {
    if (key === "\r") {
      finishModelSwitch(modelMenu.scope);
    }
  } else if (key === "\x1b[A" || key === "\x1b[B") {
    modelMenu.index = Math.min(MODEL_ROWS.length - 1, Math.max(0, modelMenu.index + (key === "\x1b[A" ? -1 : 1)));
    drawModelMenu();
  } else if (key === "s" || key === "\r") {
    modelMenu.scope = key === "s" ? "session" : "default";
    modelMenu.isConfirming = fs.existsSync(path.join(home, "chat-is-cached"));
    if (modelMenu.isConfirming) {
      drawModelMenu();
    } else {
      finishModelSwitch(modelMenu.scope);
    }
  }
}

function submit(prompt) {
  note({ submitted: prompt });
  if (prompt === "/model") {
    modelMenu = { index: MODEL_ROWS.length - 1, isConfirming: false };
    setStatus("waiting");
    drawModelMenu();
    return;
  }
  if (TOOL_PROMPT.test(prompt)) {
    useTool(TOOL_PROMPT.exec(prompt)[1]);
    return;
  }
  if (WORK_PROMPT.test(prompt)) {
    const [, workMs, endStatus = "idle"] = WORK_PROMPT.exec(prompt);
    setStatus("busy");
    setTimeout(() => setStatus(endStatus), Number(workMs));
    return;
  }
  if (prompt === "/exit") {
    exit();
  }
  if (prompt === "/background") {
    setStatus("shell");
    return;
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

// As Claude and Codex ask before they start in a folder for the first time, drawn again in place for each key. Claude starts on No, Codex on yes.
const asksForTrust = fs.existsSync(path.join(process.cwd(), ".untrusted"));
let trustChoice = asksForTrust ? (cli === "codex" ? "yes" : "no") : undefined;
const trustWarning = asksForTrust ? fs.readFileSync(path.join(process.cwd(), ".untrusted"), "utf8").split("\n").filter(Boolean) : [];

function drawCodexTrustQuestion() {
  const choice = (name, text) => `${trustChoice === name ? "\u203a" : " "} ${text}`;
  const meaning = [
    "  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings",
    "  can run code automatically, even without a model request. Continue only if you trust these files. Your trust",
    "  decision will be saved.",
  ];
  const choices = [choice("yes", "1. Trust and continue"), choice("no", "2. Back to Agent Command Center")];
  const lines = ["  Folder access", `  ${process.cwd()}`, "", ...meaning, "", ...trustWarning, ...choices, "", "  enter continue \u00b7 esc back \u00b7 ctrl+c quit"];
  process.stdout.write(`\x1b[2J\x1b[H${lines.join("\r\n")}`);
}

// Codex names its chat only now, long after its launch.
function startCodexChat() {
  const now = new Date();
  const hexTime = now.getTime().toString(16).padStart(12, "0");
  const id = `${hexTime.slice(0, 8)}-${hexTime.slice(8)}-7a1b-8a1b-0a1b2c3d4e5f`;
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0"));
  const directory = path.join(home, ".codex", "sessions", ...day);
  fs.mkdirSync(directory, { recursive: true });
  const record = { timestamp: now.toISOString(), type: "session_meta", payload: { id, cwd: process.cwd(), originator: "codex-tui" } };
  fs.writeFileSync(path.join(directory, `rollout-${id}.jsonl`), `${JSON.stringify(record)}\n`);
}

function drawTrustQuestion() {
  if (cli === "codex") {
    drawCodexTrustQuestion();
    return;
  }
  const choice = (name, text) => ` ${trustChoice === name ? "\u276f" : " "} ${text}`;
  const lines = ["\u2500".repeat(40), " Trust this folder?", "", ` ${process.cwd()}`, "", " Files here can run code without asking. Learn more", "", ...trustWarning];
  const choices = [choice("no", "No, exit"), choice("yes", "Yes, I trust this folder"), "", " enter to confirm \u00b7 esc to cancel"];
  process.stdout.write(`\x1b[2J\x1b[H${[...lines, ...choices].join("\r\n")}`);
}

function receiveTrustKey(typed) {
  if (typed === "\x1b[B" || typed === "\x1b[A") {
    trustChoice = trustChoice === "no" ? "yes" : "no";
    drawTrustQuestion();
  } else if (typed === "\r") {
    note({ trust: trustChoice });
    if (trustChoice === "no") {
      process.exit(1);
    }
    trustChoice = undefined;
    process.stdout.write("\x1b[2J\x1b[H");
    begin();
    if (cli === "codex" && firstPrompt !== "") {
      startCodexChat();
    }
  }
}

function begin() {
  setStatus("idle");
  process.stdout.write(`\x1b[?2004h\u276f yes\r\nan earlier answer\r\n${isAskingPermission ? QUESTION : "\u276f "}`);
}

note({ writes: sessionId, otherWriters: otherWriters(), args, askKey: process.env.OVERSEER_ASK_KEY });
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
if (asksForTrust) {
  drawTrustQuestion();
} else {
  begin();
}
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
  if (key === "\x03") {
    pressCtrlC();
    return;
  }
  if (modelMenu !== undefined) {
    receiveModelKey(key);
    return;
  }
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
  if (trustChoice !== undefined) {
    receiveTrustKey(typed);
    return;
  }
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

if (args.includes("--resume") && fs.existsSync(path.join(home, "fail-resume"))) {
  exit();
}
if (TOOL_PROMPT.test(firstPrompt)) {
  submit(firstPrompt);
}
