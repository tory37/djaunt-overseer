export interface CliLaunch {
  cwd: string;
  launchedAtMs: number;
}

export interface PairableSession {
  sessionId: string;
  cwd: string | undefined;
  startedAtMs?: number;
  isExecRun?: boolean;
}

export interface PairingWindow {
  maxLaunchToSessionMs: number;
  // A CLI that logs whole seconds can stamp its session just before the launch's own clock reading.
  startClockSlackMs: number;
  // A CLI whose folder shows up after its session does waits for the folder, and pairs on time alone only once the window ends.
  waitsForFolder: boolean;
}

// The CLI picks its own session id, so a launched terminal is tied to a session that starts in its folder after it.
// A session whose folder is unknown matches on time alone. A headless run is never a launch's session.
export function launchOfSession<T extends CliLaunch>(
  launches: T[],
  session: PairableSession,
  window: PairingWindow,
  nowMs: number = Date.now(),
): T | undefined {
  const { startedAtMs, cwd } = session;
  if (startedAtMs === undefined || session.isExecRun === true) {
    return undefined;
  }
  const isFolderMatch = (launch: T): boolean => {
    if (cwd !== undefined) {
      return sameFolder(launch.cwd, cwd);
    }
    return !window.waitsForFolder || nowMs - launch.launchedAtMs >= window.maxLaunchToSessionMs;
  };
  const candidates = launches.filter(
    (launch) =>
      isFolderMatch(launch) &&
      launch.launchedAtMs <= startedAtMs + window.startClockSlackMs &&
      startedAtMs - launch.launchedAtMs < window.maxLaunchToSessionMs,
  );
  return candidates.sort((left, right) => left.launchedAtMs - right.launchedAtMs)[0];
}

// A launch waiting on a folder may pair on time alone when its window ends, and nothing else may change then to retry it.
export function nextFolderWaitEndMs(launches: CliLaunch[], window: PairingWindow, nowMs: number): number | undefined {
  if (!window.waitsForFolder) {
    return undefined;
  }
  const upcomingEndsMs = launches.map((launch) => launch.launchedAtMs + window.maxLaunchToSessionMs).filter((endMs) => endMs > nowMs);
  return upcomingEndsMs.length === 0 ? undefined : Math.min(...upcomingEndsMs);
}

// Sessions take launches in start order, each the oldest one left, so two launches in one folder each get their own session.
export function pairLaunches<T extends CliLaunch, S extends PairableSession>(
  launches: T[],
  sessions: S[],
  window: PairingWindow,
  nowMs: number = Date.now(),
): { launch: T; session: S }[] {
  const unpairedLaunches = [...launches];
  const sessionsByStart = [...sessions].sort((left, right) => (left.startedAtMs ?? 0) - (right.startedAtMs ?? 0));
  const pairs: { launch: T; session: S }[] = [];
  for (const session of sessionsByStart) {
    const launch = launchOfSession(unpairedLaunches, session, window, nowMs);
    if (launch !== undefined) {
      pairs.push({ launch, session });
      unpairedLaunches.splice(unpairedLaunches.indexOf(launch), 1);
    }
  }
  return pairs;
}

function sameFolder(left: string, right: string): boolean {
  const normalize = (folder: string) => folder.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}
