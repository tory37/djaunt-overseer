import * as fs from "fs";
import * as path from "path";
import { agyBrainDir } from "../../src/agySessions";
import { codexSessionsDir } from "../../src/codexSessions";
import { encodeProjectDir, projectsDir } from "../../src/paths";
import { readCompleteLines } from "../../src/transcriptLines";
import { Transcript } from "./chatReader";
import { PhoneAi } from "./phoneProtocol";
import { parseObject } from "./protocol";

const TRANSCRIPT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES_TO_FOLDER = 200;

export interface CliHomes {
  claude: string;
  codex: string;
  agy: string;
}

async function newestOf(files: string[]): Promise<string | undefined> {
  let newest: { file: string; modifiedMs: number } | undefined;
  for (const file of files) {
    const modifiedMs = (await fs.promises.stat(file).catch(() => undefined))?.mtimeMs;
    if (modifiedMs !== undefined && modifiedMs > (newest?.modifiedMs ?? -1)) {
      newest = { file, modifiedMs };
    }
  }
  return newest?.file;
}

export class TranscriptFiles {
  private readonly knownFiles = new Map<string, string>();

  constructor(private readonly homes: CliHomes) {}

  async find(ai: PhoneAi, sessionId: string): Promise<Transcript | undefined> {
    if (!TRANSCRIPT_ID_PATTERN.test(sessionId)) {
      return undefined;
    }
    const knownFile = this.knownFiles.get(sessionId);
    const file = knownFile !== undefined && fs.existsSync(knownFile) ? knownFile : await this.search(ai, sessionId);
    if (file === undefined) {
      return undefined;
    }
    this.knownFiles.set(sessionId, file);
    return { ai, file };
  }

  // Claude finds a session only from the folder its project is named after, which a later cd doesn't change.
  async folderOf({ ai, file }: Transcript): Promise<string | undefined> {
    const projectName = path.basename(path.dirname(file));
    let lineCount = 0;
    for await (const { line } of readCompleteLines(file, 0)) {
      const record = parseObject(line);
      const folder = ai === "codex" ? (record?.payload as { cwd?: unknown } | undefined)?.cwd : record?.cwd;
      if (typeof folder === "string" && (ai !== "claude" || encodeProjectDir(folder) === projectName)) {
        return folder;
      }
      lineCount += 1;
      if (lineCount >= MAX_LINES_TO_FOLDER) {
        return undefined;
      }
    }
    return undefined;
  }

  private async search(ai: PhoneAi, sessionId: string): Promise<string | undefined> {
    if (ai === "agy") {
      return newestOf([path.join(agyBrainDir(this.homes.agy), sessionId, ".system_generated", "logs", "transcript.jsonl")]);
    }
    if (ai === "claude") {
      const projects = projectsDir(this.homes.claude);
      const projectNames = await fs.promises.readdir(projects).catch(() => []);
      return newestOf(projectNames.map((projectName) => path.join(projects, projectName, `${sessionId}.jsonl`)));
    }
    const rollouts = codexSessionsDir(this.homes.codex);
    const rolloutNames = await fs.promises.readdir(rollouts, { recursive: true }).catch(() => []);
    return newestOf(rolloutNames.filter((rolloutName) => rolloutName.endsWith(`-${sessionId}.jsonl`)).map((rolloutName) => path.join(rollouts, rolloutName)));
  }
}
