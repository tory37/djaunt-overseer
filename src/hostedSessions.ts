import { HostConnection } from "../host/src/hostConnection";
import { hostDir, readHostEndpoint } from "../host/src/hostEndpoint";
import { HostedSession } from "../host/src/protocol";
import { isProcessAlive } from "./processTable";

const HOST_ANSWER_TIMEOUT_MS = 1_000;

// Most machines have no host, so a missing endpoint file ends the check before any connection is tried.
export async function readHostedSessions(directory = hostDir()): Promise<HostedSession[]> {
  const endpoint = await readHostEndpoint(directory);
  if (endpoint === undefined || !isProcessAlive(endpoint.pid)) {
    return [];
  }
  try {
    const connection = await HostConnection.open(endpoint, process.pid, HOST_ANSWER_TIMEOUT_MS);
    try {
      return await connection.listSessions();
    } finally {
      connection.close();
    }
  } catch {
    return [];
  }
}
