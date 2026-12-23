// A time limit that holds for synchronous work too: a worker watches the clock while the main thread is inside SQLite
// or a loop. When the time is up it names the stage, removes the temporary directory and ends this process only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextEncoder } from "node:util";
import { Worker } from "node:worker_threads";

const LIMIT_MS = 55_000;
const STAGE_BYTES = 512;

const WATCHDOG = `
const { workerData } = require("node:worker_threads");
const { rmSync, writeSync } = require("node:fs");
const { stage, directory, limit } = workerData;
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, limit);
const bytes = Buffer.from(new Uint8Array(stage));
writeSync(2, "TIMEOUT after " + limit + " ms at: " + bytes.toString("utf8").replace(/\\0+$/, "") + "\\n");
try { rmSync(directory, { recursive: true, force: true }); } catch {}
process.kill(process.pid, "SIGKILL");
`;

/** Runs `main({ directory, stage })`, prints a failure and sets the exit code, and always removes the directory. */
export async function guarded(main, limit = LIMIT_MS) {
  const directory = mkdtempSync(join(tmpdir(), "adjacency-acceptance-"));
  const shared = new SharedArrayBuffer(STAGE_BYTES);
  const watchdog = new Worker(WATCHDOG, { eval: true, workerData: { stage: shared, directory, limit } });
  const view = new Uint8Array(shared);
  const stage = (text) => {
    view.fill(0);
    new TextEncoder().encodeInto(text, view);
  };
  const started = Date.now();
  try {
    stage("start");
    await main({ directory, stage });
    console.log(`ok in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
  } finally {
    await watchdog.terminate();
    rmSync(directory, { recursive: true, force: true });
  }
}
