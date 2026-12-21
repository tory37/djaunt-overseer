import { createHash } from "crypto";
import * as fs from "fs";
import { readCompleteLines } from "../../src/transcriptLines";
import { chatMessagesOfLine } from "./chatMessages";
import { CHAT_START_CURSOR, ChatMessage, ChatPage, PhoneAi, PhoneError } from "./phoneProtocol";

const NEWLINE_BYTE = 0x0a;
const READ_CHUNK_BYTES = 256 * 1024;
const MAX_PAGE_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_PAGE_CHARS = 512 * 1024;
const MAX_CATCH_UP_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGES_PER_BATCH = 100;
const PRIMING_PAGE_SIZE = 50;
const CURSOR_PATTERN = /^([0-9a-f]{8})-(\d{1,15})$/;

export interface Transcript {
  ai: PhoneAi;
  file: string;
}

interface TranscriptFile {
  tag: string;
  sizeBytes: number;
}

interface TranscriptSpan {
  line: string;
  startOffsetBytes: number;
  endOffsetBytes: number;
}

// Adds the files a message names. Resolving them needs the session's folder, so it is not part of reading a line.
export interface FileFinder {
  withFiles(messages: ChatMessage[], transcriptTag: string): Promise<ChatMessage[]>;
}

export type NewMessages = { kind: "none" } | { kind: "lost" } | { kind: "messages"; messages: ChatMessage[]; after: string };

// The tag changes when another file takes the transcript's place, so an old cursor never points into it.
async function inspect(file: string): Promise<TranscriptFile | undefined> {
  const stats = await fs.promises.stat(file, { bigint: true }).catch(() => undefined);
  if (stats === undefined) {
    return undefined;
  }
  const tag = createHash("sha256").update(`${stats.ino}:${stats.birthtimeNs}`).digest("hex").slice(0, 8);
  return { tag, sizeBytes: Number(stats.size) };
}

export function isCursor(value: string): boolean {
  return CURSOR_PATTERN.test(value);
}

function offsetOf(cursor: string, { tag, sizeBytes }: TranscriptFile): number | undefined {
  const [, cursorTag, offsetText] = CURSOR_PATTERN.exec(cursor) ?? [];
  const offsetBytes = Number(offsetText);
  return cursorTag === tag && offsetBytes <= sizeBytes ? offsetBytes : undefined;
}

// Yields the newest line first. A last line without its newline may be half written, so it is left out.
async function* linesBackFrom(file: string, endOffsetBytes: number): AsyncGenerator<TranscriptSpan> {
  const fileHandle = await fs.promises.open(file, "r");
  try {
    let chunkStartBytes = endOffsetBytes;
    let lineEndBytes: number | undefined;
    let laterParts: Buffer[] = [];
    while (chunkStartBytes > 0) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, chunkStartBytes));
      chunkStartBytes -= chunk.length;
      await fileHandle.read(chunk, 0, chunk.length, chunkStartBytes);
      let unread = chunk;
      for (let newlineIndex = unread.lastIndexOf(NEWLINE_BYTE); newlineIndex !== -1; newlineIndex = unread.lastIndexOf(NEWLINE_BYTE)) {
        const startOffsetBytes = chunkStartBytes + newlineIndex + 1;
        if (lineEndBytes !== undefined) {
          const line = Buffer.concat([unread.subarray(newlineIndex + 1), ...laterParts]).toString("utf8");
          yield { line, startOffsetBytes, endOffsetBytes: lineEndBytes };
        }
        laterParts = [];
        lineEndBytes = startOffsetBytes;
        unread = unread.subarray(0, newlineIndex);
      }
      laterParts = [unread, ...laterParts];
    }
    if (lineEndBytes !== undefined) {
      yield { line: Buffer.concat(laterParts).toString("utf8"), startOffsetBytes: 0, endOffsetBytes: lineEndBytes };
    }
  } finally {
    await fileHandle.close();
  }
}

export async function readChatPage(transcript: Transcript | undefined, before: string | undefined, limit: number, files?: FileFinder): Promise<ChatPage> {
  const file = transcript === undefined ? undefined : await inspect(transcript.file);
  if (transcript === undefined || file === undefined) {
    return { messages: [], before: null, after: CHAT_START_CURSOR };
  }
  const readFromBytes = before === undefined ? file.sizeBytes : offsetOf(before, file);
  if (readFromBytes === undefined) {
    throw new PhoneError("chatChanged", "The chat was replaced. Load it again.");
  }
  const messages: ChatMessage[] = [];
  let pageChars = 0;
  let pageStartBytes = 0;
  let pageEndBytes = 0;
  for await (const { line, startOffsetBytes, endOffsetBytes } of linesBackFrom(transcript.file, readFromBytes)) {
    const lineMessages = chatMessagesOfLine(transcript.ai, line, endOffsetBytes);
    messages.unshift(...lineMessages);
    pageChars += JSON.stringify(lineMessages).length;
    pageStartBytes = startOffsetBytes;
    pageEndBytes = Math.max(pageEndBytes, endOffsetBytes);
    if (messages.length >= limit || pageChars >= MAX_PAGE_CHARS || readFromBytes - startOffsetBytes >= MAX_PAGE_SCAN_BYTES) {
      break;
    }
  }
  return {
    messages: files === undefined ? messages : await files.withFiles(messages, file.tag),
    before: pageStartBytes === 0 ? null : `${file.tag}-${pageStartBytes}`,
    after: `${file.tag}-${pageEndBytes}`,
  };
}

export class ChatFollower {
  private isPrimed = false;

  constructor(private cursor: string) {}

  // Lost means the cursor can't be followed any more, so the phone loads the chat again.
  async readNew(transcript: Transcript | undefined, files?: FileFinder): Promise<NewMessages> {
    const file = transcript === undefined ? undefined : await inspect(transcript.file);
    if (transcript === undefined || file === undefined) {
      return { kind: this.cursor === CHAT_START_CURSOR ? "none" : "lost" };
    }
    const offsetBytes = this.cursor === CHAT_START_CURSOR ? 0 : offsetOf(this.cursor, file);
    if (offsetBytes === undefined || file.sizeBytes - offsetBytes > MAX_CATCH_UP_BYTES) {
      return { kind: "lost" };
    }
    if (!this.isPrimed && files !== undefined && offsetBytes > 0) {
      // After a host restart the folders the chat named before the cursor are unknown, so the page before it teaches them.
      await readChatPage(transcript, this.cursor, PRIMING_PAGE_SIZE, files).catch(() => undefined);
    }
    this.isPrimed = true;
    const messages: ChatMessage[] = [];
    let readToBytes = offsetBytes;
    if (file.sizeBytes > offsetBytes) {
      for await (const { line, endOffsetBytes } of readCompleteLines(transcript.file, offsetBytes)) {
        messages.push(...chatMessagesOfLine(transcript.ai, line, endOffsetBytes));
        readToBytes = endOffsetBytes;
        if (messages.length >= MAX_MESSAGES_PER_BATCH) {
          break;
        }
      }
    }
    this.cursor = `${file.tag}-${readToBytes}`;
    if (messages.length === 0) {
      return { kind: "none" };
    }
    return { kind: "messages", messages: files === undefined ? messages : await files.withFiles(messages, file.tag), after: this.cursor };
  }
}
