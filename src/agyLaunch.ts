import * as path from "path";
import { AGY_BINARY_NAME } from "./aiChoice";
import { isAgyConversationId } from "./agyTranscript";
import { quoteForShell } from "./claudeLaunch";
import { CliLaunch, mayHaveStartedOne, nextFolderWaitEndMs, PairableSession, pairLaunches, PairingWindow } from "./launchPairing";
import { Environment } from "./loginShell";

// The Windows installer puts agy under %LOCALAPPDATA% and may not add it to the PATH VS Code sees.
export function agyWindowsInstallPath(platform: NodeJS.Platform, environment: Environment): string | undefined {
  if (platform !== "win32" || !environment.LOCALAPPDATA) {
    return undefined;
  }
  return path.win32.join(environment.LOCALAPPDATA, "agy", "bin", "agy.exe");
}

// Git Bash runs the launch, and it takes a Windows path only with forward slashes.
export function newAgySessionCommand(agyInstallPath: string | undefined): string {
  return agyInstallPath === undefined ? AGY_BINARY_NAME : quoteForShell(agyInstallPath.replace(/\\/g, "/"));
}

export function resumeAgyCommand(agyCommand: string, conversationId: string): string | undefined {
  return isAgyConversationId(conversationId) ? `${agyCommand} --conversation ${conversationId}` : undefined;
}

// agy creates the conversation only when the first prompt is sent, so a launch can precede it by as long as the user waits.
// Its folder comes from a separate process log that can land after the transcript, so pairing waits for it.
const AGY_PAIRING_WINDOW: PairingWindow = { maxLaunchToSessionMs: 30 * 60_000, startClockSlackMs: 1_000, waitsForFolder: true };

export function pairAgyLaunches<T extends CliLaunch, S extends PairableSession>(
  launches: T[],
  agySessions: S[],
  nowMs: number = Date.now(),
): { launch: T; session: S }[] {
  return pairLaunches(launches, agySessions, AGY_PAIRING_WINDOW, nowMs);
}

export function mayHaveStartedAgyChat(launch: CliLaunch, agySessions: PairableSession[]): boolean {
  return mayHaveStartedOne(launch, agySessions, AGY_PAIRING_WINDOW);
}

export function nextAgyFolderWaitEndMs(launches: CliLaunch[], nowMs: number = Date.now()): number | undefined {
  return nextFolderWaitEndMs(launches, AGY_PAIRING_WINDOW, nowMs);
}
