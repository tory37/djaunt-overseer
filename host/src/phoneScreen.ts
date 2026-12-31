import { createHash } from "crypto";
import { HostSession } from "./hostSession";
import { PhoneError, ShownScreen } from "./phoneProtocol";
import { pause, withoutKeyPresses } from "./promptTyping";

const MAX_TYPED_CHARS = 4_000;
const CHANGE_WAIT_MS = 1_500;
const SETTLED_AFTER_MS = 250;
const POLL_MS = 50;
const SEQUENCE_BY_KEY = new Map([
  ["up", "\x1b[A"],
  ["down", "\x1b[B"],
  ["right", "\x1b[C"],
  ["left", "\x1b[D"],
  ["enter", "\r"],
  ["escape", "\x1b"],
  ["tab", "\t"],
  ["space", " "],
]);

type Screen = Pick<HostSession, "screen">;

export interface ScreenInput {
  screenId: string;
  typed: string;
}

export async function readShownScreen(session: Screen): Promise<ShownScreen> {
  const rows = (await session.screen()).text.split("\n").map((row) => row.trimEnd());
  const text = rows.join("\n").trimEnd();
  return { screenId: createHash("sha256").update(text).digest("hex").slice(0, 32), text };
}

// The next screen once it stands still, or the last one seen when that takes too long.
export async function screenAfter(session: Screen, earlierId: string): Promise<ShownScreen> {
  const deadlineMs = Date.now() + CHANGE_WAIT_MS;
  let shown = await readShownScreen(session);
  let shownSinceMs = Date.now();
  while (Date.now() < deadlineMs && (shown.screenId === earlierId || Date.now() - shownSinceMs < SETTLED_AFTER_MS)) {
    await pause(POLL_MS);
    const next = await readShownScreen(session);
    if (next.screenId !== shown.screenId) {
      shownSinceMs = Date.now();
    }
    shown = next;
  }
  return shown;
}

function typedText(value: unknown): string {
  const text = typeof value === "string" ? withoutKeyPresses(value) : "";
  if (text === "" || text.length > MAX_TYPED_CHARS || text.includes("\n")) {
    throw new PhoneError("badRequest", `Typed text is one line of up to ${MAX_TYPED_CHARS} characters`);
  }
  return text;
}

function pressedKey(value: unknown): string {
  const sequence = SEQUENCE_BY_KEY.get(value as string);
  if (sequence === undefined) {
    throw new PhoneError("badRequest", "There is no such key");
  }
  return sequence;
}

export function screenInputFrom({ screenId, key, text }: Record<string, unknown>): ScreenInput {
  const hasKey = key !== undefined && key !== null;
  const hasText = text !== undefined && text !== null;
  if (typeof screenId !== "string" || hasKey === hasText) {
    throw new PhoneError("badRequest", "Input needs the screenId it answers, and either a key or a text");
  }
  return { screenId, typed: hasKey ? pressedKey(key) : typedText(text) };
}
