import * as net from "net";
import { HostEndpoint } from "./hostEndpoint";
import {
  ClientMessage,
  encodeMessage,
  HostedSession,
  HostMessage,
  HostRequest,
  HostStatus,
  LineDecoder,
  parseHostMessage,
  PROTOCOL_VERSION,
  RefusalReason,
} from "./protocol";
import { isSameProof, newNonce, signInProof } from "./signIn";

const MAX_HOST_MESSAGE_CHARS = 64 * 1024 * 1024;
const SIGN_IN_TIMEOUT_MS = 5_000;
const CLOSED_MESSAGE = "The host closed the connection";
const IMPOSTOR_MESSAGE = "Another program is answering in place of the host";

// An error the host answered with. Any other error means its answer is unknown.
export class HostRefusal extends Error {
  constructor(message: string, readonly reason: RefusalReason | undefined) {
    super(message);
  }
}

type HostReply = Extract<HostMessage, { type: "reply" }>;

interface PendingRequest {
  resolve: (reply: HostReply) => void;
  reject: (error: Error) => void;
}

export class HostConnection {
  onMessage: (message: HostMessage) => void = () => undefined;
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private nextRequestId = 1;

  private constructor(readonly socket: net.Socket) {}

  static open(endpoint: HostEndpoint, clientPid = process.pid, idleTimeoutMs = 0): Promise<HostConnection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(endpoint.pipePath);
      const connection = new HostConnection(socket);
      const decoder = new LineDecoder(MAX_HOST_MESSAGE_CHARS);
      socket.setEncoding("utf8");
      const clientNonce = newNonce();
      const signIn = (proof: string, hostNonce: string): void => {
        const nonces = { clientNonce, hostNonce };
        if (!isSameProof(proof, signInProof(endpoint.token, "host", nonces))) {
          reject(new Error(IMPOSTOR_MESSAGE));
          socket.destroy();
          return;
        }
        connection.send({
          type: "hello",
          proof: signInProof(endpoint.token, "client", nonces),
          protocolVersion: PROTOCOL_VERSION,
          clientPid,
        });
      };
      socket.setTimeout(idleTimeoutMs || SIGN_IN_TIMEOUT_MS, () => socket.destroy());
      socket.on("connect", () => connection.send({ type: "challenge", clientNonce }));
      socket.on("data", (chunk: string) => {
        for (const message of decoder.push(chunk).map(parseHostMessage)) {
          if (message?.type === "proof") {
            signIn(message.proof, message.hostNonce);
          } else if (message?.type === "welcome") {
            socket.setTimeout(idleTimeoutMs);
            resolve(connection);
          } else if (message !== undefined) {
            connection.receive(message);
          }
        }
      });
      socket.on("error", reject);
      socket.on("close", () => {
        const closedError = new Error(CLOSED_MESSAGE);
        reject(closedError);
        connection.pendingRequests.forEach((pending) => pending.reject(closedError));
        connection.pendingRequests.clear();
      });
    });
  }

  send(message: ClientMessage): void {
    if (this.socket.writable) {
      this.socket.write(encodeMessage(message));
    }
  }

  request(request: HostRequest): Promise<HostReply> {
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      if (!this.socket.writable) {
        reject(new Error(CLOSED_MESSAGE));
        return;
      }
      this.pendingRequests.set(requestId, { resolve, reject });
      this.send({ ...request, requestId });
    });
  }

  async listSessions(): Promise<HostedSession[]> {
    return (await this.request({ type: "list" })).sessions ?? [];
  }

  async status(): Promise<HostStatus> {
    const { status } = await this.request({ type: "status" });
    if (status === undefined) {
      throw new Error("The host did not report its status");
    }
    return status;
  }

  close(): void {
    this.socket.destroy();
  }

  private receive(message: HostMessage): void {
    const requestId = message.type === "reply" || message.type === "error" ? message.requestId : undefined;
    const pending = requestId === undefined ? undefined : this.pendingRequests.get(requestId);
    if (requestId === undefined || pending === undefined) {
      this.onMessage(message);
      return;
    }
    this.pendingRequests.delete(requestId);
    if (message.type === "error") {
      pending.reject(new HostRefusal(message.message, message.reason));
    } else if (message.type === "reply") {
      pending.resolve(message);
    }
  }
}
