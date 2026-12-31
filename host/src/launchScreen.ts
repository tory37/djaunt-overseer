import { HostedSession } from "./protocol";
import { TerminalScreen } from "./screenMirror";
import { showsCodexTrustQuestion } from "./trustQuestions";

const LOOK_DELAY_MS = 100;
// Codex draws its trust question well before this. Until then a chat that began elsewhere could pass for this launch's.
const START_LIMIT_MS = 5_000;

// Follows what a launched Codex draws before its chat is known, also while no phone is paired.
export class LaunchScreen {
  private trustAskedAtMs: number | undefined;
  private isDrawn = false;
  private nextLook: NodeJS.Timeout | undefined;

  constructor(private readonly startedAtMs: number, private readonly readScreen: () => Promise<TerminalScreen>) {}

  noteOutput(): void {
    if (this.trustAskedAtMs === undefined) {
      this.nextLook ??= setTimeout(() => void this.look(), LOOK_DELAY_MS).unref();
    }
  }

  describe(): Pick<HostedSession, "trustAskedAtMs" | "isStarting"> {
    if (this.trustAskedAtMs !== undefined) {
      return { trustAskedAtMs: this.trustAskedAtMs };
    }
    const isStarting = !this.isDrawn || Date.now() - this.startedAtMs < START_LIMIT_MS;
    return isStarting ? { isStarting } : {};
  }

  private async look(): Promise<void> {
    this.nextLook = undefined;
    const lookedAtMs = Date.now();
    const { text } = await this.readScreen();
    this.isDrawn ||= text.trim() !== "";
    if (showsCodexTrustQuestion(text)) {
      this.trustAskedAtMs ??= lookedAtMs;
    }
  }
}