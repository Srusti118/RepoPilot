export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

interface Entry {
  day: string;
  total: number;
  inFlight: number;
}

export class UsageTracker {
  private readonly entries = new Map<string, Entry>();

  start(repository: string, limit?: number): { entry: Entry; allowed: boolean } {
    const day = new Date().toISOString().slice(0, 10);
    this.cleanup(day);
    const key = `${day}/${repository.toLowerCase()}`;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { day, total: 0, inFlight: 0 };
      this.entries.set(key, entry);
    }
    if (limit !== undefined && entry.total >= limit) return { entry, allowed: false };
    entry.inFlight++;
    return { entry, allowed: true };
  }

  finish(entry: Entry, usage?: TokenUsage): number {
    if (usage) entry.total += usage.inputTokens + usage.outputTokens + usage.cacheCreationTokens + usage.cacheReadTokens;
    entry.inFlight--;
    const total = entry.total;
    this.cleanup(new Date().toISOString().slice(0, 10));
    return total;
  }

  private cleanup(today: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.day < today && entry.inFlight === 0) this.entries.delete(key);
    }
  }
}
