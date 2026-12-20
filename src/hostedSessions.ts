import * as vscode from "vscode";
import { HostConnection } from "../host/src/hostConnection";
import { hostDir, readHostEndpoint } from "../host/src/hostEndpoint";
import { GroupEdit, HostedSession, HostRequest, TakeOverNotice } from "../host/src/protocol";
import { isProcessAlive } from "./processTable";

const HOST_ANSWER_TIMEOUT_MS = 1_000;
const SESSION_END_TIMEOUT_MS = 15_000;

const hostedSessionsChange = new vscode.EventEmitter<void>();
export const onDidChangeHostedSessions = hostedSessionsChange.event;
let knownSessions: HostedSession[] = [];
let lastAskNumber = 0;
let appliedAskNumber = 0;

// Most machines have no host, so a missing endpoint file ends the check before any connection is tried.
async function withRunningHost<Answer>(
  directory: string,
  timeoutMs: number,
  use: (connection: HostConnection) => Promise<Answer>,
): Promise<Answer | undefined> {
  const endpoint = await readHostEndpoint(directory);
  if (endpoint === undefined || !isProcessAlive(endpoint.pid)) {
    return undefined;
  }
  const connection = await HostConnection.open(endpoint, process.pid, timeoutMs);
  try {
    return await use(connection);
  } finally {
    connection.close();
  }
}

async function listHostedSessions(directory: string): Promise<HostedSession[]> {
  return (await withRunningHost(directory, HOST_ANSWER_TIMEOUT_MS, (connection) => connection.listSessions())) ?? [];
}

export async function readHostedSessions(directory = hostDir()): Promise<HostedSession[]> {
  return listHostedSessions(directory).catch(() => []);
}

export function hostedSessions(): HostedSession[] {
  return knownSessions;
}

export function hostedSession(sessionId: string): HostedSession | undefined {
  return knownSessions.find((session) => session.sessionId === sessionId);
}

// Returns false when a running host stays silent; its last known sessions are then kept, since they may still run.
// An answer that arrives after a later one is older, and could bring back a session that has ended since.
export async function refreshHostedSessions(): Promise<boolean> {
  const askNumber = ++lastAskNumber;
  let sessions: HostedSession[];
  try {
    sessions = await listHostedSessions(hostDir());
  } catch {
    return false;
  }
  if (askNumber < appliedAskNumber) {
    return true;
  }
  appliedAskNumber = askNumber;
  const idsOf = (listed: HostedSession[]): string => listed.map(({ sessionId }) => sessionId).sort().join();
  const isChanged = idsOf(sessions) !== idsOf(knownSessions);
  knownSessions = sessions;
  if (isChanged) {
    hostedSessionsChange.fire();
  }
  return true;
}

export interface PhoneChanges {
  takeOvers: TakeOverNotice[];
  removedSessionIds: string[];
  groupEdits: GroupEdit[];
}

// Undefined when no host answers.
export async function readPhoneChanges(directory = hostDir()): Promise<PhoneChanges | undefined> {
  const reply = await withRunningHost(directory, HOST_ANSWER_TIMEOUT_MS, (connection) => connection.request({ type: "list" })).catch(() => undefined);
  return reply && { takeOvers: reply.takeOvers ?? [], removedSessionIds: reply.removedSessionIds ?? [], groupEdits: reply.groupEdits ?? [] };
}

export async function askHost(request: HostRequest, timeoutMs = HOST_ANSWER_TIMEOUT_MS): Promise<void> {
  const reply = await withRunningHost(hostDir(), timeoutMs, (connection) => connection.request(request));
  if (reply === undefined) {
    throw new Error("The mobile host is not running.");
  }
}

export async function renameHostedSession(sessionId: string, newSessionId: string): Promise<boolean> {
  try {
    await askHost({ type: "rename", sessionId, newSessionId });
    await refreshHostedSessions();
    return true;
  } catch {
    return false;
  }
}

// The host answers only once the program is gone, so the session can be resumed or deleted right after.
export async function endHostedSession(sessionId: string): Promise<void> {
  await askHost({ type: "end", sessionId }, SESSION_END_TIMEOUT_MS);
  await refreshHostedSessions();
}
