/*
 * Sends one store call from a process of its own.
 *
 *   argv [path, method, arguments, k]   holds once the k-th write step has run, until the test kills it
 *   no argv                             serves "open", "send" and "close" messages, for two processes that send at once
 */
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { watchWrites } from "./write-faults.js";

export interface RecordedCall {
  method: string;
  args: unknown[];
}

type Job = { type: "open"; path: string } | ({ type: "send" } & RecordedCall) | { type: "close" };

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` } });

const send = (store: WorkIntelligenceStore, { method, args }: RecordedCall): unknown =>
  (Reflect.get(store, method) as (...values: unknown[]) => unknown).apply(store, args);

function hold(): never {
  process.send?.({ type: "held" });
  // A test that dies without killing its worker must not leave it behind.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000);
  process.exit(3);
}

function sendAndHold(path: string, call: RecordedCall, holdAfter: number): void {
  const store = open(path);
  watchWrites(store.databaseHandle, Infinity, "statement", (step) => {
    if (step === holdAfter) hold();
  });
  send(store, call);
}

function serve(): void {
  let store: WorkIntelligenceStore | undefined;
  process.on("message", (job: Job) => {
    if (job.type === "open") {
      store = open(job.path);
      process.send?.({ type: "ready" });
    } else if (job.type === "send") {
      process.send?.({ type: "calling" });
      process.send?.({ type: "answered", answer: send(store!, job) });
    } else {
      store?.close();
      process.send?.({ type: "closed" });
    }
  });
  process.once("disconnect", () => process.exit(0));
}

const [path, method, args, holdAfter] = process.argv.slice(2);
if (path) sendAndHold(path, { method: method!, args: JSON.parse(args!) as unknown[] }, Number(holdAfter));
else serve();
