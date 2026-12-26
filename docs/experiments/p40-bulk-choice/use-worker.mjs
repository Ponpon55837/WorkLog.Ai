// One worker of `pool.mjs`.
import { parentPort } from "node:worker_threads";
import { run } from "./use.mjs";

parentPort.on("message", (job) => {
  if (job === null) return parentPort.close();
  parentPort.postMessage(run(job));
});
parentPort.postMessage("ready");
