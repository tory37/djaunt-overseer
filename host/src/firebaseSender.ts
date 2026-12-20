import { sign } from "crypto";
import * as fs from "fs";
import { parseObject } from "./protocol";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://fcm.googleapis.com/v1";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const ACCESS_LIFETIME_SECONDS = 3600;
const RENEW_ACCESS_BEFORE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [2_000, 8_000];
const PROJECT_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
// Firebase's words for an address that no longer belongs to this app on a phone.
const PHONE_GONE_CODES = ["UNREGISTERED", "SENDER_ID_MISMATCH"];

export interface PushMessage {
  // Google can read this, so it holds nothing a person wrote.
  data: Record<string, string>;
  lifetimeSeconds: number;
}

export type PushResult = "sent" | "phoneGone" | "failed";

export interface PushSender {
  isSetUp(): boolean;
  send(pushToken: string, message: PushMessage): Promise<PushResult>;
}

export interface FirebaseSenderOptions {
  keyPath: string;
  log: (message: string) => void;
  nowMs?: () => number;
  tokenUrl?: string;
  sendUrl?: string;
  retryDelaysMs?: number[];
}

interface ServiceKey {
  projectId: string;
  email: string;
  privateKey: string;
}

function base64Url(content: object): string {
  return Buffer.from(JSON.stringify(content)).toString("base64url");
}

// Talks to Firebase with the service account key that the user downloaded. No error repeats the key or a phone's address.
export class FirebaseSender implements PushSender {
  private access: { token: string; email: string; endsAtMs: number } | undefined;

  constructor(private readonly options: FirebaseSenderOptions) {}

  isSetUp(): boolean {
    return this.readKey() !== undefined;
  }

  async send(pushToken: string, message: PushMessage): Promise<PushResult> {
    const retryDelaysMs = [...(this.options.retryDelaysMs ?? RETRY_DELAYS_MS)];
    for (;;) {
      const outcome = await this.sendOnce(pushToken, message).catch((error: Error) => ({ problem: error.name, isWorthRetry: true }));
      if (typeof outcome === "string") {
        return outcome;
      }
      const delayMs = outcome.isWorthRetry ? retryDelaysMs.shift() : undefined;
      if (delayMs === undefined) {
        this.options.log(`a notification was not sent: ${outcome.problem}`);
        return "failed";
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  private async sendOnce(pushToken: string, message: PushMessage): Promise<PushResult | { problem: string; isWorthRetry: boolean }> {
    const key = this.readKey();
    if (key === undefined) {
      return { problem: "there is no Firebase key", isWorthRetry: false };
    }
    const accessToken = await this.accessTokenFor(key);
    if (typeof accessToken !== "string") {
      return accessToken;
    }
    const { data, lifetimeSeconds } = message;
    const response = await fetch(`${this.options.sendUrl ?? SEND_URL}/projects/${key.projectId}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      // Without a "notification" the app itself shows it, in words that never leave the phone.
      body: JSON.stringify({ message: { token: pushToken, data, android: { priority: "HIGH", ttl: `${lifetimeSeconds}s` } } }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const answer = await response.text();
    if (response.ok) {
      return "sent";
    }
    if (PHONE_GONE_CODES.some((code) => answer.includes(`"${code}"`))) {
      return "phoneGone";
    }
    if (response.status === 401) {
      this.access = undefined;
    }
    return { problem: `Firebase answered ${response.status}`, isWorthRetry: response.status === 401 || response.status >= 500 };
  }

  private async accessTokenFor(key: ServiceKey): Promise<string | { problem: string; isWorthRetry: boolean }> {
    const nowMs = (this.options.nowMs ?? Date.now)();
    if (this.access !== undefined && this.access.email === key.email && nowMs < this.access.endsAtMs - RENEW_ACCESS_BEFORE_MS) {
      return this.access.token;
    }
    const issuedAt = Math.floor(nowMs / 1000);
    const claims = { iss: key.email, scope: SCOPE, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + ACCESS_LIFETIME_SECONDS };
    const unsigned = `${base64Url({ alg: "RS256", typ: "JWT" })}.${base64Url(claims)}`;
    let signature: string;
    try {
      signature = sign("RSA-SHA256", Buffer.from(unsigned), key.privateKey).toString("base64url");
    } catch {
      return { problem: "the Firebase key is damaged", isWorthRetry: false };
    }
    const response = await fetch(this.options.tokenUrl ?? TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({ grant_type: GRANT_TYPE, assertion: `${unsigned}.${signature}` }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const { access_token: token, expires_in: lifetimeSeconds } = parseObject(await response.text()) ?? {};
    if (!response.ok || typeof token !== "string") {
      return { problem: `Google refused the Firebase key with ${response.status}`, isWorthRetry: response.status >= 500 };
    }
    const endsAtMs = nowMs + (typeof lifetimeSeconds === "number" ? lifetimeSeconds : ACCESS_LIFETIME_SECONDS) * 1000;
    this.access = { token, email: key.email, endsAtMs };
    return token;
  }

  // Read each time, so a new key works without a restart.
  private readKey(): ServiceKey | undefined {
    let keyText: string;
    try {
      keyText = fs.readFileSync(this.options.keyPath, "utf8");
    } catch {
      return undefined;
    }
    const { project_id: projectId, client_email: email, private_key: privateKey } = parseObject(keyText) ?? {};
    const isComplete = typeof projectId === "string" && PROJECT_ID_PATTERN.test(projectId) && typeof email === "string" && typeof privateKey === "string";
    return isComplete ? { projectId, email, privateKey } : undefined;
  }
}
