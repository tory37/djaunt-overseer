import { HostedSession } from "../host/src/protocol";

export interface CliLaunch extends LaunchFacts {
  cwd: string;
  launchedAtMs: number;
}

// What the host saw in the launch's terminal. An older host, or a plain tab, tells nothing.
export interface LaunchFacts {
  // When it got an answer, such as Enter.
  answeredAtMs?: number[];
  // When it first asked whether to trust its folder. From then on only an answer can start its chat.
  trustAskedAtMs?: number;
  // It could still come to ask that.
  isStarting?: boolean;
}

export function launchFactsOf({ answeredAtMs, trustAskedAtMs, isStarting }: HostedSession): LaunchFacts {
  return { answeredAtMs, trustAskedAtMs, isStarting };
}

export interface PairableSession {
  sessionId: string;
  cwd: string | undefined;
  startedAtMs?: number;
  isExecRun?: boolean;
}

export interface PairingWindow {
  // Only for a launch whose answers nobody knows.
  maxLaunchToSessionMs: number;
  // A CLI that logs whole seconds can stamp its session just before the launch's own clock reading.
  startClockSlackMs: number;
  // A CLI whose folder shows up after its session does waits for the folder, and pairs on time alone only once the window ends.
  waitsForFolder: boolean;
}

// A CLI starts its chat right after its launch, or right after the answer it waited for.
const MAX_CHAT_DELAY_MS = 60_000;
// Two launches or chats closer than this can't be told apart.
const CLEAR_LEAD_MS = 10_000;

// The CLI picks its own session id, so a launched terminal is tied to a session that starts in its folder after it.
// A session whose folder is unknown matches on time alone. A headless run is never a launch's session.
export function launchOfSession<T extends CliLaunch>(
  launches: T[],
  session: PairableSession,
  window: PairingWindow,
  nowMs: number = Date.now(),
): T | undefined {
  if (!isPairable(session)) {
    return undefined;
  }
  const candidates = launches.filter((launch) => canStartSession(launch, session, window, nowMs));
  if (candidates.some(({ isStarting }) => isStarting)) {
    return undefined;
  }
  if (candidates.every(({ answeredAtMs }) => answeredAtMs === undefined)) {
    return candidates.sort((left, right) => left.launchedAtMs - right.launchedAtMs)[0];
  }
  if (candidates.length > 1 && candidates.some(({ answeredAtMs }) => answeredAtMs === undefined)) {
    return undefined;
  }
  const delayOf = (launch: T): number => chatDelayMs(launch, session, window) ?? Infinity;
  const [closest, next] = candidates.sort((left, right) => delayOf(left) - delayOf(right));
  return next === undefined || delayOf(next) - delayOf(closest) >= CLEAR_LEAD_MS ? closest : undefined;
}

function isPairable({ startedAtMs, isExecRun }: PairableSession): boolean {
  return startedAtMs !== undefined && isExecRun !== true;
}

function canStartSession(launch: CliLaunch, session: PairableSession, window: PairingWindow, nowMs: number): boolean {
  const { cwd, startedAtMs = 0 } = session;
  const isInWindow = startedAtMs - launch.launchedAtMs < window.maxLaunchToSessionMs;
  const isStartedAfter = launch.launchedAtMs <= startedAtMs + window.startClockSlackMs;
  const isFolderMatch =
    cwd === undefined
      ? isInWindow && (!window.waitsForFolder || nowMs - launch.launchedAtMs >= window.maxLaunchToSessionMs)
      : sameFolder(launch.cwd, cwd);
  if (!isFolderMatch || !isStartedAfter) {
    return false;
  }
  return launch.answeredAtMs === undefined ? isInWindow : (chatDelayMs(launch, session, window) ?? Infinity) <= MAX_CHAT_DELAY_MS;
}

// The time from the last thing that could have started the chat.
function chatDelayMs(launch: CliLaunch, { startedAtMs = 0 }: PairableSession, { startClockSlackMs }: PairingWindow): number | undefined {
  const { launchedAtMs, answeredAtMs = [], trustAskedAtMs } = launch;
  const possibleCausesAtMs = trustAskedAtMs === undefined ? [launchedAtMs, ...answeredAtMs] : answeredAtMs.filter((atMs) => atMs >= trustAskedAtMs);
  const causesAtMs = possibleCausesAtMs.filter((atMs) => atMs <= startedAtMs + startClockSlackMs);
  return causesAtMs.length === 0 ? undefined : startedAtMs - Math.max(...causesAtMs);
}

// Whether one of these chats, which were tied to no launch, could still be this launch's.
export function mayHaveStartedOne(launch: CliLaunch, sessions: PairableSession[], window: PairingWindow): boolean {
  const onceFolderWaitEnded = Infinity;
  return sessions.some((session) => isPairable(session) && canStartSession(launch, session, window, onceFolderWaitEnded));
}

// Launches that no chat was tied to and that could still run this one, so a second program might be started on it.
export function launchesThatMayRun<T extends CliLaunch>(launches: T[], { cwd, startedAtMs = Infinity }: PairableSession): T[] {
  return launches.filter((launch) => launch.launchedAtMs <= startedAtMs && (cwd === undefined || sameFolder(launch.cwd, cwd)));
}

// A launch waiting on a folder may pair on time alone when its window ends, and nothing else may change then to retry it.
export function nextFolderWaitEndMs(launches: CliLaunch[], window: PairingWindow, nowMs: number): number | undefined {
  if (!window.waitsForFolder) {
    return undefined;
  }
  const upcomingEndsMs = launches.map((launch) => launch.launchedAtMs + window.maxLaunchToSessionMs).filter((endMs) => endMs > nowMs);
  return upcomingEndsMs.length === 0 ? undefined : Math.min(...upcomingEndsMs);
}

// Sessions take launches in start order, so two launches in one folder each get their own session. Without known answers
// each takes the oldest launch left. With them, a launch that two chats could belong to stays unpaired, unless the start
// order alone settles it.
export function pairLaunches<T extends CliLaunch, S extends PairableSession>(
  launches: T[],
  sessions: S[],
  window: PairingWindow,
  nowMs: number = Date.now(),
): { launch: T; session: S }[] {
  let freeLaunches = [...launches];
  let freeSessions = [...sessions].sort((left, right) => (left.startedAtMs ?? 0) - (right.startedAtMs ?? 0));
  const pairs: { launch: T; session: S }[] = [];
  for (;;) {
    const claims = freeSessions.flatMap((session) => {
      const launch = launchOfSession(freeLaunches, session, window, nowMs);
      return launch === undefined ? [] : [{ launch, session }];
    });
    const clearClaim = claims.find((claim) => !isContested(claim, claims, window));
    if (clearClaim === undefined) {
      return [...pairs, ...pairInStartOrder(freeLaunches, freeSessions.filter(isPairable), window, nowMs)];
    }
    pairs.push(clearClaim);
    freeLaunches = freeLaunches.filter((launch) => launch !== clearClaim.launch);
    freeSessions = freeSessions.filter((session) => session !== clearClaim.session);
  }
}

function pairInStartOrder<T extends CliLaunch, S extends PairableSession>(
  launches: T[],
  sessionsInStartOrder: S[],
  window: PairingWindow,
  nowMs: number,
): { launch: T; session: S }[] {
  const canStart = (launch: T, session: S): boolean => canStartSession(launch, session, window, nowMs);
  const folders = launches.map(({ cwd }) => cwd).filter((cwd, index, all) => all.findIndex((other) => sameFolder(other, cwd)) === index);
  return folders.flatMap((folder) => {
    const folderLaunches = launches.filter(({ cwd }) => sameFolder(cwd, folder));
    const chats = sessionsInStartOrder.filter((session) => folderLaunches.some((launch) => canStart(launch, session)));
    const starters = folderLaunches
      .filter((launch) => chats.some((session) => canStart(launch, session)))
      .sort((left, right) => left.launchedAtMs - right.launchedAtMs);
    const lastChatAtMs = Math.max(...chats.map(({ startedAtMs = 0 }) => startedAtMs)) + window.startClockSlackMs;
    const isOrderClear =
      starters.length === chats.length &&
      starters.every((launch) => isKnownOnlyByItsStart(launch, lastChatAtMs)) &&
      chats.every((session, index) => session.cwd !== undefined && canStart(starters[index], session));
    return isOrderClear ? starters.map((launch, index) => ({ launch, session: chats[index] })) : [];
  });
}

// An answer after the last chat began can't have started any of them.
function isKnownOnlyByItsStart({ answeredAtMs, trustAskedAtMs, isStarting }: CliLaunch, lastChatAtMs: number): boolean {
  const isUnanswered = answeredAtMs !== undefined && answeredAtMs.every((atMs) => atMs > lastChatAtMs);
  return isUnanswered && trustAskedAtMs === undefined && isStarting !== true;
}

function isContested<T extends CliLaunch>(
  claim: { launch: T; session: PairableSession },
  claims: { launch: T; session: PairableSession }[],
  window: PairingWindow,
): boolean {
  if (claim.launch.answeredAtMs === undefined) {
    return false;
  }
  const delayOf = (session: PairableSession): number => chatDelayMs(claim.launch, session, window) ?? Infinity;
  const rivals = claims.filter(({ launch, session }) => launch === claim.launch && session !== claim.session);
  return rivals.some(({ session }) => delayOf(session) - delayOf(claim.session) < CLEAR_LEAD_MS);
}

function sameFolder(left: string, right: string): boolean {
  const normalize = (folder: string) => folder.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(left) === normalize(right);
}
