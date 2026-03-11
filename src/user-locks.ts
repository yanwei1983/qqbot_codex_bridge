export class UserLocks {
  private readonly locks = new Map<string, Promise<void>>();

  async runExclusive<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    this.locks.set(userId, previous.then(() => current));

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(userId) === current) {
        this.locks.delete(userId);
      }
    }
  }
}
