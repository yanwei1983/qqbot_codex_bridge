import fs from "node:fs/promises";
import path from "node:path";

type SessionMap = Record<string, string>;

export class SessionStore {
  private readonly sessions = new Map<string, string>();
  private loaded = false;

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    await fs.mkdir(path.dirname(this.filePath), { recursive: true });

    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as SessionMap;
      for (const [userId, threadId] of Object.entries(parsed)) {
        if (userId && threadId) {
          this.sessions.set(userId, threadId);
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw err;
      }
    }

    this.loaded = true;
  }

  get(userId: string): string | undefined {
    return this.sessions.get(userId);
  }

  async set(userId: string, threadId: string): Promise<void> {
    this.sessions.set(userId, threadId);
    await this.persist();
  }

  async delete(userId: string): Promise<boolean> {
    const existed = this.sessions.delete(userId);
    if (existed) {
      await this.persist();
    }
    return existed;
  }

  private async persist(): Promise<void> {
    const payload = JSON.stringify(Object.fromEntries(this.sessions), null, 2);
    await fs.writeFile(this.filePath, payload + "\n", "utf8");
  }
}
