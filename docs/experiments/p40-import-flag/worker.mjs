// One worker of `pool.mjs`: the jobs of the last round, and those of this one, under the hooks of `lab.mjs`.
import { parentPort } from "node:worker_threads";
import { MORE } from "./alphabets.mjs";
import { flag } from "./lab.mjs";
import { RULES } from "./rule.mjs";

const PAST = "../p40-import-rule";
const KINDS = {
  chains: async (job) => {
    const { ALPHABETS, runChains } = await import(`${PAST}/chains.mjs`);
    Object.assign(ALPHABETS, MORE);
    const seen = await watchActive();
    const answer = runChains(job);
    return { ...answer, noneLeft: noneLeft(seen, job, ALPHABETS[job.alphabet]) };
  },
  directed: async (job) => (await import(`${PAST}/histories.mjs`)).runDirected(job),
  random: async (job) => (await import(`${PAST}/histories.mjs`)).runRandom(job),
  choose: async (job) => (await import(`${PAST}/choose.mjs`)).runChoice(job),
};
/** What each computer shows of every chain before the last exchange and at the end, and which rows it lists then. */
async function watchActive() {
  const { World } = await import(`${PAST}/truth.mjs`);
  const past = World.prototype.report;
  const seen = {};
  const read = (world) => world.machines.map(({ store, listed }) => {
    const all = new Map();
    for (const { id, title, status } of store.db.prepare("SELECT id, title, status FROM knowledge").all()) {
      const one = all.get(title.split(" ")[0]) ?? { active: 0, listed: false };
      all.set(title.split(" ")[0], { active: one.active + Number(status === "active"), listed: one.listed || Boolean(listed?.has(`knowledge ${id}`)) });
    }
    return all;
  });
  World.prototype.report = function report() {
    seen.before = read(this);
    const result = past.call(this);
    seen.after = read(this);
    World.prototype.report = past;
    return result;
  };
  return seen;
}
/** Histories in which every computer showed an active version, and after the exchange none does and none lists it. */
function noneLeft({ before, after }, { pattern, count }, { ops, starts }) {
  const names = [..."ABC".slice(0, count)].flatMap((name) => Object.keys(ops).map((op) => name + op));
  let words = Object.keys(ops).map((op) => [`A${op}`]);
  for (let at = 1; at < pattern.filter((step) => step === ".").length; at += 1) words = words.flatMap((past) => names.map((next) => [...past, next]));
  return Object.keys(starts).flatMap((start) => words.map((word) => ({ start, word }))).flatMap(({ start, word }, index) => {
    const all = (when) => when.map((each) => each.get(`c${index}`));
    if (!all(before).every((each) => each?.active > 0) || !all(after).every((each) => each && each.active === 0 && !each.listed)) return [];
    let edit = 0;
    return [`${start}: ${pattern.map((step) => (step === "." ? word[edit++] : `${step[0]}>${step[1]}`)).join(" ")}`];
  });
}
parentPort.on("message", async (job) => {
  if (job === null) return parentPort.close();
  flag.start(Boolean(RULES[job.rule]?.flag), job.wrongFlag, job.truth);
  if (job.counts) flag.counts = { placed: 0, placedState: 0, given: {} };
  const answer = await KINDS[job.kind](job);
  parentPort.postMessage({ ...answer, compared: flag.compared, unlike: flag.unlike.length, firstUnlike: flag.unlike[0], counts: flag.counts });
});
parentPort.postMessage("ready");
