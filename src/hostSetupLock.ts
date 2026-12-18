import { createHash } from "crypto";
import * as net from "net";

const LOCK_WAIT_MS = 10 * 60_000;
const LOCK_POLL_MS = 200;
const MAX_OUTCOME_CHARS = 64 * 1024;

export interface SetupOutcome {
  isTurnedOn: boolean;
  failure?: string;
}

interface HeldLock {
  release(outcome: SetupOutcome | undefined): Promise<void>;
}

function lockPipePath(directory: string): string {
  const directoryHash = createHash("sha256").update(directory.toLowerCase()).digest("hex").slice(0, 32);
  return `\\\\.\\pipe\\overseer-host-setup-${directoryHash}`;
}

// Windows frees a pipe when its process ends, so a crash can't leave a stale lock, and the pipe puts no file on disk.
function tryLock(pipePath: string): Promise<HeldLock | undefined> {
  return new Promise((resolve, reject) => {
    const waiters = new Set<net.Socket>();
    const server = net.createServer((waiter) => {
      waiters.add(waiter);
      waiter.on("error", () => waiter.destroy());
      waiter.on("close", () => waiters.delete(waiter));
    });
    const release = (outcome: SetupOutcome | undefined): Promise<void> =>
      new Promise((onReleased) => {
        server.close(() => onReleased());
        waiters.forEach((waiter) => {
          waiter.write(JSON.stringify(outcome ?? null));
          waiter.destroySoon();
        });
      });
    server.on("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" || error.code === "EACCES" ? resolve(undefined) : reject(error),
    );
    server.listen(pipePath, () => resolve({ release }));
  });
}

function parseOutcome(text: string): SetupOutcome | undefined {
  try {
    const outcome = JSON.parse(text) as Partial<SetupOutcome> | null;
    return typeof outcome?.isTurnedOn === "boolean" ? { isTurnedOn: outcome.isTurnedOn, failure: outcome.failure } : undefined;
  } catch {
    return undefined;
  }
}

function waitForHolder(pipePath: string, timeoutMs: number): Promise<SetupOutcome | undefined> {
  return new Promise((resolve) => {
    let outcomeText = "";
    const socket = net.connect(pipePath);
    const timer = setTimeout(() => socket.destroy(), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      outcomeText += chunk;
      if (outcomeText.length > MAX_OUTCOME_CHARS) {
        socket.destroy();
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(parseOutcome(outcomeText));
    });
  });
}

// One window does the work. The others wait, and take over its failure instead of repeating a slow install that just failed.
export async function withSetupLock(
  directory: string,
  isTurningOn: () => boolean,
  work: () => Promise<SetupOutcome>,
): Promise<SetupOutcome> {
  const pipePath = lockPipePath(directory);
  const deadlineMs = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadlineMs) {
    const lock = await tryLock(pipePath);
    if (lock !== undefined) {
      let outcome: SetupOutcome | undefined;
      try {
        outcome = await work();
        return outcome;
      } finally {
        await lock.release(outcome);
      }
    }
    const holderOutcome = await waitForHolder(pipePath, deadlineMs - Date.now());
    if (holderOutcome?.failure !== undefined && holderOutcome.isTurnedOn === isTurningOn()) {
      return holderOutcome;
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error("Another VS Code window is still setting up the host.");
}
