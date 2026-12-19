// The user's own host and phone may be using Tailscale right now, so no process of a test may start it.
const { ChildProcess } = require("child_process");

const TAILSCALE = /(^|[\\/"])tailscale(\.exe)?"?$/i;
const start = ChildProcess.prototype.spawn;

ChildProcess.prototype.spawn = function (options) {
  if (TAILSCALE.test(options.file)) {
    throw new Error("A test tried to start the real Tailscale");
  }
  return start.call(this, options);
};
