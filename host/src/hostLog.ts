import * as fs from "fs";

const MAX_LOG_BYTES = 1024 * 1024;

function newestLines(logPath: string, maxBytes: number): Buffer {
  const newest = fs.readFileSync(logPath).subarray(-maxBytes);
  return newest.subarray(newest.indexOf("\n") + 1);
}

// Empties the log, and drops its oldest lines whenever it would grow past its limit.
export function openHostLog(logPath: string, maxBytes = MAX_LOG_BYTES): (message: string) => void {
  const halfBytes = Math.floor(maxBytes / 2);
  fs.writeFileSync(logPath, "");
  return (message) => {
    const line = Buffer.from(`${new Date().toISOString()} ${message}`).subarray(0, halfBytes - 1);
    const sizeBytes = fs.statSync(logPath, { throwIfNoEntry: false })?.size ?? 0;
    if (sizeBytes + line.length + 1 > maxBytes) {
      fs.writeFileSync(logPath, newestLines(logPath, halfBytes));
    }
    fs.appendFileSync(logPath, Buffer.concat([line, Buffer.from("\n")]));
  };
}
