export class TokenBucket {
  private tokens: number;
  private filledAtMs = performance.now();

  constructor(private readonly capacity: number, private readonly tokensPerSecond: number) {
    this.tokens = capacity;
  }

  take(): boolean {
    const nowMs = performance.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((nowMs - this.filledAtMs) / 1_000) * this.tokensPerSecond);
    this.filledAtMs = nowMs;
    if (this.tokens < 1) {
      return false;
    }
    this.tokens -= 1;
    return true;
  }
}
