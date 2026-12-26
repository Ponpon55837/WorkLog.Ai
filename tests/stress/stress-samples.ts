// What the stress run measures of the processes that share a database with the projections (#659), in milliseconds. A
// worker sends its samples with its counters; samples of a process killed since its last report are lost. Nothing here
// is a limit: times are the machine's.
import type { DatabaseSync } from "node:sqlite";

export type Measure =
  /** How late a timer of the API's thread fires. */
  | "eventLoopDelay"
  /** From when a request was due to its answer, so that the wait for the thread counts. */
  | "request"
  /** One whole write of a writer, its wait for the lock included. */
  | "foregroundWrite"
  /** From the lock taken to COMMIT returned, for a writer's write and for a slice. */
  | "foregroundHold"
  | "advanceHold"
  /** From a commit seen to every projection having passed it. */
  | "commitToVisible"
  /** At each look, the age of the oldest commit seen that a projection has not passed. */
  | "oldestWait";

export type Samples = Partial<Record<Measure, number[]>>;

export interface Distribution {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export class SampleSet {
  private samples: Samples = {};

  public record(measure: Measure, ms: number): void {
    (this.samples[measure] ??= []).push(ms);
  }

  public time<T>(measure: Measure, operation: () => T): T {
    const started = performance.now();
    try {
      return operation();
    } finally {
      this.record(measure, performance.now() - started);
    }
  }

  /** What was recorded since the last call. */
  public take(): Samples {
    const taken = this.samples;
    this.samples = {};
    return taken;
  }

  public add(more: Samples): void {
    for (const [measure, values] of Object.entries(more) as Array<[Measure, number[]]>) {
      for (const value of values) this.record(measure, value);
    }
  }

  public report(): Partial<Record<Measure, Distribution>> {
    return Object.fromEntries(
      Object.entries(this.samples).map(([measure, values]) => [measure, distributionOf(values)]),
    );
  }
}

/** Nearest-rank percentiles, to a hundredth. */
export function distributionOf(values: readonly number[]): Distribution {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number): number =>
    Number((sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0).toFixed(2));
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

/** Records every IMMEDIATE transaction of the connection as what `kind` says it is when it takes the lock. */
export function measureHolds(db: DatabaseSync, samples: SampleSet, kind: () => Measure): void {
  const exec = db.exec.bind(db);
  let open: { measure: Measure; since: number } | undefined;
  db.exec = (sql) => {
    exec(sql);
    if (sql === "BEGIN IMMEDIATE") open = { measure: kind(), since: performance.now() };
    else if (open && sql === "COMMIT") {
      samples.record(open.measure, performance.now() - open.since);
      open = undefined;
    } else if (sql === "ROLLBACK") open = undefined;
  };
}

/** Records how late a timer of `everyMs` fires; the returned function stops it. */
export function measureEventLoop(samples: SampleSet, everyMs: number): () => void {
  let due = performance.now() + everyMs;
  let timer: NodeJS.Timeout;
  const fire = (): void => {
    const now = performance.now();
    samples.record("eventLoopDelay", Math.max(0, now - due));
    due = now + everyMs;
    timer = setTimeout(fire, everyMs);
  };
  timer = setTimeout(fire, everyMs);
  return () => clearTimeout(timer);
}

/**
 * Follows the queue from outside: each look notes a new highest revision with its time, and takes from the front those
 * at or below the lowest checkpoint. A queue of (revision, time) ascending in both, so O(1) amortized a look; times are
 * exact to one look.
 */
export function followQueue(db: DatabaseSync, samples: SampleSet): () => void {
  const read = db.prepare(
    `SELECT (SELECT MAX(revision) FROM record_changes) AS head, (SELECT MIN(last_revision) FROM projection_state) AS done`,
  );
  const waiting: Array<{ revision: number; since: number }> = [];
  let highest = Number(read.get()!.head ?? 0);
  return () => {
    const { head, done } = read.get() as { head: number | null; done: number | null };
    const now = performance.now();
    if (done === null) return;
    if (head !== null && head > highest) {
      highest = head;
      waiting.push({ revision: head, since: now });
    }
    while (waiting[0] && waiting[0].revision <= done) {
      samples.record("commitToVisible", now - waiting.shift()!.since);
    }
    samples.record("oldestWait", waiting[0] ? now - waiting[0].since : 0);
  };
}
