import { describeSamples } from "./samples.mjs";

/*
 * A load sent by the calendar and not by the answers. Operation i is due at start + i * interval, whether or not the one
 * before it is done, and its wait counts from there: a sender that waits for its answer before it asks again leaves out
 * every request a user would have made meanwhile (coordinated omission, https://github.com/giltene/wrk2#readme).
 *
 *   wait = received - planned = queue + processing,   queue = sent - planned,   processing = received - sent
 *   planned operations = unsent + unknown + succeeded + failed, at the cutoff
 *
 * One clock, the main process's, makes all three marks. A retry is the same operation: it keeps its id and its marks.
 */

/**
 * `unsent`: the cutoff came first. `unknown`: it was sent and nobody answered whether it was done. `failed`: refused, or
 * still busy at the cutoff, so nothing was written.
 * @typedef {{ id: string, kind: string, plannedMs: number, sentMs?: number, receivedMs?: number, attempts: number, state: "unsent" | "unknown" | "succeeded" | "failed", done?: boolean, error?: string }} Operation
 */
/** @typedef {{ now(): number, sleepUntil(ms: number): Promise<void> }} Clock */
/**
 * One sender with its own connection, so one operation at a time. `send` answers "succeeded", "failed" or "busy" (sent
 * again after `retryMs`), and throws when the process that had the operation is gone.
 * @typedef {{ kind: string, intervalMs: number, retryMs: number, send: (id: string) => Promise<"succeeded" | "failed" | "busy"> }} Stream
 */

const LATE = "late";

/** @param {Stream} stream @param {number} startMs @param {number} durationMs @returns {Operation[]} */
function scheduleOf({ kind, intervalMs }, startMs, durationMs) {
  return Array.from({ length: Math.ceil(durationMs / intervalMs) }, (_, index) => ({
    id: `${kind}-${index}`,
    kind,
    plannedMs: startMs + index * intervalMs,
    attempts: 0,
    state: "unsent",
  }));
}

/** @param {Operation} operation @param {Stream} stream @param {Clock} clock @param {number} cutoffMs @param {Promise<string>} late */
async function perform(operation, stream, clock, cutoffMs, late) {
  operation.sentMs = clock.now();
  operation.state = "unknown";
  for (;;) {
    operation.attempts += 1;
    const answer = await Promise.race([stream.send(operation.id), late]).catch((error) => {
      operation.error = String(error?.message ?? error);
      return LATE;
    });
    if (answer === LATE) return;
    if (answer !== "busy" || clock.now() + stream.retryMs >= cutoffMs) {
      operation.receivedMs = clock.now();
      operation.state = answer === "succeeded" ? "succeeded" : "failed";
      return;
    }
    await clock.sleepUntil(clock.now() + stream.retryMs);
  }
}

/**
 * Sends every stream on its schedule for `durationMs`; `graceMs` after it is the cutoff, when what is not answered stays
 * as it is.
 * @param {{ clock: Clock, streams: Stream[], durationMs: number, graceMs: number }} options
 * @returns {Promise<{ operations: Operation[], cutoffMs: number }>}
 */
export async function runOpenLoad({ clock, streams, durationMs, graceMs }) {
  const startMs = clock.now();
  const cutoffMs = startMs + durationMs + graceMs;
  const late = clock.sleepUntil(cutoffMs).then(() => LATE);
  const schedules = streams.map((stream) => ({ stream, operations: scheduleOf(stream, startMs, durationMs) }));
  await Promise.all(
    schedules.map(async ({ stream, operations }) => {
      for (const operation of operations) {
        await clock.sleepUntil(operation.plannedMs);
        if (clock.now() >= cutoffMs) return;
        await perform(operation, stream, clock, cutoffMs, late);
      }
    }),
  );
  return { operations: schedules.flatMap(({ operations }) => operations), cutoffMs };
}

/**
 * What became of the writes nobody answered for, looked up by their own ids once their sender is gone; and the problems:
 * a write that is not in the database exactly as often as its answer says.
 * @param {Operation[]} operations @param {(id: string) => number} rowsOf
 */
export function settleWrites(operations, rowsOf) {
  const problems = [];
  for (const operation of operations) {
    const rows = rowsOf(operation.id);
    if (operation.state === "unknown") operation.done = rows === 1;
    const allowed = { succeeded: [1], failed: [0], unsent: [0], unknown: [0, 1] }[operation.state];
    if (!allowed.includes(rows))
      problems.push(`${operation.id} ${operation.state}, and the database has it ${rows} times`);
  }
  return problems;
}

/**
 * One kind's numbers. An operation without an answer waited at least until the cutoff, so it counts with that
 * (`unanswered` of them): left out, the slowest would not be in the numbers. `delayed`: sent after the next was due.
 * @param {Operation[]} operations @param {{ cutoffMs: number, intervalMs: number, planned: number }} load
 */
export function summarizeLoad(operations, { cutoffMs, intervalMs, planned }) {
  const count = (/** @type {Operation["state"]} */ state) =>
    operations.filter((operation) => operation.state === state).length;
  const states = {
    unsent: count("unsent"),
    unknown: count("unknown"),
    succeeded: count("succeeded"),
    failed: count("failed"),
  };
  const sentAt = (/** @type {Operation} */ operation) => operation.sentMs ?? cutoffMs;
  const until = (/** @type {Operation} */ operation) => operation.receivedMs ?? cutoffMs;
  const sent = operations.filter(({ sentMs }) => sentMs !== undefined);
  return {
    planned,
    ...states,
    balanced: planned === Object.values(states).reduce((sum, value) => sum + value, 0),
    unanswered: states.unsent + states.unknown,
    unknownDone: operations.filter(({ done }) => done).length,
    retried: operations.filter(({ attempts }) => attempts > 1).length,
    delayed: operations.filter((operation) => sentAt(operation) - operation.plannedMs >= intervalMs).length,
    wait: describeSamples(operations.map((operation) => until(operation) - operation.plannedMs)),
    queue: describeSamples(operations.map((operation) => sentAt(operation) - operation.plannedMs)),
    processing: describeSamples(sent.map((operation) => until(operation) - sentAt(operation))),
  };
}
