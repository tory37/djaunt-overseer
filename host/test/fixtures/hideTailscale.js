// Loaded first in a host under test. Windows gives every new process the real ProgramFiles, so only the process itself can change it.
const fs = require("fs");
const path = require("path");
require("./refuseTailscale.js");

process.env.ProgramFiles = __dirname;
const pathDirs = (process.env.PATH ?? "").split(path.delimiter);
process.env.PATH = pathDirs.filter((directory) => !fs.existsSync(path.join(directory, "tailscale.exe"))).join(path.delimiter);
if (process.env.CLAUDE_CONFIG_DIR !== undefined) {
  process.env.USERPROFILE = path.dirname(process.env.CLAUDE_CONFIG_DIR);
}
