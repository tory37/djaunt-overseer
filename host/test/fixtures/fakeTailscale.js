const fs = require("fs");
const net = require("net");
const path = require("path");

const [stateDir, ...args] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
fs.appendFileSync(path.join(stateDir, "calls.log"), `${args.join(" ")}\n`);

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const foregroundConfigs = () =>
  Object.fromEntries(
    fs
      .readdirSync(stateDir)
      .filter((name) => name.startsWith("foreground-") && isAlive(Number(/\d+/.exec(name)[0])))
      .map((name) => [name, JSON.parse(fs.readFileSync(path.join(stateDir, name), "utf8"))]),
  );

if (state.isServiceDown) {
  fail("failed to connect to local Tailscale service; is Tailscale running?");
}
if (args[0] === "status") {
  console.log(JSON.stringify({ BackendState: state.backendState, Self: { DNSName: state.dnsName, TailscaleIPs: state.addresses } }));
} else if (args[1] === "status") {
  console.log(JSON.stringify({ ...state.userServe, Foreground: foregroundConfigs() }));
} else {
  const port = Number(/^--tcp=(\d+)$/.exec(args[1])[1]);
  const [, targetHost, targetPort] = /^tcp:\/\/(127\.0\.0\.1):(\d+)$/.exec(args[2]);
  if (state.userServe?.TCP?.[port] !== undefined) {
    fail(`sending serve config: listener already exists for port ${port}`);
  }
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(targetPort), targetHost);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  server.listen(port, "127.0.0.1", () => {
    const config = { TCP: { [port]: { TCPForward: `${targetHost}:${targetPort}` } } };
    fs.writeFileSync(path.join(stateDir, `foreground-${process.pid}.json`), JSON.stringify(config));
    console.log("Available within your tailnet:");
  });
}
