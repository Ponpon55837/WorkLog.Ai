// Jobs on four worker threads, the answers in the order of the jobs.
import { URL } from "node:url";
import { Worker } from "node:worker_threads";

export async function runAll(jobs, workers = 4) {
  const answers = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, jobs.length) }, () =>
      new Promise((done, fail) => {
        const worker = new Worker(new URL("./use-worker.mjs", import.meta.url));
        let at;
        worker.on("message", (answer) => {
          if (answer !== "ready") answers[at] = answer;
          at = next;
          next += 1;
          worker.postMessage(at < jobs.length ? jobs[at] : null);
        });
        worker.on("error", fail).on("exit", (code) => (code === 0 ? done() : fail(new Error(`a worker ended with ${code}`))));
      }),
    ),
  );
  if (jobs.some((_, at) => answers[at] === undefined)) throw new Error("a job has no answer");
  return answers;
}
