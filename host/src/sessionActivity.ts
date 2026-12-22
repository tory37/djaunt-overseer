import * as fs from "fs";
import * as path from "path";
import { ContextUse, readClaudeContext, readClaudeModel } from "../../src/claudeLimits";
import { compactHookPaths, compactingSessionIds } from "../../src/compactHooks";
import { jsonObjectOf, parseJsonObject, percentOf } from "../../src/usageLimits";
import { PhoneAi } from "./phoneProtocol";
import { CliHomes, TranscriptFiles } from "./transcriptFiles";

// Codex writes the numbers after each answer, so they are near the end.
const CODEX_TAIL_BYTES = 256 * 1024;
const CODEX_TOKENS_MARKER = '"token_count"';
// The marker and Claude's own status are two files, written one after the other.
const MARKER_SETTLE_MS = 3_000;

export function codexContextOfLine(line: string): ContextUse | undefined {
  if (!line.includes(CODEX_TOKENS_MARKER)) {
    return undefined;
  }
  const payload = jsonObjectOf(parseJsonObject(line)?.payload);
  const info = jsonObjectOf(payload?.info);
  const tokens = jsonObjectOf(info?.last_token_usage)?.total_tokens;
  const windowTokens = info?.model_context_window;
  if (payload?.type !== "token_count" || typeof tokens !== "number" || typeof windowTokens !== "number" || windowTokens <= 0) {
    return undefined;
  }
  const usedPercent = percentOf((tokens / windowTokens) * 100);
  return usedPercent === undefined ? undefined : { usedPercent, tokens };
}

async function tailOf(file: string, sizeBytes: number): Promise<string> {
  const fileHandle = await fs.promises.open(file, "r");
  try {
    const tail = Buffer.alloc(Math.min(sizeBytes, CODEX_TAIL_BYTES));
    const { bytesRead } = await fileHandle.read(tail, 0, tail.length, sizeBytes - tail.length);
    return tail.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fileHandle.close();
  }
}

// Reads what the AIs write about their own chats. Antigravity writes nothing about its context.
export class ContextReader {
  private contexts = new Map<string, ContextUse>();
  private readonly codexReads = new Map<string, { sizeBytes: number; context: ContextUse | undefined }>();

  constructor(private readonly homes: CliHomes, private readonly transcripts: TranscriptFiles) {}

  of(sessionId: string): ContextUse | undefined {
    return this.contexts.get(sessionId);
  }

  async check(sessions: { sessionId: string; ai: PhoneAi }[]): Promise<void> {
    const contexts = new Map<string, ContextUse>();
    for (const { sessionId, ai } of sessions) {
      const context = await this.read(sessionId, ai).catch(() => this.contexts.get(sessionId));
      if (context !== undefined) {
        contexts.set(sessionId, context);
      }
    }
    this.contexts = contexts;
  }

  private async read(sessionId: string, ai: PhoneAi): Promise<ContextUse | undefined> {
    if (ai === "claude") {
      return readClaudeContext(this.homes.claude, sessionId);
    }
    const transcript = ai === "codex" ? await this.transcripts.find(ai, sessionId) : undefined;
    if (transcript === undefined) {
      return undefined;
    }
    const { size: sizeBytes } = await fs.promises.stat(transcript.file);
    const previous = this.codexReads.get(sessionId);
    if (previous?.sizeBytes === sizeBytes) {
      return previous.context;
    }
    const lines = (await tailOf(transcript.file, sizeBytes)).split("\n").reverse();
    const context = lines.map(codexContextOfLine).find((found) => found !== undefined) ?? previous?.context;
    this.codexReads.set(sessionId, { sizeBytes, context });
    return context;
  }
}

// Only Claude says which model a session uses.
export class ModelReader {
  private names = new Map<string, string>();

  constructor(private readonly claudeHome: string) {}

  of(sessionId: string): string | undefined {
    return this.names.get(sessionId);
  }

  async check(sessions: { sessionId: string; ai: PhoneAi }[]): Promise<void> {
    const names = new Map<string, string>();
    for (const { sessionId } of sessions.filter(({ ai }) => ai === "claude")) {
      const name = await readClaudeModel(this.claudeHome, sessionId);
      if (name !== undefined) {
        names.set(sessionId, name);
      }
    }
    this.names = names;
  }
}

// Claude's compact hooks mark a session that is compacting. A compaction that the user cancels runs no hook, but its turn ends.
export class CompactionWatch {
  private readonly markerDir: string;
  private compactingIds = new Set<string>();

  constructor(claudeHome: string) {
    this.markerDir = compactHookPaths(claudeHome).markerDir;
  }

  isCompacting(sessionId: string): boolean {
    return this.compactingIds.has(sessionId);
  }

  // Call before the statuses are read: an idle session then can't have started a compaction in between.
  markedIds(nowMs: number): Set<string> {
    return compactingSessionIds(this.markerDir, nowMs);
  }

  update(markedIds: Set<string>, statusOf: (sessionId: string) => string | undefined, nowMs: number): void {
    this.compactingIds = new Set([...markedIds].filter((sessionId) => statusOf(sessionId) === "busy"));
    for (const sessionId of markedIds) {
      if (statusOf(sessionId) === "idle") {
        this.removeLeftOver(path.join(this.markerDir, sessionId), nowMs);
      }
    }
  }

  // It would show the session's next turn as a compaction.
  private removeLeftOver(markerFile: string, nowMs: number): void {
    try {
      if (nowMs - fs.statSync(markerFile).mtimeMs > MARKER_SETTLE_MS) {
        fs.rmSync(markerFile);
      }
    } catch {
      // The hook removed it first.
    }
  }
}
