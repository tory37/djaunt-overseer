import type { LiveStatus } from "./liveParse";
import type { LiveTransitions } from "./liveTransitions";

export interface ReadyInputs {
  readyIds: readonly string[];
  transitions: LiveTransitions;
  currentStatuses: ReadonlyMap<string, LiveStatus>;
  focusedSessionId: string | undefined;
}

// A session is ready to look at from the turn it finishes until you focus it, it goes busy, or it ends.
export function nextReadyIds(inputs: ReadyInputs): string[] {
  const isStillReady = (sessionId: string): boolean =>
    sessionId !== inputs.focusedSessionId && inputs.currentStatuses.get(sessionId) === "idle";
  const keptIds = inputs.readyIds.filter(isStillReady);
  const finishedIds = inputs.transitions.becameIdle.filter(
    (sessionId) => isStillReady(sessionId) && !keptIds.includes(sessionId),
  );
  return [...keptIds, ...finishedIds];
}

export function readyIdsAfterFocus(readyIds: readonly string[], focusedSessionId: string | undefined): string[] {
  return readyIds.filter((sessionId) => sessionId !== focusedSessionId);
}
