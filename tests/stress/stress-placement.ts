// Whether the projections may stay on the thread that answers requests (#659): one load run twice, with every process
// sweeping as in the product, and with no projection at all. Writes are offered at the same times in both, so that the
// difference is the projections' and not that of a faster closed loop.
import { BarrierSandbox, type Waiter } from "../helpers/old-writer-barrier.js";
import { prepareDatabase, removeTree, spawnRole } from "./stress-sandbox.js";
import { type Distribution, type Measure, type Samples, SampleSet } from "./stress-samples.js";
import { type Role, WRITER_COUNT } from "./stress-support.js";

const WRITE_EVERY_MS = 150;
const BESIDE_THE_WRITERS: readonly Role[] = ["api", "sweeper", "observer", "churner", "reader-long", "reader-short"];

export interface Arm {
  writes: number;
  fatals: string[];
  measures: Partial<Record<Measure, Distribution>>;
}

type Percentile = "p95" | "p99" | "max";

/** What the projections add to a request, beside what one ordinary write takes of the same thread without them. */
interface Comparison {
  addedToRequest: number;
  oneWrite: number;
  /** `addedToRequest <= oneWrite`: at this percentile a sweep costs no more than a write the thread already carries. */
  within: boolean;
}

export type Placement = Record<Percentile, Comparison>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Writes due every WRITE_EVERY_MS, each sent once the one before it was acknowledged. Returns how many were. */
async function driveWriter(writer: Waiter, offset: number, until: number): Promise<number> {
  let writes = 0;
  for (let due = performance.now() + offset; due < until; due += WRITE_EVERY_MS) {
    await sleep(Math.max(0, due - performance.now()));
    writer.send({ type: "go" });
    await writer.waitFor("ack");
    writes += 1;
  }
  return writes;
}

export async function runArm(options: { seed: number; seconds: number; advance: boolean }): Promise<Arm> {
  const { seed, seconds, advance } = options;
  const sandbox = new BarrierSandbox();
  const samples = new SampleSet();
  const fatals: string[] = [];
  const spawn = (role: Role, config: Record<string, unknown> = {}): Waiter => {
    const waiter = spawnRole(sandbox, role, { seed, advance, ...config });
    waiter.child.on("message", (message: { type: string; samples?: Samples; error?: string }) => {
      samples.add(message.samples ?? {});
      if (message.type === "fatal") fatals.push(`${role}: ${message.error}`);
    });
    return waiter;
  };
  try {
    prepareDatabase(sandbox, { advance });
    const writers = Array.from({ length: WRITER_COUNT }, (_unused, writer) => spawn("writer", { writer, startSeq: 1 }));
    const workers = [...writers, ...BESIDE_THE_WRITERS.map((role) => spawn(role))];
    await Promise.all(workers.map((worker) => worker.waitFor("ready")));
    const until = performance.now() + seconds * 1000;
    const written = await Promise.all(
      writers.map((writer, index) => driveWriter(writer, (index * WRITE_EVERY_MS) / WRITER_COUNT, until)),
    );
    for (const worker of workers) worker.send({ type: "stop" });
    await Promise.all(workers.map((worker) => worker.exited));
    return { writes: written.reduce((sum, count) => sum + count, 0), fatals, measures: samples.report() };
  } finally {
    await sandbox.stopAll();
    removeTree(sandbox.root);
  }
}

/** At every percentile, because a sweep is rare: it moves the tail of the requests and hardly their 95th percentile. */
export function placementOf(advancing: Arm, control: Arm): Placement {
  const measured = (arm: Arm, measure: Measure): Distribution => {
    const distribution = arm.measures[measure];
    if (!distribution) throw new Error(`nothing was measured of ${measure}`);
    return distribution;
  };
  const compare = (at: Percentile): Comparison => {
    const addedToRequest = Number((measured(advancing, "request")[at] - measured(control, "request")[at]).toFixed(2));
    const oneWrite = measured(control, "foregroundWrite")[at];
    return { addedToRequest, oneWrite, within: addedToRequest <= oneWrite };
  };
  return { p95: compare("p95"), p99: compare("p99"), max: compare("max") };
}
