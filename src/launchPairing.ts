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
}

// The CLI picks its own session id, so a launched terminal is tied to a session that starts in its folder after it.
// A session whose folder is unknown matches on time alone. A headless run is never a launch's session.
export function launchOfSession<T extends CliLaunch>(launches: T[], session: PairableSession, window: PairingWindow): T | undefined {
  const { startedAtMs, cwd } = session;
  if (startedAtMs === undefined || session.isExecRun === true) {
    return undefined;
  }
  const candidates = launches.filter(
    (launch) =>
      (cwd === undefined || sameFolder(launch.cwd, cwd)) &&
      launch.launchedAtMs <= startedAtMs + window.startClockSlackMs &&
      startedAtMs - launch.launchedAtMs < window.maxLaunchToSessionMs,
  );
  return candidates.sort((left, right) => left.launchedAtMs - right.launchedAtMs)[0];
}

// Sessions take launches in start order, each the oldest one left, so two launches in one folder each get their own session.
export function pairLaunches<T extends CliLaunch, S extends PairableSession>(
  launches: T[],
  sessions: S[],
  window: PairingWindow,
): { launch: T; session: S }[] {
  const unpairedLaunches = [...launches];
  const sessionsByStart = [...sessions].sort((left, right) => (left.startedAtMs ?? 0) - (right.startedAtMs ?? 0));
  const pairs: { launch: T; session: S }[] = [];
  for (const session of sessionsByStart) {
    const launch = launchOfSession(unpairedLaunches, session, window);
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
