import type { UpgradeStop } from "@work-intelligence/schema";

/** A failure as the shell keeps it: its code and, for a stopped database upgrade, what became of the file. */
export interface ShellFailure {
  readonly code: string;
  readonly upgrade?: UpgradeStop;
}

export interface RecordedError extends ShellFailure {
  readonly at: string;
}

export class RecentErrors {
  private readonly capacity: number;
  private readonly entries: RecordedError[] = [];

  constructor(capacity = 20) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive integer");
    this.capacity = capacity;
  }

  record(failure: ShellFailure, at: Date): void {
    this.entries.push({
      code: failure.code,
      ...(failure.upgrade ? { upgrade: failure.upgrade } : {}),
      at: at.toISOString(),
    });
    if (this.entries.length > this.capacity) this.entries.shift();
  }

  clear(): void {
    this.entries.length = 0;
  }

  replaceWith(failure: ShellFailure, at: Date): void {
    this.clear();
    this.record(failure, at);
  }

  list(): readonly RecordedError[] {
    return [...this.entries];
  }

  latest(): RecordedError | undefined {
    return this.entries[this.entries.length - 1];
  }
}
