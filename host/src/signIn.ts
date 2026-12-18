import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export interface SignInNonces {
  clientNonce: string;
  hostNonce: string;
}

export function newNonce(): string {
  return randomBytes(32).toString("hex");
}

// Each side proves it knows the token, so the token itself never crosses the pipe.
export function signInProof(token: string, prover: "host" | "client", { clientNonce, hostNonce }: SignInNonces): string {
  return createHmac("sha256", token).update(JSON.stringify([prover, clientNonce, hostNonce])).digest("hex");
}

export function isSameProof(received: string, expected: string): boolean {
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}