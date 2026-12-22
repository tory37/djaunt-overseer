import { HostSession } from "./hostSession";

const CLEAR_INPUT_LINE = "\x15";
const BACKSPACE = "\x7f";
const ENTER = "\r";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
// A prompt box shows these, and a permission question or menu does nothing with them.
const MARKERS = ["~^", "^~", "~=", "=~", "^=", "=^"];
const PROBE_WAIT_MS = 6_000;
const ECHO_WAIT_MS = 5_000;
const ERASE_WAIT_MS = 1_000;
const POLL_MS = 50;
// A CLI takes an Enter that comes right after other text as a line break in it.
const SUBMIT_DELAY_MS = 200;
const PROOF_ROUNDS = 3;
const PROMPT_END_CHARS = 24;
const CHARS_AFTER_PROMPT = 12;
const SCREEN_END = "\0";
const COLLAPSED_PASTE_AT_END = /\[Pasted[^\]]*\]$/i;
// Wrapping, box borders and invisible emoji parts differ between a prompt and the way a CLI draws it.
const LAYOUT_CHARACTERS = /[\s\u2500-\u257f\p{Cf}\p{Mn}]/gu;

export interface Typing {
  session: Pick<HostSession, "type" | "screen" | "isStopping">;
  // Aborted when the phone is cut off or Claude asks something, so nothing it sent is typed after that.
  signal: Pick<AbortSignal, "aborted">;
}

// Control characters are key presses to a terminal, so a prompt keeps only its line breaks.
export function withoutKeyPresses(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export function withoutLayout(text: string): string {
  return text.replace(LAYOUT_CHARACTERS, "");
}

function countOf(text: string, part: string): number {
  return text.split(part).length - 1;
}

export function pause(waitMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, waitMs));
}

async function shownText({ session }: Typing): Promise<string> {
  return withoutLayout((await session.screen()).text) + SCREEN_END;
}

async function waitForText(typing: Typing, isReached: (shown: string) => boolean, waitMs: number): Promise<string | undefined> {
  const { session, signal } = typing;
  const deadlineMs = Date.now() + waitMs;
  for (;;) {
    const shown = await shownText(typing);
    if (session.isStopping || signal.aborted) {
      return undefined;
    }
    if (isReached(shown)) {
      return shown;
    }
    if (Date.now() > deadlineMs) {
      return undefined;
    }
    await pause(POLL_MS);
  }
}

async function isAtPrompt(typing: Typing, marker: string, waitMs: number): Promise<boolean> {
  typing.session.type(marker);
  const marked = await waitForText(typing, (shown) => shown.includes(marker), waitMs);
  typing.session.type(CLEAR_INPUT_LINE);
  return marked !== undefined && (await waitForText(typing, (shown) => !shown.includes(marker), ECHO_WAIT_MS)) !== undefined;
}

// The prompt's end and the prompt sign or text just before it, where the marker stands right behind them.
function promptEndBeforeMarker(shown: string, marker: string, promptEnd: string, isPasted: boolean): string | undefined {
  const markerIndex = shown.lastIndexOf(marker);
  const before = shown.slice(0, Math.max(0, markerIndex));
  const collapsedPaste = isPasted ? COLLAPSED_PASTE_AT_END.exec(before)?.[0] : undefined;
  const typedEnd = before.endsWith(promptEnd) ? promptEnd : collapsedPaste;
  return typedEnd === undefined ? undefined : before.slice(-(typedEnd.length + 1));
}

// Text that was on the screen already can't pass: the new marker must appear right behind the prompt, and once it is
// erased the same place must look as it did before. A question that took the box's place passes neither.
async function checkPromptBox(typing: Typing, marker: string, promptEnd: string, isPasted: boolean): Promise<"holdsPrompt" | "unsteady" | "notShown"> {
  const { session } = typing;
  const unmarked = await shownText(typing);
  session.type(marker);
  const isMarked = (shown: string): boolean => promptEndBeforeMarker(shown, marker, promptEnd, isPasted) !== undefined;
  const marked = await waitForText(typing, isMarked, ECHO_WAIT_MS);
  if (marked === undefined) {
    return "notShown";
  }
  [...marker].forEach(() => session.type(BACKSPACE));
  await pause(SUBMIT_DELAY_MS);
  const typedEnd = promptEndBeforeMarker(marked, marker, promptEnd, isPasted) ?? "";
  const endIndex = unmarked.lastIndexOf(typedEnd);
  const place = unmarked.slice(Math.max(0, endIndex), endIndex + typedEnd.length + CHARS_AFTER_PROMPT);
  const otherCount = countOf(marked, place);
  const isRestored = (shown: string): boolean => !shown.includes(marker) && countOf(shown, place) > otherCount;
  const wasDrawn = endIndex >= 0 && countOf(unmarked, place) > otherCount;
  const restored = wasDrawn ? await waitForText(typing, isRestored, ERASE_WAIT_MS) : undefined;
  return restored === undefined ? "unsteady" : "holdsPrompt";
}

// Enter answers a permission question, so it is pressed only right after the prompt box was seen to hold the prompt.
export async function typePrompt(typing: Typing, prompt: string, probeWaitMs = PROBE_WAIT_MS): Promise<boolean> {
  const { session, signal } = typing;
  const promptText = withoutLayout(prompt);
  session.type(CLEAR_INPUT_LINE);
  await pause(POLL_MS);
  const shown = await shownText(typing);
  const marker = MARKERS.find((candidate) => !shown.includes(candidate) && !promptText.includes(candidate));
  if (promptText === "" || marker === undefined || !(await isAtPrompt(typing, marker, probeWaitMs))) {
    return false;
  }
  const { isPasteBracketed } = await session.screen();
  if (signal.aborted) {
    return false;
  }
  // A menu takes a typed digit or letter as its answer, but not a paste. A slash command works only when it is typed.
  const isCommand = prompt.startsWith("/") && !prompt.includes("\n");
  const isPasted = isPasteBracketed && !isCommand;
  session.type(isPasted ? `${PASTE_START}${prompt.replace(/\n/g, ENTER)}${PASTE_END}` : prompt.replace(/\n+/g, " "));
  await pause(SUBMIT_DELAY_MS);
  const promptEnd = promptText.slice(-PROMPT_END_CHARS);
  for (let round = 0; round < PROOF_ROUNDS; round++) {
    const box = await checkPromptBox(typing, marker, promptEnd, isPasted);
    if (box === "holdsPrompt") {
      session.type(ENTER);
      return true;
    }
    if (box === "notShown" || (await waitForText(typing, (text) => !text.includes(marker), ERASE_WAIT_MS)) === undefined) {
      break;
    }
  }
  session.type(CLEAR_INPUT_LINE);
  return false;
}
