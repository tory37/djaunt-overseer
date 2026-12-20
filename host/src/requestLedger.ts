const MAX_REMEMBERED_REQUESTS = 500;

// A phone that lost the answer sends the request again, and gets the first one's answer instead of a second prompt or session.
export class RequestLedger {
  private readonly answers = new Map<string, Promise<object>>();

  once(phoneId: string, requestId: string, work: () => Promise<object>): Promise<object> {
    const key = `${phoneId} ${requestId}`;
    const earlier = this.answers.get(key);
    if (earlier !== undefined) {
      return earlier;
    }
    const answer = work();
    this.answers.set(key, answer);
    const oldestKey = this.answers.keys().next().value;
    if (this.answers.size > MAX_REMEMBERED_REQUESTS && oldestKey !== undefined) {
      this.answers.delete(oldestKey);
    }
    return answer;
  }
}
