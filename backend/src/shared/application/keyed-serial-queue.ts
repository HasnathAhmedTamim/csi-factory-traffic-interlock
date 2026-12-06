/**
 * Runs async tasks one at a time per key (e.g. per junction) while different keys run in parallel.
 * This is the in-process "actor" for a junction; cross-instance safety comes from database row locks.
 */
export class KeyedSerialQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    // The chain continues after a failed task; the failure is still returned to its caller.
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Number of keys with queued or running work (for diagnostics and tests). */
  get activeKeys(): number {
    return this.tails.size;
  }

  /** Resolves once no work is queued or running for any key (including work queued meanwhile). */
  async idle(): Promise<void> {
    while (this.tails.size > 0) await Promise.all(this.tails.values());
  }
}
