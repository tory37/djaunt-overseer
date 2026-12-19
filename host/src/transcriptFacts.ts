import * as fs from "fs";
import { BackgroundWorkKind, BackgroundWorkState, createBackgroundWorkState, foldBackgroundWork, inFlightTasks } from "../../src/backgroundWork";
import { readCompleteLines } from "../../src/transcriptLines";
import { BackgroundWork } from "./phoneProtocol";
import { parseObject } from "./protocol";

const LINES_PER_FOLD = 500;
const MODE_MARKER = '"permissionMode"';

interface ReadState {
  endOffsetBytes: number;
  work: BackgroundWorkState;
  permissionMode: string | undefined;
}

export interface TranscriptFacts {
  backgroundWork: BackgroundWork;
  permissionMode: string | undefined;
}

function unreadState(): ReadState {
  return { endOffsetBytes: 0, work: createBackgroundWorkState(), permissionMode: undefined };
}

// Remembers how far it read, so a long wait reads only what was added.
export class TranscriptFactsReader {
  private state = unreadState();

  constructor(private readonly file: string) {}

  async read(): Promise<TranscriptFacts> {
    const { size } = await fs.promises.stat(this.file);
    if (size < this.state.endOffsetBytes) {
      this.state = unreadState();
    }
    const { state } = this;
    let lines: string[] = [];
    const foldLines = (): void => {
      state.work = foldBackgroundWork(state.work, lines);
      lines = [];
    };
    for await (const { line, endOffsetBytes } of readCompleteLines(this.file, state.endOffsetBytes)) {
      lines.push(line);
      state.endOffsetBytes = endOffsetBytes;
      const permissionMode = line.includes(MODE_MARKER) ? parseObject(line)?.permissionMode : undefined;
      state.permissionMode = typeof permissionMode === "string" ? permissionMode : state.permissionMode;
      if (lines.length >= LINES_PER_FOLD) {
        foldLines();
      }
    }
    foldLines();
    const tasks = inFlightTasks(state.work, Date.now());
    const countOf = (kind: BackgroundWorkKind): number => tasks.filter((task) => task.kind === kind).length;
    return {
      backgroundWork: { subagents: countOf("subagent"), shells: countOf("shell"), monitors: countOf("monitor"), wakeups: countOf("wakeup") },
      permissionMode: state.permissionMode,
    };
  }
}
