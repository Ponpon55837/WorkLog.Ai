// One worker of `pool.mjs`: takes a job, answers with what its history gave.
import { parentPort } from "node:worker_threads";

const KINDS = {
  chains: async (job) => (await import("./chains.mjs")).runChains(job),
  directed: async (job) => (await import("./histories.mjs")).runDirected(job),
  random: async (job) => (await import("./histories.mjs")).runRandom(job),
  upgrade: async (job) => (await import("./histories.mjs")).runUpgrade(job),
  pairs: async (job) => (await import("./pairs.mjs")).runPairs(job),
  choose: async (job) => (await import("./choose.mjs")).runChoice(job),
  rewrite: async (job) => (await import("./rewrites.mjs")).runRewrite(job),
};
parentPort.on("message", async (job) => {
  if (job === null) parentPort.close();
  else parentPort.postMessage(await KINDS[job.kind](job));
});
parentPort.postMessage("ready");
