// A WAL is reset only when no reader is on it, and under this load one of them always is. So every so many writes the
// readers rest and a checkpoint of each mode that may need them gone runs, while the writers keep writing.
import type { Waiter } from "../helpers/old-writer-barrier.js";

/** Counted in acknowledged writes, not in time, so that a slow machine resets as often per write as a fast one. */
const WRITES_PER_REST = 50;
/** Half way into the first of them, so that a run too short or slow for a whole one still rests. */
const FIRST_REST_AT = WRITES_PER_REST / 2;

export class ReaderRests {
  public rests = 0;
  public writesWhileResting = 0;
  private writes = 0;
  private resting = false;
  private closed = false;
  private last: Promise<void> = Promise.resolve();

  public constructor(
    private readonly readers: () => readonly Waiter[],
    private readonly resetter: () => Waiter,
    private readonly check: () => void,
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
    await Promise.all(
      readers.map((reader) => {
        reader.send({ type: "rest" });
        return reader.waitFor("rested");
      }),
    );
    const resetter = this.resetter();
    resetter.send({ type: "reset" });
    await resetter.waitFor("reset-done");
    for (const reader of readers) reader.send({ type: "resume" });
    this.rests += 1;
    this.check();
  }
}
