import * as fs from "fs";
import { defaultClaudeHome } from "../../src/paths";
import { startHostHidden } from "./hiddenStart";
import { HostConnection } from "./hostConnection";
import { createHostDir, HostEndpoint, newHostEndpoint, readHostEndpoint, removeHostEndpoint, writeHostEndpoint } from "./hostEndpoint";
import { groupEditsPath, hostLogPath, readHostBuild, removeClaudeSettings, removedSessionsPath, snapshotPath, startScriptPath } from "./hostFiles";
import { lockHostDir } from "./hostLock";
import { openHostLog } from "./hostLog";
import { claudeSettingsFor } from "./limitsStatusLine";
import { writeClaudeSettings } from "./permissionHook";
import { PhoneService, phoneServiceOptions } from "./phoneService";
import { HostEndReason, SessionHost } from "./sessionHost";

async function isHostAnswering(endpoint: HostEndpoint): Promise<boolean> {
  try {
    (await HostConnection.open(endpoint)).close();
    return true;
  } catch {
    return false;
  }
}

export async function serve(directory: string, hostScript: string, buildDir: string, isOnlyWhileOn: boolean): Promise<void> {
  createHostDir(directory);
  const previousEndpoint = await readHostEndpoint(directory);
  if (previousEndpoint !== undefined && (await isHostAnswering(previousEndpoint))) {
    throw new Error(`The host is already running as process ${previousEndpoint.pid}`);
  }
  const unlockHostDir = await lockHostDir(directory);
  const writeLog = openHostLog(hostLogPath(directory));
  const log = (message: string): void => {
    console.error(`[overseer-host] ${message}`);
    writeLog(message);
  };

  const endpoint = { ...newHostEndpoint(directory), client: { nodePath: process.execPath, scriptPath: hostScript } };
  let isStopping = false;
  const stop = async (reason: HostEndReason): Promise<void> => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    removeHostEndpoint(directory);
    await host.close();
    log(`stopped: ${reason}`);
    if (reason === "drained") {
      fs.rmSync(snapshotPath(directory), { force: true });
      fs.rmSync(removedSessionsPath(directory), { force: true });
      fs.rmSync(groupEditsPath(directory), { force: true });
    }
    removeClaudeSettings(directory);
    unlockHostDir();
    if (reason === "replaced" && fs.existsSync(startScriptPath(directory))) {
      await startHostHidden(directory).catch((error: Error) => log(error.message));
    }
    process.exit(0);
  };
  const host = new SessionHost({
    token: endpoint.token,
    helperScript: hostScript,
    buildHash: readHostBuild(buildDir)?.contentHash,
    claudeSettingsFor: (folder) => claudeSettingsFor(directory, defaultClaudeHome(), folder),
    onFinished: (reason) => void stop(reason),
    onProblem: log,
    onSessionEnded: log,
    onAskNote: log,
    onSnapshot: (snapshot, publisherPid) => phones.publish(snapshot, publisherPid),
  });
  const phones = new PhoneService({ ...phoneServiceOptions(), directory, host, log });
  host.usePhones(phones);
  try {
    removeHostEndpoint(directory);
    writeClaudeSettings(directory, process.execPath, hostScript);
    await host.listen(endpoint.pipePath);
    writeHostEndpoint(directory, endpoint);
    // From here on, turning off reaches this host. It was turned off before when the script is gone.
    if (isOnlyWhileOn && !fs.existsSync(startScriptPath(directory))) {
      await stop("drained");
    }
    phones.open();
  } catch (error) {
    log(`failed to start: ${(error as Error).message}`);
    throw error;
  }
  process.on("SIGINT", () => void stop("shutdown"));
  process.on("SIGTERM", () => void stop("shutdown"));
  // Exiting on an unexpected error would end every session.
  process.on("uncaughtException", (error) => log(String(error.stack ?? error)));
  log(`running as process ${process.pid}`);
}