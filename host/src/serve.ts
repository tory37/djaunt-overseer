import { HostConnection } from "./hostConnection";
import { createHostDir, HostEndpoint, newHostEndpoint, readHostEndpoint, removeHostEndpoint, writeHostEndpoint } from "./hostEndpoint";
import { SessionHost } from "./sessionHost";

async function isHostAnswering(endpoint: HostEndpoint): Promise<boolean> {
  try {
    (await HostConnection.open(endpoint)).close();
    return true;
  } catch {
    return false;
  }
}

export async function serve(directory: string): Promise<void> {
  createHostDir(directory);
  const previousEndpoint = await readHostEndpoint(directory);
  if (previousEndpoint !== undefined && (await isHostAnswering(previousEndpoint))) {
    throw new Error(`The host is already running as process ${previousEndpoint.pid}`);
  }
  removeHostEndpoint(directory);

  const endpoint = newHostEndpoint(directory);
  let isStopping = false;
  const stop = async (): Promise<void> => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    removeHostEndpoint(directory);
    await host.close();
    process.exit(0);
  };
  const host = new SessionHost(endpoint.token, () => void stop());
  await host.listen(endpoint.pipePath);
  writeHostEndpoint(directory, endpoint);
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  // node-pty reports a failed write to a closing terminal as an uncaught error, and exiting would end every session.
  process.on("uncaughtException", (error) => console.error("[overseer-host]", error));
  console.error(`[overseer-host] running as process ${process.pid}`);
}
