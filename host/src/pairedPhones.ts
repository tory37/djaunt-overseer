import { createHash, randomBytes, timingSafeEqual } from "crypto";
import * as fs from "fs";
import { writePrivateJson } from "./hostFiles";
import { PairedPhone } from "./protocol";

const SECRET_BYTES = 32;
const PHONE_ID_BYTES = 8;
const SAVE_LAST_SEEN_EVERY_MS = 60_000;
const OFFER_LIFETIME_MS = 5 * 60_000;

type SavedPhone = Omit<PairedPhone, "isConnected"> & { tokenHash: string; pushToken?: string };

function newSecret(): string {
  return randomBytes(SECRET_BYTES).toString("base64url");
}

function hashOf(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function isSameHash(left: string, right: string): boolean {
  return left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function isSavedPhone(value: unknown): value is SavedPhone {
  const { phoneId, name, tokenHash, pairedAtMs } = (value ?? {}) as Partial<SavedPhone>;
  return typeof phoneId === "string" && typeof name === "string" && typeof tokenHash === "string" && typeof pairedAtMs === "number";
}

function readSavedPhones(filePath: string): SavedPhone[] {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(saved) ? saved.filter(isSavedPhone) : [];
  } catch {
    return [];
  }
}

export class PairedPhones {
  private readonly phones: Map<string, SavedPhone>;
  private readonly lastSeenSavedAtMs = new Map<string, number>();
  private isSaveDue = false;

  constructor(private readonly filePath: string, private readonly nowMs: () => number) {
    this.phones = new Map(readSavedPhones(filePath).map((phone) => [phone.phoneId, phone]));
  }

  get count(): number {
    return this.phones.size;
  }

  list(): Omit<PairedPhone, "isConnected">[] {
    return [...this.phones.values()].map(({ phoneId, name, pairedAtMs, lastSeenMs }) => ({ phoneId, name, pairedAtMs, lastSeenMs }));
  }

  add(name: string): { phoneId: string; token: string } {
    const phoneId = randomBytes(PHONE_ID_BYTES).toString("hex");
    const secret = newSecret();
    const nowMs = this.nowMs();
    this.phones.set(phoneId, { phoneId, name, tokenHash: hashOf(secret), pairedAtMs: nowMs, lastSeenMs: nowMs });
    this.save();
    return { phoneId, token: `${phoneId}.${secret}` };
  }

  // One app has one address, so an earlier pairing of the same phone gives it up.
  setPushToken(phoneId: string, pushToken: string | undefined): void {
    const phone = this.phones.get(phoneId);
    if (phone === undefined || phone.pushToken === pushToken) {
      return;
    }
    if (pushToken !== undefined) {
      this.forgetPushToken(pushToken);
    }
    phone.pushToken = pushToken;
    this.save();
  }

  forgetPushToken(pushToken: string): void {
    const owners = [...this.phones.values()].filter((phone) => phone.pushToken === pushToken);
    owners.forEach((phone) => delete phone.pushToken);
    if (owners.length > 0) {
      this.save();
    }
  }

  pushTargets(): { phoneId: string; pushToken: string }[] {
    return [...this.phones.values()].flatMap(({ phoneId, pushToken }) => (typeof pushToken === "string" ? [{ phoneId, pushToken }] : []));
  }

  remove(phoneId: string): void {
    this.phones.delete(phoneId);
    this.save();
  }

  phoneIdOfToken(token: string): string | undefined {
    const separatorIndex = token.indexOf(".");
    const phone = this.phones.get(token.slice(0, Math.max(0, separatorIndex)));
    return phone !== undefined && isSameHash(hashOf(token.slice(separatorIndex + 1)), phone.tokenHash) ? phone.phoneId : undefined;
  }

  markSeen(phoneId: string): void {
    const phone = this.phones.get(phoneId);
    if (phone === undefined) {
      return;
    }
    phone.lastSeenMs = this.nowMs();
    if (phone.lastSeenMs - (this.lastSeenSavedAtMs.get(phoneId) ?? 0) >= SAVE_LAST_SEEN_EVERY_MS) {
      this.lastSeenSavedAtMs.set(phoneId, phone.lastSeenMs);
      // The next check saves it, so a file that can't be written never fails a phone's request.
      this.isSaveDue = true;
    }
  }

  // A virus scanner can hold the file for a moment, and a removed phone that stays in it would be back after a restart.
  saveIfDue(): void {
    if (this.isSaveDue) {
      this.save();
    }
  }

  private save(): void {
    this.isSaveDue = true;
    writePrivateJson(this.filePath, [...this.phones.values()]);
    this.isSaveDue = false;
  }
}

// One code at a time. It dies when it is used, replaced, withdrawn or too old. Wrong guesses leave it alone: its 256 random
// bits can't be guessed, and a limit would let any device on the tailnet block pairing.
export class PairingDesk {
  private offer: { secretHash: string; expiresAtMs: number } | undefined;

  constructor(private readonly nowMs: () => number) {}

  get isOffering(): boolean {
    return this.offer !== undefined && this.nowMs() < this.offer.expiresAtMs;
  }

  open(): { secret: string; expiresAtMs: number } {
    const secret = newSecret();
    const expiresAtMs = this.nowMs() + OFFER_LIFETIME_MS;
    this.offer = { secretHash: hashOf(secret), expiresAtMs };
    return { secret, expiresAtMs };
  }

  withdraw(): void {
    this.offer = undefined;
  }

  redeem(secret: string): boolean {
    if (this.offer === undefined || !this.isOffering || !isSameHash(hashOf(secret), this.offer.secretHash)) {
      return false;
    }
    this.offer = undefined;
    return true;
  }
}
