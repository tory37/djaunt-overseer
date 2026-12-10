export const CLOSE_OUT_REASON = "Closed out";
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

export interface CloseOutsToApply {
  sessionIds: string[];
  appliedIds: string[];
}

// The first run finds every past close-out at once, so it marks only sessions the user never gave a status.
export function closeOutsToApply(
  sessions: { closeOuts: CloseOut[] }[],
  appliedIds: Iterable<string>,
  isFirstRun: boolean,
  statusIdBySession: Record<string, string>,
): CloseOutsToApply {
  const alreadyAppliedIds = new Set(appliedIds);
  const sessionIdsToMark = new Set<string>();
  const newlyAppliedIds = new Set<string>();
  for (const closeOut of sessions.flatMap((session) => session.closeOuts)) {
    if (alreadyAppliedIds.has(closeOut.id)) {
      continue;
    }
    newlyAppliedIds.add(closeOut.id);
    const hasStatus = statusIdBySession[closeOut.targetSessionId] !== undefined;
    if (!isFirstRun || !hasStatus) {
      sessionIdsToMark.add(closeOut.targetSessionId);
    }
  }
  return { sessionIds: [...sessionIdsToMark], appliedIds: [...newlyAppliedIds] };
}
