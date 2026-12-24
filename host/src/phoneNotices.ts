import { PushSender } from "./firebaseSender";
import { PairedPhones } from "./pairedPhones";
import { PhoneError } from "./phoneProtocol";

// A notice that arrives later than this is no longer worth an interruption.
const LIFETIME_SECONDS = { needsAnswer: 24 * 60 * 60, finished: 4 * 60 * 60, test: 60 };
const PUSH_TOKEN_PATTERN = /^[\w:.-]{20,4096}$/;

type NoticeKind = keyof typeof LIFETIME_SECONDS;

export interface PhoneNoticesOptions {
  phones: PairedPhones;
  sender: PushSender;
  // A phone stopped taking notices.
  onPhoneGone: () => void;
  log: (message: string) => void;
}

// Tells phones that a session wants attention. Google delivers it, so it says which session by its id and nothing else.
export class PhoneNotices {
  constructor(private readonly options: PhoneNoticesOptions) {}

  get canReachPhone(): boolean {
    return this.options.phones.pushTargets().length > 0 && this.options.sender.isSetUp();
  }

  setPushToken(phoneId: string, value: unknown): { canNotify: boolean } {
    if (value !== null && (typeof value !== "string" || !PUSH_TOKEN_PATTERN.test(value))) {
      throw new PhoneError("badRequest", "That isn't a push token");
    }
    this.options.phones.setPushToken(phoneId, value ?? undefined);
    if (value === null) {
      this.options.onPhoneGone();
    }
    return { canNotify: this.options.sender.isSetUp() };
  }

  // Whether at least one phone was told.
  async notify(kind: Exclude<NoticeKind, "test">, sessionId: string): Promise<boolean> {
    const targets = this.canReachPhone ? this.options.phones.pushTargets() : [];
    const results = await Promise.all(targets.map((target) => this.sendTo(target, kind, sessionId)));
    return results.includes("sent");
  }

  async test(phoneId: string): Promise<void> {
    const target = this.options.phones.pushTargets().find((candidate) => candidate.phoneId === phoneId);
    if (!this.options.sender.isSetUp()) {
      throw new PhoneError("cantNotify", "This computer has no Firebase key yet.");
    }
    if (target === undefined) {
      throw new PhoneError("cantNotify", "Notifications are off for this phone. Turn them on again.");
    }
    if ((await this.sendTo(target, "test")) !== "sent") {
      throw new PhoneError("cantNotify", "Firebase didn't take the notification. The host log on the computer says why.");
    }
  }

  private async sendTo({ phoneId, pushToken }: { phoneId: string; pushToken: string }, kind: NoticeKind, sessionId?: string): Promise<string> {
    const data = { kind, phoneId, ...(sessionId === undefined ? {} : { sessionId }) };
    const result = await this.options.sender.send(pushToken, { data, lifetimeSeconds: LIFETIME_SECONDS[kind] });
    this.options.log(`notification "${kind}": ${result}`);
    if (result === "phoneGone") {
      this.options.phones.forgetPushToken(pushToken);
      this.options.onPhoneGone();
    }
    return result;
  }
}
