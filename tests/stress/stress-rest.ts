// A WAL is reset only when no reader is on it, and under this load one of them always is. So every so many writes the
// readers rest and a checkpoint of each mode that may need them gone runs, while the writers keep writing.
//
// SQLite queues nobody for the write lock, so on a slow machine every try of such a checkpoint can find it taken. A mode
// that did not finish in the time the product gives it runs once more with the writers held: no new write starts, what
// the sweeps have left is finite, and the lock becomes free.
import type { Waiter } from "../helpers/old-writer-barrier.js";
import { type CheckpointMode, RESET_MODES } from "./stress-support.js";

/** Counted in acknowledged writes, not in time, so that a slow machine resets as often per write as a fast one. */
const WRITES_PER_REST = 50;
/** Half way into the first of them, so that a run too short or slow for a whole one still rests. */
const FIRST_REST_AT = WRITES_PER_REST / 2;
/** As long as the product tries to empty the WAL (`emptyWalInTime`). */
const RESET_WITHIN_MS = 5000;

async function restAll(waiters: readonly Waiter[]): Promise<void> {
  await Promise.all(
    waiters.map((waiter) => {
      waiter.send({ type: "rest" });
      return waiter.waitFor("rested");
    }),
  );
}

export class ReaderRests {
  public rests = 0;
  public resting = false;
  public writesWhileResting = 0;
  /** The modes that finished only with the writers held. */
  public readonly heldFor: CheckpointMode[] = [];
  /** Resolved while a writer may start its next write. */
  public writersTurn: Promise<void> = Promise.resolve();
  private writes = 0;
  private closed = false;
  private last: Promise<void> = Promise.resolve();

  public constructor(
    private readonly readers: () => readonly Waiter[],
    private readonly resetter: () => Waiter,
    /** The writers that do not ask for `writersTurn`. */
    private readonly otherWriters: () => readonly Waiter[],
    private readonly check: () => void,
    private readonly resetWithinMs = RESET_WITHIN_MS,
  ) {}

  /** A rest that is due while one is still running is left out. */
  public countWrite(): void {
    this.writes += 1;
    if (this.resting) this.writesWhileResting += 1;
    if (this.writes % WRITES_PER_REST !== FIRST_REST_AT || this.resting || this.closed) return;
    this.resting = true;
    this.last = this.rest().then(() => {
      this.resting = false;
    });
    // A failed rest stays `resting`, so no other one replaces its failure before `close` throws it.
    this.last.catch(() => undefined);
  }

  /** No rest starts from here on: a write under way still acknowledges while the readers are being stopped. */
  public close(): Promise<void> {
    this.closed = true;
    return this.last;
  }

  private async rest(): Promise<void> {
    const readers = this.readers();
    await restAll(readers);
    for (const mode of RESET_MODES) {
      if (!(await this.reset(mode, this.resetWithinMs))) await this.resetWithWritersHeld(mode);
    }
    for (const reader of readers) reader.send({ type: "resume" });
    this.rests += 1;
    this.check();
  }

  /** Whether a checkpoint of `mode` finished; without `withinMs` it is tried until it does. */
  private async reset(mode: CheckpointMode, withinMs?: number): Promise<boolean> {
    const resetter = this.resetter();
    resetter.send({ type: "reset", mode, withinMs });
    return (await resetter.waitFor<{ type: string; finished: boolean }>("reset-done")).finished;
  }

  private async resetWithWritersHeld(mode: CheckpointMode): Promise<void> {
    const { promise, resolve: release } = Promise.withResolvers<void>();
    this.writersTurn = promise;
    this.heldFor.push(mode);
    const others = this.otherWriters();
    await restAll(others);
    if (!(await this.reset(mode))) throw new Error(`${mode} did not finish with the readers and the writers at rest.`);
    for (const writer of others) writer.send({ type: "resume" });
    release();
  }
}
