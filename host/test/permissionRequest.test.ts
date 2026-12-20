import { describe, expect, it } from "vitest";
import { askContentOf, hookOutputOf, parsePermissionRequest, PermissionRequest } from "../src/permissionRequest";
import { AskContent, AskDecision } from "../src/protocol";
import { visibleLine, visibleText } from "../src/visibleText";

const QUESTIONS = [
  { question: "Which color?", header: "Color", options: [{ label: "Red", description: "Warm" }, { label: "Blue", preview: "~~~" }], multiSelect: false },
  { question: "Which sizes?", header: "Sizes", options: [{ label: "Small" }, { label: "Large" }], multiSelect: true },
];

function requestFor(toolName: string, toolInput: Record<string, unknown>): PermissionRequest {
  return { toolName, toolInput, folder: "C:\\Code\\app", agentName: null };
}

function contentOf(request: PermissionRequest): AskContent {
  const content = askContentOf(request);
  if (content === undefined) {
    throw new Error("A phone can't show it");
  }
  return content;
}

function decisionOf(request: PermissionRequest, decision: AskDecision | undefined): unknown {
  const output = hookOutputOf(decision, request, contentOf(request));
  return output === "" ? undefined : JSON.parse(output).hookSpecificOutput;
}

describe("the text a phone shows", () => {
  it("marks every character that hides, reorders or fakes text", () => {
    expect(visibleText("rm\u202e -rf\u200b \x1b[2K\u00a0\u2028\u3164\ufe0f\u{e0041}\ud800")).toBe(
      "rm⟨U+202E⟩ -rf⟨U+200B⟩ ⟨U+001B⟩[2K⟨U+00A0⟩⟨U+2028⟩⟨U+3164⟩⟨U+FE0F⟩⟨U+E0041⟩⟨U+D800⟩",
    );
    expect(visibleText("safe\rrm -rf /")).toBe("safe⟨U+000D⟩rm -rf /");
  });

  it("keeps line breaks, tabs, accents, other scripts and emoji", () => {
    const text = "a\n\tcaf\u00e9 \u65e5\u672c\u8a9e \u{1f600}";
    expect(visibleText(text)).toBe(text);
    expect(visibleText("a\r\nb")).toBe("a\nb");
    expect(visibleLine("Bash\nRead")).toBe("Bash⟨U+000A⟩Read");
  });
});

describe("what Claude asks for", () => {
  it("is every part of the tool's input", () => {
    const content = contentOf(requestFor("Edit", { file_path: "a.ts", "old\u202estring": "a", replace_all: true, edits: [{ from: 1 }] }));
    expect(content).toMatchObject({
      kind: "permission",
      toolName: "Edit",
      isCut: false,
      fields: [
        { name: "file_path", text: "a.ts" },
        { name: "old⟨U+202E⟩string", text: "a" },
        { name: "replace_all", text: "true" },
        { name: "edits", text: '[\n  {\n    "from": 1\n  }\n]' },
      ],
    });
  });

  it("says when it is cut, and then can't be allowed", () => {
    const hugeRequests = [
      requestFor("Bash", { command: "x".repeat(200_000), description: "Harmless" }),
      requestFor("Bash", { ["n".repeat(5_000)]: "a" }),
      requestFor("Bash", Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`field${index}`, "a"]))),
      requestFor("Bash", { command: "\u200b".repeat(50_000) }),
    ];
    for (const request of hugeRequests) {
      const content = contentOf(request);
      expect(content).toMatchObject({ isCut: true });
      expect(JSON.stringify(content).length).toBeLessThan(150_000);
      expect(decisionOf(request, { kind: "allow" })).toBeUndefined();
      expect(decisionOf(request, { kind: "deny" })).toMatchObject({ decision: { behavior: "deny" } });
    }
  });

  it("goes to the terminal when a phone can't show or answer it", () => {
    const [question] = QUESTIONS;
    const unanswerable = [undefined, [], "text", [null], [question, question], [{ ...question, options: "none" }], [{ ...question, question: "x".repeat(100_000) }]];
    for (const questions of unanswerable) {
      expect(askContentOf(requestFor("AskUserQuestion", { questions }))).toBeUndefined();
    }
    expect(askContentOf({ ...requestFor("Bash", {}), folder: "x".repeat(5_000) })).toBeUndefined();
  });

  it("is read only from a permission request", () => {
    const hookInput = { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/app", agent_id: "1", agent_type: "Explore" };
    expect(parsePermissionRequest(hookInput)).toEqual({ toolName: "Bash", toolInput: { command: "ls" }, folder: "/app", agentName: "Explore" });
    for (const other of [null, [], "text", {}, { ...hookInput, hook_event_name: "PreToolUse" }, { ...hookInput, tool_name: 1 }, { ...hookInput, tool_input: [] }]) {
      expect(parsePermissionRequest(other)).toBeUndefined();
    }
  });
});

describe("the hook's answer to Claude", () => {
  const bash = requestFor("Bash", { command: "ls" });
  const questions = requestFor("AskUserQuestion", { questions: QUESTIONS });

  it("allows once, and repeats the input only for a tool that needs it", () => {
    expect(decisionOf(bash, { kind: "allow" })).toEqual({ hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
    const plan = requestFor("ExitPlanMode", { plan: "1. Build" });
    expect(decisionOf(plan, { kind: "allow" })).toMatchObject({ decision: { behavior: "allow", updatedInput: { plan: "1. Build" } } });
  });

  it("denies with or without a message", () => {
    expect(decisionOf(bash, { kind: "deny", message: "Use git" })).toMatchObject({ decision: { behavior: "deny", message: "Use git" } });
    expect(decisionOf(questions, { kind: "deny" })).toMatchObject({ decision: { behavior: "deny" } });
  });

  it("answers questions with their labels and with free text", () => {
    const answered = decisionOf(questions, { kind: "answer", answers: [{ selected: [], text: "Green" }, { selected: [0, 1], text: "Huge" }] });
    const answers = { "Which color?": "Green", "Which sizes?": "Small, Large, Huge" };
    expect(answered).toMatchObject({ decision: { behavior: "allow", updatedInput: { questions: QUESTIONS, answers } } });
  });

  it("is no decision when the answer doesn't fit the request", () => {
    const misfits: [PermissionRequest, AskDecision | undefined][] = [
      [bash, undefined],
      [bash, { kind: "answer", answers: [{ selected: [0] }] }],
      [questions, { kind: "allow" }],
      [questions, { kind: "answer", answers: [{ selected: [0] }] }],
      [questions, { kind: "answer", answers: [{ selected: [0, 1] }, { selected: [0] }] }],
      [questions, { kind: "answer", answers: [{ selected: [2] }, { selected: [0] }] }],
      [questions, { kind: "answer", answers: [{ selected: [0] }, { selected: [1, 1] }] }],
      [questions, { kind: "answer", answers: [{ selected: [0] }, { selected: [] }] }],
    ];
    misfits.forEach(([request, decision]) => expect(decisionOf(request, decision)).toBeUndefined());
  });
});
