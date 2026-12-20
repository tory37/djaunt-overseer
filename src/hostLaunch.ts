import * as vscode from "vscode";
import { HostConnection, HostRefusal } from "../host/src/hostConnection";
import { HostEndpoint, hostDir, readHostEndpoint, readHostEndpointSync } from "../host/src/hostEndpoint";
import { SessionLaunch } from "../host/src/protocol";
import { ENABLED_SETTING } from "./mobileState";
import { isProcessAlive } from "./processTable";

const START_TIMEOUT_MS = 30_000;
const CRASHED_HOST_PROGRAMS_END_MS = 10_000;
const NOT_RUNNING_REASON = "The mobile host is not running.";
const NOT_ANSWERING_REASON = "The mobile host is not answering.";

// refused: no program ran, so it may start another way. unknown: one may be running, so it must not.
export type HostStartOutcome = { kind: "started" } | { kind: "alreadyRunning" } | { kind: "refused"; reason: string } | { kind: "unknown" };

export interface HostStartOptions {
  isResume: boolean;
  waitMs?: number;
}

let waitedOutHostPid: number | undefined;

export function isMobileOn(): boolean {
  return process.platform === "win32" && vscode.workspace.getConfiguration().get<boolean>(ENABLED_SETTING) === true;
}

export function hostTabClient(): HostEndpoint["client"] {
  return readHostEndpointSync(hostDir())?.client;
}

// A crashed host's programs take a moment to end, and resuming a session before that would run two on one transcript.
async function waitOutCrashedHost(hostPid: number): Promise<void> {
  if (waitedOutHostPid !== hostPid) {
    await new Promise((resolve) => setTimeout(resolve, CRASHED_HOST_PROGRAMS_END_MS));
    waitedOutHostPid = hostPid;
  }
}

export async function startInHost(launch: SessionLaunch, options: HostStartOptions, directory = hostDir()): Promise<HostStartOutcome> {
  const endpoint = await readHostEndpoint(directory);
  if (endpoint === undefined || !isProcessAlive(endpoint.pid)) {
    if (endpoint !== undefined && options.isResume) {
      await waitOutCrashedHost(endpoint.pid);
    }
    return { kind: "refused", reason: NOT_RUNNING_REASON };
  }
  let connection: HostConnection;
  try {
    connection = await HostConnection.open(endpoint, process.pid, options.waitMs ?? START_TIMEOUT_MS);
  } catch {
    return options.isResume ? { kind: "unknown" } : { kind: "refused", reason: NOT_ANSWERING_REASON };
  }
  try {
    await connection.request({ type: "start", launch });
    return { kind: "started" };
  } catch (error) {
    if (error instanceof HostRefusal && error.reason === "alreadyRunning") {
      return { kind: "alreadyRunning" };
    }
    return error instanceof HostRefusal && error.reason === "notStarted" ? { kind: "refused", reason: error.message } : { kind: "unknown" };
  } finally {
    connection.close();
  }
}
