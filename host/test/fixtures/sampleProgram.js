const FLOOD_LINES = 60_000;
const TICKS = 200;
const say = (text) => process.stdout.write(`${text}\r\n`);

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
say(`ready ${process.stdout.columns}x${process.stdout.rows} ${process.env.SAMPLE_VAR ?? ""} ${process.cwd()}`);
process.stdout.on("resize", () => say(`size ${process.stdout.columns}x${process.stdout.rows}`));

function flood() {
  for (let line = 0; line < FLOOD_LINES; line++) {
    process.stdout.write(`flood ${line}\r\n`);
  }
  say("flood-done");
}

function tickSlowly() {
  let tick = 0;
  const ticker = setInterval(() => {
    say(`tick ${tick++}`);
    if (tick === TICKS) {
      clearInterval(ticker);
    }
  }, 5);
}

process.stdin.on("data", (typed) => {
  if (typed === "q") {
    say("bye");
    process.exit(7);
  } else if (typed === "f") {
    flood();
  } else if (typed === "c") {
    tickSlowly();
  } else {
    say(`got ${JSON.stringify(typed)}`);
  }
});
