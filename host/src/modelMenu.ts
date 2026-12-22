import { pause, typePrompt, Typing, withoutLayout } from "./promptTyping";

const MODEL_COMMAND = "/model";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const ESCAPE = "\x1b";
// Enter would also change the user's default for new sessions.
const THIS_SESSION_ONLY = "s";
const POLL_MS = 50;
const MENU_WAIT_MS = 6_000;
const MOVE_WAIT_MS = 1_000;
const SWITCH_WAIT_MS = 6_000;
const CLOSE_WAIT_MS = 1_000;
const LATE_MENU_WAIT_MS = 2_000;
const MAX_ROWS = 15;
// The confirmation goes back to the menu, and the menu to the prompt.
const MAX_DIALOGS = 3;
// The row "More models" has its own.
const MENU_END = /(stousethissessiononly·entertosave|entertoexpand)·esctocancel$/;
const CONFIRMATION_END = /1\.Yes,switchto.*entertoconfirm·esctocancel$/s;
// A menu that a newer Claude draws with other keys.
const UNKNOWN_MENU = /❯\/modelSelectmodel.*esctocancel$/s;

export type ModelSwitch = "switched" | "notAtPrompt" | "failed";

interface ModelDialog {
  kind: "menu" | "confirmation";
  chosenRow: string;
}

// Only a dialog at the very end of the screen is open. The same words higher up are part of the chat.
function modelDialogOn(screenText: string): ModelDialog | undefined {
  const shown = withoutLayout(screenText);
  const isMenu = MENU_END.test(shown);
  if (!isMenu && !CONFIRMATION_END.test(shown)) {
    return undefined;
  }
  const chosenRow = screenText.split("\n").map((row) => row.trim()).filter((row) => row.startsWith("❯")).at(-1) ?? "";
  return { kind: isMenu ? "menu" : "confirmation", chosenRow: chosenRow.replace(/^❯\s*/, "") };
}

async function screenText({ session }: Typing): Promise<string> {
  return (await session.screen()).text;
}

async function waitForScreen<Found>(typing: Typing, find: (text: string) => Found | undefined, waitMs: number): Promise<Found | undefined> {
  const deadlineMs = Date.now() + waitMs;
  for (;;) {
    const found = find(await screenText(typing));
    if (typing.session.isStopping || typing.signal.aborted) {
      return undefined;
    }
    if (found !== undefined || Date.now() > deadlineMs) {
      return found;
    }
    await pause(POLL_MS);
  }
}

function menuOn(text: string): ModelDialog | undefined {
  const dialog = modelDialogOn(text);
  return dialog?.kind === "menu" ? dialog : undefined;
}

// Undefined when the menu doesn't go further that way.
async function moveFrom(typing: Typing, row: string, key: string): Promise<string | undefined> {
  typing.session.type(key);
  const isOtherRow = (menu: ModelDialog | undefined): boolean => menu !== undefined && menu.chosenRow !== row;
  return (await waitForScreen(typing, (text) => (isOtherRow(menuOn(text)) ? menuOn(text) : undefined), MOVE_WAIT_MS))?.chosenRow;
}

// The newest model of a family comes first, so the search starts at the top.
async function chooseRow(typing: Typing, startRow: string, modelName: string): Promise<boolean> {
  let row: string | undefined = startRow;
  for (let step = 0; step < MAX_ROWS && !row.startsWith("1."); step++) {
    const rowAbove = await moveFrom(typing, row, UP);
    if (rowAbove === undefined) {
      // The key can still be on its way, so the row on the screen isn't certain.
      return false;
    }
    row = rowAbove;
  }
  const wantedRow = new RegExp(`^\\d+\\.\\s+${modelName}\\s`);
  for (let step = 0; step < MAX_ROWS && row !== undefined; step++) {
    if (wantedRow.test(row)) {
      return true;
    }
    row = await moveFrom(typing, row, DOWN);
  }
  return false;
}

function isSwitchedOn(text: string, modelName: string): boolean {
  const shown = withoutLayout(text);
  const answer = shown.slice(Math.max(0, shown.lastIndexOf("Setmodelto")));
  return modelDialogOn(text) === undefined && new RegExp(`^Setmodelto${modelName}[\\d.]`).test(answer) && answer.includes("forthissessiononly");
}

async function useMenu(typing: Typing, modelName: string): Promise<boolean> {
  const menu = await waitForScreen(typing, menuOn, MENU_WAIT_MS);
  if (menu === undefined || !(await chooseRow(typing, menu.chosenRow, modelName)) || typing.signal.aborted) {
    return false;
  }
  typing.session.type(THIS_SESSION_ONLY);
  const readAnswer = (text: string): "confirmation" | "switched" | undefined => {
    if (modelDialogOn(text)?.kind === "confirmation") {
      return "confirmation";
    }
    return isSwitchedOn(text, modelName) ? "switched" : undefined;
  };
  const answer = await waitForScreen(typing, readAnswer, SWITCH_WAIT_MS);
  if (answer !== "confirmation") {
    return answer === "switched";
  }
  // Claude asks this while the chat is still cached for its current model.
  const isYesChosen = (modelDialogOn(await screenText(typing))?.chosenRow ?? "").startsWith(`1. Yes, switch to ${modelName} `);
  if (!isYesChosen || typing.signal.aborted) {
    return false;
  }
  typing.session.type(ENTER);
  return (await waitForScreen(typing, (text) => isSwitchedOn(text, modelName) || undefined, SWITCH_WAIT_MS)) === true;
}

// Escape would deny a permission question, so it needs a screen that shows Claude's model menu.
async function isMenuOpen(typing: Typing): Promise<boolean> {
  const text = await screenText(typing);
  return modelDialogOn(text) !== undefined || (!typing.signal.aborted && UNKNOWN_MENU.test(withoutLayout(text)));
}

// Also when the phone was cut off: an open menu would block the session, even one that opens after that.
async function closeDialogs(typing: Typing): Promise<void> {
  const deadlineMs = Date.now() + (typing.signal.aborted ? MENU_WAIT_MS : LATE_MENU_WAIT_MS);
  while (!(await isMenuOpen(typing)) && Date.now() < deadlineMs) {
    await pause(POLL_MS);
  }
  for (let dialogs = 0; dialogs < MAX_DIALOGS && !typing.session.isStopping && (await isMenuOpen(typing)); dialogs++) {
    typing.session.type(ESCAPE);
    await pause(CLOSE_WAIT_MS);
  }
}

// Works Claude's own model menu, because "/model <name>" also changes the default for new sessions. Every key is pressed only
// once the screen shows what it will do.
export async function switchModel(typing: Typing, modelName: string): Promise<ModelSwitch> {
  if (!(await typePrompt(typing, MODEL_COMMAND))) {
    return "notAtPrompt";
  }
  const isSwitched = await useMenu(typing, modelName);
  if (!isSwitched) {
    await closeDialogs(typing);
  }
  return isSwitched ? "switched" : "failed";
}
