import { describe, expect, it } from "vitest";
import { typePrompt } from "../src/promptTyping";
import { TerminalScreen } from "../src/screenMirror";

const COLS = 60;
const ROWS = 24;
const ECHO_DELAY_MS = 10;
const QUESTION = ["Do you want to run this command? yes / ok", "❯ 1. Yes", "  2. No, exit", "  exit code 1 👍 ..."];
const INPUTS = /\x1b\[200~([\s\S]*?)\x1b\[201~|\x15|\r|\x7f|[^\x1b\x15\r\x7f]+/g;

type Stage = "probe cleared" | "text typed" | "marker typed" | "marker erased";
type Wrap = (text: string) => string[];

function hardWrap(text: string): string[] {
  return Array.from({ length: Math.floor(text.length / COLS) + 1 }, (_, row) => text.slice(row * COLS, (row + 1) * COLS));
}

function wordWrap(text: string): string[] {
  const rows = [""];
  for (const word of text.split(/(?<= )/)) {
    if ((rows[rows.length - 1] + word).trimEnd().length > COLS - 4) {
      rows.push("  ");
    }
    rows[rows.length - 1] += word;
  }
  return rows;
}

// Draws a prompt box the way the CLIs do, and can put a permission question in its place at any step.
class FakeCli {
  readonly isStopping = false;
  readonly submitted: string[] = [];
  readonly approvals: string[] = [];
  private draft = "";
  private clears = 0;
  private hasText = false;
  private isAsking = false;

  constructor(private readonly options: { history?: string[]; asksWhen?: Stage; wrap?: Wrap; collapsesPaste?: boolean; hasMenu?: boolean } = {}) {}

  type(input: string): void {
    setTimeout(() => {
      for (const match of input.matchAll(INPUTS)) {
        this.receive(match[0], match[1]);
      }
    }, ECHO_DELAY_MS);
  }

  async screen(): Promise<TerminalScreen> {
    const { history = [], wrap = hardWrap, hasMenu } = this.options;
    const menu = hasMenu && this.draft === "/exit" ? ["  /exit   Leave", "  /export  Save"] : ["  ? for shortcuts"];
    const box = ["─".repeat(COLS), ...wrap(`❯ ${this.draft.replace(/\n/g, " ")}`), "─".repeat(COLS), ...menu];
    const rows = [...history, ...(this.isAsking ? QUESTION : box)];
    return { text: rows.slice(-ROWS).join("\n"), isPasteBracketed: true };
  }

  private receive(key: string, pasted: string | undefined): void {
    const stage = this.stageOf(key);
    this.isAsking ||= stage !== undefined && stage === this.options.asksWhen;
    if (this.isAsking) {
      if (pasted === undefined && /^[\r1-9]$/.test(key)) {
        this.approvals.push(key);
      }
    } else if (key === "\x15") {
      this.draft = "";
    } else if (key === "\x7f") {
      this.draft = this.draft.slice(0, -1);
    } else if (key === "\r") {
      this.submitted.push(this.draft);
      this.draft = "";
    } else {
      this.draft += this.options.collapsesPaste && pasted !== undefined ? "[Pasted text #2 +3 lines]" : (pasted ?? key).replace(/\r/g, "\n");
    }
  }

  private stageOf(key: string): Stage | undefined {
    if (key === "\x15") {
      this.clears += 1;
      return this.clears === 2 ? "probe cleared" : undefined;
    }
    if (this.clears < 2) {
      return undefined;
    }
    if (key === "\x7f") {
      return "marker erased";
    }
    const stage = this.hasText ? "marker typed" : "text typed";
    this.hasText = true;
    return stage;
  }
}

async function typeInto(cli: FakeCli, prompt: string): Promise<boolean> {
  const isSent = await typePrompt({ session: cli, signal: new AbortController().signal }, prompt);
  // The last key is still on its way.
  await new Promise((resolve) => setTimeout(resolve, ECHO_DELAY_MS * 5));
  return isSent;
}

describe("typing a prompt", () => {
  const stages: Stage[] = ["probe cleared", "text typed", "marker typed", "marker erased"];
  const prompts = ["yes", "ok", "1", "1. Yes", "/exit", "👍", "...", "?!", "first line\nyes"];

  it.each(stages)("never answers a question that appears when the %s, with the same text already on screen", async (asksWhen) => {
    const history = prompts.flatMap((prompt) => [`❯ ${prompt.replace("\n", " ")}`, "done: exit code 1"]);
    await Promise.all(
      prompts.map(async (prompt) => {
        const cli = new FakeCli({ history: history.slice(-12), asksWhen });
        expect([prompt, await typeInto(cli, prompt)]).toEqual([prompt, false]);
        expect([prompt, cli.approvals, cli.submitted]).toEqual([prompt, [], []]);
      }),
    );
  }, 60_000);

  it("sends short, emoji-only and punctuation-only prompts, also when the same text is already on screen", async () => {
    await Promise.all(
      prompts.map(async (prompt) => {
        const cli = new FakeCli({ history: [`❯ ${prompt}`, "done: exit code 1"], hasMenu: true });
        expect([prompt, await typeInto(cli, prompt)]).toEqual([prompt, true]);
        expect(cli.submitted).toEqual([prompt]);
      }),
    );
  }, 60_000);

  it("takes only a new collapsed paste for its own", async () => {
    const history = ["❯ [Pasted text #2 +3 lines]", "done"];
    const prompt = "a\nb\nc\nd";
    const cli = new FakeCli({ history, collapsesPaste: true });
    expect(await typeInto(cli, prompt)).toBe(true);
    expect(cli.submitted).toHaveLength(1);
    for (const asksWhen of stages.slice(1)) {
      const asking = new FakeCli({ history, collapsesPaste: true, asksWhen });
      expect(await typeInto(asking, prompt)).toBe(false);
      expect(asking.approvals).toEqual([]);
    }
  }, 60_000);

  it("isn't refused when a long prompt pushes the same text off the screen", async () => {
    const prompt = `${"fix the parser ".repeat(70)}and stop`;
    const history = Array.from({ length: 10 }, () => [`❯ ${prompt.slice(-50)}`, "  and stop"]).flat();
    for (const wrap of [hardWrap, wordWrap]) {
      const cli = new FakeCli({ history, wrap });
      expect(await typeInto(cli, prompt)).toBe(true);
      expect(cli.submitted).toEqual([prompt]);
    }
  }, 60_000);

  it("isn't refused at any prompt length around the end of a row", async () => {
    const lengths = Array.from({ length: COLS + 10 }, (_, length) => length + 1);
    await Promise.all(
      lengths.flatMap((length) =>
        [hardWrap, wordWrap].map(async (wrap) => {
          const prompt = "word and more text ".repeat(10).slice(0, length).trim();
          const cli = new FakeCli({ wrap });
          expect([length, wrap.name, await typeInto(cli, prompt)]).toEqual([length, wrap.name, true]);
        }),
      ),
    );
  }, 60_000);
});
