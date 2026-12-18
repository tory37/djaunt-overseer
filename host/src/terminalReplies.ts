const CSI_REPLY = /\x1b\[(?:[?>][\d;]*c|\d+;\d+R|0n|\?[\d;]+\$y|\?\d+u|[IO])/;
const SHIFTED_F3 = /\x1b\[1;[2-8]R/;
const COLOR_REPLY = /\x1b\](?:4;\d+|1[0-2]);rgb:[\da-f/]+(?:\x07|\x1b\\)/;
const DEVICE_STRING_REPLY = /\x1bP[^\x1b]*\x1b\\/;
const TERMINAL_REPLY = new RegExp(
  `(?!${SHIFTED_F3.source})(?:${CSI_REPLY.source}|${COLOR_REPLY.source}|${DEVICE_STRING_REPLY.source})`,
  "gi",
);

// Each attached terminal answers the program's queries by itself, so those answers arrive mixed with real typing.
export function withoutTerminalReplies(input: string): string {
  return input.replace(TERMINAL_REPLY, "");
}
