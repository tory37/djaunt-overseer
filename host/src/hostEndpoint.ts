import { randomBytes } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const HOST_DIR_ENV_VAR = "OVERSEER_HOST_DIR";
const ENDPOINT_FILE_NAME = "endpoint.json";
const OWNER_ONLY_DIR_MODE = 0o700;
const OWNER_ONLY_FILE_MODE = 0o600;

export interface HostEndpoint {
  pipePath: string;
  token: string;
  pid: number;
  // What a tab runs to show a session.
  client?: { nodePath: string; scriptPath: string };
}

export function hostDir(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const overrideDir = environment[HOST_DIR_ENV_VAR];
  return overrideDir || usualHostDir(environment, platform);
}

export function usualHostDir(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" && environment.LOCALAPPDATA
    ? path.join(environment.LOCALAPPDATA, "OverseerHost")
    : path.join(os.homedir(), ".overseer-host");
}

export function newHostEndpoint(directory: string, platform: NodeJS.Platform = process.platform): HostEndpoint {
  const randomName = randomBytes(16).toString("hex");
  return {
    pipePath: platform === "win32" ? `\\\\.\\pipe\\overseer-host-${randomName}` : path.join(directory, `${randomName.slice(0, 8)}.sock`),
    token: randomBytes(32).toString("hex"),
    pid: process.pid,
  };
}

export function createHostDir(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
}

export function writeHostEndpoint(directory: string, endpoint: HostEndpoint): void {
  fs.writeFileSync(path.join(directory, ENDPOINT_FILE_NAME), JSON.stringify(endpoint), { mode: OWNER_ONLY_FILE_MODE, flag: "wx" });
}

export function removeHostEndpoint(directory: string): void {
  fs.rmSync(path.join(directory, ENDPOINT_FILE_NAME), { force: true });
}

function parseEndpoint(endpointText: string): HostEndpoint | undefined {
  const endpoint = JSON.parse(endpointText) as Partial<HostEndpoint> | null;
  return typeof endpoint?.pipePath === "string" && typeof endpoint.token === "string" && typeof endpoint.pid === "number"
    ? (endpoint as HostEndpoint)
    : undefined;
}

export async function readHostEndpoint(directory: string): Promise<HostEndpoint | undefined> {
  try {
    return parseEndpoint(await fs.promises.readFile(path.join(directory, ENDPOINT_FILE_NAME), "utf8"));
  } catch {
    return undefined;
  }
}

export function readHostEndpointSync(directory: string): HostEndpoint | undefined {
  try {
    return parseEndpoint(fs.readFileSync(path.join(directory, ENDPOINT_FILE_NAME), "utf8"));
  } catch {
    return undefined;
  }
}
