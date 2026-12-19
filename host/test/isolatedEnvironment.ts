import * as fs from "fs";
import * as path from "path";

const HIDE_TAILSCALE_SCRIPT = path.join(__dirname, "fixtures", "hideTailscale.js").replace(/\\/g, "/");
// Windows takes any spelling of a name, so another one would still count.
const REPLACED_NAMES = /^(path|node_options|claude_config_dir)$/i;

// A host under test must never find the real Tailscale, or read the user's own home folder.
export function isolatedEnvironment(workDir: string): NodeJS.ProcessEnv {
  const otherVariables = Object.entries(process.env).filter(([name]) => !REPLACED_NAMES.test(name));
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter((directory) => !/tailscale/i.test(directory));
  return {
    ...Object.fromEntries(otherVariables),
    PATH: pathDirs.join(path.delimiter),
    NODE_OPTIONS: `--require "${HIDE_TAILSCALE_SCRIPT}"`,
    CLAUDE_CONFIG_DIR: path.join(workDir, ".claude"),
  };
}

// For a host that starts without the test's environment, as at login: its own script isolates it.
export function isolateHostScript(hostScript: string, workDir: string): void {
  const claudeHome = JSON.stringify(path.join(workDir, ".claude"));
  const isolation = `process.env.CLAUDE_CONFIG_DIR = ${claudeHome};\nrequire(${JSON.stringify(HIDE_TAILSCALE_SCRIPT)});\n`;
  fs.writeFileSync(hostScript, `${isolation}${fs.readFileSync(hostScript, "utf8")}`);
}
