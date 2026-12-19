import * as path from "path";

const HIDE_TAILSCALE_SCRIPT = path.join(__dirname, "fixtures", "hideTailscale.js").replace(/\\/g, "/");
// Windows takes any spelling of a name, so another one would still count.
const REPLACED_NAMES = /^(path|node_options|claude_config_dir)$/i;

// A host under test must never find the real Tailscale, or read the user's own Claude settings.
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
