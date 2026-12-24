// One worker of `pool.mjs`: the jobs of the earlier rounds and of this one, under the hooks of `lab.mjs`.
import { parentPort } from "node:worker_threads";
import { flag } from "./lab.mjs";
import { RULES } from "./rule.mjs";

const PAST = "../p40-import-rule";
const KINDS = {
  chains: async (job) => {
    const { ALPHABETS, runChains } = await import(`${PAST}/chains.mjs`);
    Object.assign(ALPHABETS, (await import("./alphabets.mjs")).ALPHABETS);
    const seen = await watch();
    const answer = runChains(job);
    return { ...answer, ...screens(seen, job, ALPHABETS[job.alphabet]) };
  },
  directed: async (job) => (await import(`${PAST}/histories.mjs`)).runDirected(job),
  random: async (job) => (await import(`${PAST}/histories.mjs`)).runRandom(job),
  choose: async (job) => (await import(`${PAST}/choose.mjs`)).runChoice(job),
};
/** What each computer shows of every chain before the last exchange and at the end, and whether it lists it then. */
async function watch() {
  const { World } = await import(`${PAST}/truth.mjs`);
  const past = World.prototype.report;
  const seen = {};
  const read = (world) => world.machines.map(({ store, listed }) => {
    const all = new Map();
    for (const { id, title, body, status, at, review } of store.db.prepare("SELECT id, title, body, status, last_confirmed_at AS at, review_json AS review FROM knowledge ORDER BY title").all()) {
      const name = title.split(" ")[0];
      const one = all.get(name) ?? { active: 0, listed: false, view: "" };
      all.set(name, { active: one.active + Number(status === "active"), listed: one.listed || Boolean(listed?.has(`knowledge ${id}`)), view: one.view + JSON.stringify([title, body, status, at, review]) });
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
/**
 * The truth of the screens, over every history. `noneLeft`: every computer showed an active version before the last
 * exchange, after it none does and none lists the chain. `apart`: the computers show it differently and none lists it.
 */
function screens({ before, after }, { pattern, count }, { ops, starts }) {
  const names = [..."ABC".slice(0, count)].flatMap((name) => Object.keys(ops).map((op) => name + op));
  let words = Object.keys(ops).map((op) => [`A${op}`]);
  for (let at = 1; at < pattern.filter((step) => step === ".").length; at += 1) words = words.flatMap((past) => names.map((next) => [...past, next]));
  const say = ({ start, word }) => {
    let edit = 0;
    return `${start}: ${pattern.map((step) => (step === "." ? word[edit++] : `${step[0]}>${step[1]}`)).join(" ")}`;
  };
  const chains = Object.keys(starts).flatMap((start) => words.map((word) => ({ start, word })));
  const of = (when, index) => when.map((each) => each.get(`c${index}`));
  const quiet = (index) => !of(after, index).some((each) => each?.listed);
  return {
    noneLeft: chains.filter((_, index) => of(before, index).every((each) => each?.active > 0) && of(after, index).every((each) => each && each.active === 0) && quiet(index)).map(say),
    apart: chains.filter((_, index) => new Set(of(after, index).map((each) => each?.view)).size > 1 && quiet(index)).map(say),
    open: chains.flatMap((_, index) => (quiet(index) ? [] : [index])),
  };
}
parentPort.on("message", async (job) => {
  if (job === null) return parentPort.close();
  flag.start(RULES[job.rule], job.wrongFlag, job.truth);
  if (job.counts) flag.counts = { placed: 0, placedState: 0, given: {} };
  const answer = await KINDS[job.kind](job);
  parentPort.postMessage({ ...answer, compared: flag.compared, unlike: flag.unlike.length, firstUnlike: flag.unlike[0], counts: flag.counts, bumped: flag.bumped, flipped: flag.flipped, reports: flag.reports, drift: flag.drift.length, firstDrift: flag.drift[0] });
});
parentPort.postMessage("ready");
