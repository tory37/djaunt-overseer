// Format, bidirectional, control and other characters that draw nothing or a plain gap. A line break and a tab stay as they are.
const HIDDEN_CHARACTERS = /\r(?!\n)|[^\P{C}\r\n\t]|[^\P{Z} ]|\p{Default_Ignorable_Code_Point}|\u2800/gu;
const LINE_CHARACTERS = /[\r\n\t]/g;

function markOf(character: string): string {
  return `\u27e8U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}\u27e9`;
}

// The text comes from an AI or a file it read, and such a character could make a command look like another one.
export function visibleText(text: string): string {
  return text.replace(HIDDEN_CHARACTERS, markOf).replace(/\r\n/g, "\n");
}

export function visibleLine(text: string): string {
  return visibleText(text).replace(LINE_CHARACTERS, markOf);
}