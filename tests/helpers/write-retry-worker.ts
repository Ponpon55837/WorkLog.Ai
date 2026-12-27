/*
 * Sends one store call from a process of its own.
 *
 *   argv [path, method, arguments, k]   killed with SIGKILL once the k-th write step has run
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

function sendAndDie(path: string, call: RecordedCall, killAfter: number): void {
  const store = open(path);
  watchWrites(store.databaseHandle, Infinity, "statement", (step) => {
    if (step === killAfter) process.kill(process.pid, "SIGKILL");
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

const [path, method, args, killAfter] = process.argv.slice(2);
if (path) sendAndDie(path, { method: method!, args: JSON.parse(args!) as unknown[] }, Number(killAfter));
else serve();
