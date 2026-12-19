// Signs a hook in as the real host does, and then misbehaves in the way it is told.
const { createInterface } = require("readline");
const net = require("net");
const { newNonce, signInProof } = require("../../dist/host/src/signIn");

const [pipePath, token, behaviour] = process.argv.slice(2);
const DECISIONS = {
  nonsense: "yes",
  unknownKind: { kind: "always" },
  wrongKind: { kind: "answer", answers: [{ selected: [0] }] },
  isAllowed: { behavior: "allow" },
};

function answerAsk(socket, send, requestId) {
  if (behaviour === "holding") {
    setInterval(() => send({ type: "stillAsking" }), 200);
  } else if (behaviour === "garbled") {
    socket.write("{{{\n\0\n[]\n");
  } else if (behaviour === "refusing") {
    send({ type: "error", requestId, message: "no" });
  } else if (behaviour !== "silent") {
    send({ type: "reply", requestId, decision: DECISIONS[behaviour] });
  }
}

const server = net.createServer((socket) => {
  const send = (message) => socket.write(`${JSON.stringify(message)}\n`);
  socket.on("error", () => undefined);
  createInterface({ input: socket }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.type === "challenge") {
      const nonces = { clientNonce: message.clientNonce, hostNonce: newNonce() };
      const proof = behaviour === "impostor" ? "0".repeat(64) : signInProof(token, "host", nonces);
      send({ type: "proof", proof, hostNonce: nonces.hostNonce });
    } else if (message.type === "hello") {
      send({ type: "welcome" });
    } else if (message.type === "askPhone") {
      process.send("asked");
      answerAsk(socket, send, message.requestId);
    }
  });
});
server.listen(pipePath, () => process.send("listening"));
