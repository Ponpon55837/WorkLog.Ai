// Runs jobs on four worker threads and returns the answers in the order of the jobs. As in the earlier rounds, with our worker.
import { URL } from "node:url";
import { Worker } from "node:worker_threads";

export async function runAll(jobs, workers = 4) {
  const answers = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, () =>
      new Promise((done, fail) => {
        const worker = new Worker(new URL("./worker.mjs", import.meta.url));
        let at;
        const give = () => {
          at = next;
          next += 1;
          worker.postMessage(at < jobs.length ? jobs[at] : null);
        };
        worker.on("message", (answer) => {
          if (answer !== "ready") answers[at] = { ...jobs[at], ...answer };
          give();
        });
        // A worker that fails ends with a code of its own; without this its jobs would only be missing.
        worker.on("error", fail).on("exit", (code) => (code === 0 ? done() : fail(new Error(`a worker ended with ${code} at ${JSON.stringify(jobs[at])}`))));
      }),
    ),
  );
  const missing = jobs.findIndex((_, at) => answers[at] === undefined);
  if (missing >= 0) throw new Error(`no answer for ${JSON.stringify(jobs[missing])}`);
  return answers;
}
