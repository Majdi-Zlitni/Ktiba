export type SaveStatus = "saved" | "saving" | "error";
export type Save = (content: string, revision: number) => Promise<number>;

export class RecoveryWriter {
  private content: string;
  private savedContent: string;
  private revision: number;
  private running: Promise<void> | null = null;
  private failure: unknown = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    content: string,
    revision: number,
    private readonly save: Save,
    private readonly report: (status: SaveStatus, error?: string) => void,
  ) {
    this.content = content;
    this.savedContent = content;
    this.revision = revision;
  }

  update(content: string) {
    this.content = content;
    if (this.failure) return;
    if (this.timer !== null) clearTimeout(this.timer);
    if (!this.running && this.content === this.savedContent) {
      this.timer = null;
      this.report("saved");
      return;
    }
    this.report("saving");
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush().catch(() => {});
    }, 350);
  }

  retry() {
    this.failure = null;
    return this.flush();
  }

  flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.running) return this.running;
    if (this.failure) return Promise.reject(this.failure);
    if (this.content === this.savedContent) return Promise.resolve();
    this.running = this.drain().then(() => {
      this.running = null;
      return this.content !== this.savedContent ? this.flush() : undefined;
    }, (error: unknown) => {
      this.running = null;
      throw error;
    });
    return this.running;
  }

  private async drain() {
    while (this.content !== this.savedContent) {
      const snapshot = this.content;
      this.report("saving");
      try {
        this.revision = await this.save(snapshot, this.revision);
      } catch (error) {
        this.failure = error || new Error("Unknown storage error");
        this.report("error", String(this.failure));
        throw this.failure;
      }
      this.savedContent = snapshot;
    }
    this.report("saved");
  }
}
