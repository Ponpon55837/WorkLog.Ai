/** What the reads that answer one call may share. It is dropped when the outermost `run` returns. */
export class ReadScope {
  private values: Map<symbol, Map<string, unknown>> | undefined;

  public run<T>(read: () => T): T {
    if (this.values) return read();
    this.values = new Map();
    try {
      return read();
    } finally {
      this.values = undefined;
    }
  }

  public get active(): boolean {
    return this.values !== undefined;
  }

  /** `undefined` outside `run`, where nothing is shared. */
  public mapOf<T>(owner: symbol): Map<string, T> | undefined {
    if (!this.values) return undefined;
    let map = this.values.get(owner);
    if (!map) this.values.set(owner, (map = new Map()));
    return map as Map<string, T>;
  }
}
