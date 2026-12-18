const path = require("path");
const { TailnetLink } = require(path.join(__dirname, "..", "..", "dist", "host", "src", "tailnetLink.js"));

const [tailscaleDir, port, target] = process.argv.slice(2);
const link = new TailnetLink({
  port: Number(port),
  checkMs: 100,
  findTailscale: () => ({ file: process.execPath, args: [path.join(__dirname, "fakeTailscale.js"), tailscaleDir] }),
  log: () => undefined,
});
link.setTarget(target);
void link.check();
