export const CLOSE_OUT_COMMAND_TAG = "<command-name>/djt-close-out</command-name>";

const SESSION_ID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export interface CloseOut {
  id: string;
  targetSessionId: string;
}

// No args closes out the session that ran it; an id or a transcript path names another; list and next name several, so none here.
export function closeOutTarget(commandArgs: string | undefined, ownSessionId: string): string | undefined {
  const trimmedArgs = commandArgs?.trim() ?? "";
  if (trimmedArgs === "") {
    return ownSessionId;
  }
  return SESSION_ID_PATTERN.exec(trimmedArgs)?.[0].toLowerCase();
}
