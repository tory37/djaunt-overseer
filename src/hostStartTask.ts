import { execFile } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const START_TASK_NAME = "Overseer Mobile Host";
const TASK_FILE_NAME = "start-task.xml";
const CHECK_INTERVAL = "PT1M";
const COMMAND_TIMEOUT_MS = 20_000;
// The default for a task is below normal, and every session would inherit it.
const NORMAL_PRIORITY = 5;

// A host in another folder, as in a test, gets its own task, so it never replaces or removes the real one.
export function startTaskNameFor(directory: string, usualDirectory: string): string {
  const folderHash = createHash("sha256").update(directory.toLowerCase()).digest("hex").slice(0, 8);
  return directory === usualDirectory ? START_TASK_NAME : `${START_TASK_NAME} ${folderHash}`;
}

async function runSystemTool(name: string, ...args: string[]): Promise<string> {
  const toolPath = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
  return (await promisify(execFile)(toolPath, args, { windowsHide: true, timeout: COMMAND_TIMEOUT_MS })).stdout;
}

function xmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// A Windows service would run outside the user's login, without the sign-ins and settings that the sessions need.
export function startTaskXml(userSid: string, command: { file: string; args: string }): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Starts the Overseer Mobile host at login, and again within a minute if it stops.</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition><Interval>${CHECK_INTERVAL}</Interval></Repetition>
      <StartBoundary>2020-01-01T00:00:00</StartBoundary>
    </TimeTrigger>
    <LogonTrigger><UserId>${userSid}</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>${userSid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>${NORMAL_PRIORITY}</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xmlText(command.file)}</Command><Arguments>${xmlText(command.args)}</Arguments></Exec>
  </Actions>
</Task>
`;
}

export async function hasStartTask(taskName: string): Promise<boolean> {
  try {
    await runSystemTool("schtasks.exe", "/query", "/tn", taskName);
    return true;
  } catch {
    return false;
  }
}

export async function addStartTask(taskName: string, directory: string, command: { file: string; args: string }): Promise<void> {
  const taskFile = path.join(directory, TASK_FILE_NAME);
  try {
    const userSid = /S-1-[\d-]+/.exec(await runSystemTool("whoami.exe", "/user", "/fo", "csv", "/nh"))?.[0];
    if (userSid === undefined) {
      throw new Error("whoami did not give the user's id");
    }
    await fs.promises.writeFile(taskFile, `\uFEFF${startTaskXml(userSid, command)}`, "utf16le");
    await runSystemTool("schtasks.exe", "/create", "/tn", taskName, "/xml", taskFile, "/f");
  } catch (error) {
    throw new Error("Windows would not add the scheduled task that keeps the host running.", { cause: error });
  } finally {
    await fs.promises.rm(taskFile, { force: true });
  }
  await removeOldLoginEntry(taskName);
}

export async function removeStartTask(taskName: string): Promise<void> {
  try {
    await runSystemTool("schtasks.exe", "/delete", "/tn", taskName, "/f");
  } catch (error) {
    if (await hasStartTask(taskName)) {
      throw new Error("Windows would not remove the scheduled task that keeps the host running.", { cause: error });
    }
  }
  await removeOldLoginEntry(taskName);
}

// Earlier versions started the host from this key, under the same name.
async function removeOldLoginEntry(entryName: string): Promise<void> {
  try {
    await runSystemTool("reg.exe", "query", RUN_KEY, "/v", entryName);
  } catch {
    return;
  }
  await runSystemTool("reg.exe", "delete", RUN_KEY, "/v", entryName, "/f");
}
