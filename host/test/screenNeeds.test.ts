import { beforeEach, describe, expect, it } from "vitest";
import { ScreenNeeds } from "../src/screenNeeds";

const HOSTED = { sessionId: "codex-launch-1", launchId: "codex-launch-1", cli: "codex" };

describe("a session that a phone started with a prompt", () => {
  const session = { isStopping: false, screen: async () => ({ text: "still", isPasteBracketed: false }) };
  let mayHaveChat: boolean;
  let told: number;
  let needs: ScreenNeeds;

  beforeEach(() => {
    mayHaveChat = false;
    told = 0;
    needs = new ScreenNeeds({
      hostedSessions: () => [HOSTED as never],
      sessionOf: () => session as never,
      hasChatStarted: async () => false,
      mayHaveChat: () => mayHaveChat,
      isAskingInTerminal: () => false,
      isAnswerPending: () => false,
      isInFront: () => false,
      startLimitMs: 0,
      restMs: 0,
      askLimitMs: 0,
      onNeeded: () => (told += 1),
    });
    needs.expectChat(HOSTED.launchId);
  });

  it("doesn't need its screen, and nobody is told, while a chat exists that could be its own", async () => {
    mayHaveChat = true;
    await needs.check();
    expect(needs.isNeeded(session as never)).toBe(false);
    expect(told).toBe(0);
  });

  it("no longer needs its screen once such a chat shows up, and needs it again when that chat was another's", async () => {
    await needs.check();
    expect(needs.isNeeded(session as never)).toBe(true);
    mayHaveChat = true;
    await needs.check();
    expect(needs.isNeeded(session as never)).toBe(false);
    mayHaveChat = false;
    await needs.check();
    expect(needs.isNeeded(session as never)).toBe(true);
  });
});