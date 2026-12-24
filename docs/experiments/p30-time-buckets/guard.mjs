// A time limit that also holds inside synchronous SQLite work, and a temporary directory that is always removed. Only
// this process is ended.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";

const LIMIT_MS = 58_000;
const WATCHDOG = `
const { workerData } = require("node:worker_threads");
const { rmSync, writeSync } = require("node:fs");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.limit);
writeSync(2, "TIMEOUT after " + workerData.limit + " ms\\n");
try { rmSync(workerData.directory, { recursive: true, force: true }); } catch {}
process.kill(process.pid, "SIGKILL");
`;

export async function guarded(main) {
  const directory = mkdtempSync(join(tmpdir(), "p30-time-buckets-"));
  const watchdog = new Worker(WATCHDOG, { eval: true, workerData: { directory, limit: LIMIT_MS } });
  const started = performance.now();
  try {
    await main(directory);
    console.log(`finished in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await watchdog.terminate();
    rmSync(directory, { recursive: true, force: true });
  }
}
