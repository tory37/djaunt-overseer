import { HostLifecycle } from "../../src/hostLifecycle";

const [directory, shippedDir, startTaskName, choice] = process.argv.slice(2);

const lifecycle = new HostLifecycle({
  directory,
  shippedDir,
  startTaskName,
  ownerId: "this window",
  log: (message) => console.log(message),
});

void lifecycle.apply(() => choice === "on").then((outcome) => {
  console.log(JSON.stringify(outcome));
  process.exit();
});
