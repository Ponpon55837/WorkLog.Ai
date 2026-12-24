// One worker of b-converge.mjs: runs batches of sequences, one Knowledge item and two Sessions ("slot") per sequence.
import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parentPort, threadId, workerData } from "node:worker_threads";
import { directory, productUrl, replicaUrl, ruleUrl } from "./replica.mjs";
import { Heard } from "./truth.mjs";
import { Computer, PERSON, settle } from "./world.mjs";

const { files, slots, initial, mutant, strategy, seeding } = workerData;
globalThis.p30Mutant = mutant;
const { WorkIntelligenceStore } = await import(replicaUrl());
const { derivedOf } = await import(ruleUrl());
const KIND = { applied: "yes", contradicted: "no" };

const factsOf = (computer, slot) =>
  computer
    .rows(slot.knowledge)
    .map((row) => {
      const said = row.kind === PERSON ? `person ${row.occurred_at}` : `${row.session_id} ${KIND[row.kind]}`;
      return `${said}${row.reversed_at ? " taken back" : ""}`;
    })
    .sort();
const receiptOf = (receipt) => {
  if (receipt.outcome !== "updated") return "refused";
  const said = (receipt.knowledgeWarnings ?? []).join(" ");
  if (said.includes("cannot be changed back")) return "used";
  if (said.includes("opposite report was withdrawn")) return "corrected";
  return "written";
};

/** One step on one computer and in its truth; answers what differed. */
function act(op, computer, truth, slot) {
  if (op === "confirm") {
    const before = truth.state();
    const at = computer.confirm(slot.knowledge);
    truth.confirm(at);
    // What the person was shown is answered, unless a Session reports both.
    const { review } = truth.state();
    if (review !== null && truth.live(`${review} yes`) === false)
      return [`doubt ${before.review} outlives a confirmation`];
    return truth.said.size === computer.rows(slot.knowledge).length ? [] : ["a confirmation left no report of its own"];
  }
  if (op === "withdraw") {
    const at = truth.lastOfPerson();
    if (at === undefined) return [];
    const [got, want] = [computer.withdraw(slot.knowledge, at), truth.withdraw(at)];
    return got === want ? [] : [`withdraw answered ${got}, not ${want}`];
  }
  if (op === "void") {
    const voided = !truth.sessions.get(slot.s).voided;
    computer.void(slot.s, voided);
    truth.touch(slot.s, { voided });
    return [];
  }
  if (op === "applied, completion corrected") {
    const input = { sessionId: slot.s, completedAt: slot.corrected, appliedKnowledgeIds: [slot.knowledge] };
    const got = receiptOf(computer.store.updateSessionMetadata(input));
    truth.touch(slot.s, { at: slot.corrected });
    const said = truth.report(slot.s, "yes");
    const want = said === "recorded" || said === "repeated" ? "written" : said;
    return got === want ? [] : [`receipt says ${got}, not ${want}`];
  }
  const [session, kind] =
    op === "applied" ? [slot.s, "applied"] : [op === "contradicted" ? slot.s : slot.t, "contradicted"];
  const got = receiptOf(computer.report(session, kind, slot.knowledge));
  const said = truth.report(session, KIND[kind]);
  const want = said === "recorded" || said === "repeated" ? "written" : said;
  return got === want ? [] : [`receipt says ${got}, not ${want}`];
}

let copies = 0;
function open(file) {
  const path = join(directory, `run-${threadId}-${(copies += 1)}.db`);
  copyFileSync(file, path);
  const computer = new Computer(WorkIntelligenceStore, path).fast();
  return { computer, path };
}

function run(batch) {
  const opened = files.map(open);
  const machines = opened.map(({ computer }) => computer);
  const wrong = [];
  const fail = (index, text) => wrong.push(`${batch[index].map((step) => step.join(":")).join(" ")} -> ${text}`);
  const truths = batch.map((_, index) => {
    const slot = slots[index];
    return machines.map(() => {
      const truth = new Heard([
        [slot.s, slot.sAt],
        [slot.t, slot.tAt],
      ]);
      if (initial === "confirmed") truth.confirm(slot.at);
      if (initial === "contradicted") truth.said.set(`${slot.s} no`, { kind: "no", session: slot.s, at: slot.sAt });
      return truth;
    });
  });
  let rounds;
  let differentIds = 0;
  const apart = { all: 0, withoutVoid: 0 };
  try {
    for (let step = 0; step < batch[0].length; step += 1) {
      const [op, at] = batch[0][step];
      if (op === "sync") {
        machines[1 - at].import(machines[at].export(), strategy);
        for (const pair of truths) pair[1 - at].hear(pair[at]);
        continue;
      }
      batch.forEach((steps, index) => {
        const [mine, machine] = steps[step];
        for (const text of act(mine, machines[machine], truths[index][machine], slots[index])) fail(index, text);
      });
    }
    rounds = settle(machines[0], machines[1], strategy);
    if (rounds === undefined) fail(0, "the imports never stop writing");
    batch.forEach((_, index) => {
      const [left, right] = truths[index];
      left.hear(right);
      const { knowledge } = slots[index];
      const [want, facts] = [JSON.stringify(left.state()), JSON.stringify(left.facts())];
      const [one, two] = machines.map((machine) => JSON.stringify(derivedOf(machine.db, knowledge)));
      if (one !== two) {
        fail(index, `the two differ: ${one} ${two}`);
        apart.all += 1;
        if (!batch[index].some(([op]) => op === "void")) apart.withoutVoid += 1;
      }
      if (one !== want) fail(index, `derived ${one}, truth ${want}`);
      for (const machine of machines) {
        const got = JSON.stringify(factsOf(machine, slots[index]));
        if (got !== facts) fail(index, `rows ${got}, truth ${facts}`);
      }
      const ids = machines.map((machine) => JSON.stringify(machine.rows(knowledge).map(({ id }) => id)));
      if (ids[0] !== ids[1]) differentIds += 1;
    });
  } catch (error) {
    fail(0, `throws ${String(error.message).slice(0, 160)}`);
  }
  for (const { computer, path } of opened) {
    computer.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  }
  return { count: batch.length, rounds, differentIds, apart, wrong: wrong.length, examples: wrong.slice(0, 3) };
}

/** The old file: each slot has a Knowledge item, Session S long done, and Session T done "ahead" of every clock here. */
async function seed({ start, count }) {
  const path = join(directory, `old-${start}.db`);
  const { WorkIntelligenceStore: Old } = await import(productUrl);
  const old = new Computer(Old, path).fast().track();
  const later = new Date(Date.now() + 280_000).toISOString();
  const early = "2026-09-02T00:00:00.000Z";
  // Past every confirmation and T, so that it changes the answer; still within the five minutes a clock may be off.
  const corrected = new Date(Date.parse(later) + 5_000).toISOString();
  const made = Array.from({ length: count }, () => {
    const slot = {
      knowledge: old.knowledge(),
      s: old.session(early),
      sAt: early,
      t: old.session(later),
      tAt: later,
      corrected,
    };
    if (start === "confirmed") slot.at = old.confirm(slot.knowledge);
    if (start === "contradicted") old.report(slot.s, "contradicted", slot.knowledge);
    return slot;
  });
  // The oldest shape: the columns speak and no report or audit row does.
  if (start !== "blank") old.db.exec("DELETE FROM knowledge_feedback; DELETE FROM knowledge_audit");
  old.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  old.close();
  return { path, slots: made, initial: start };
}

if (seeding) parentPort.postMessage(await seed(seeding));
else
  parentPort.on("message", (batch) => {
    if (batch === null) parentPort.close();
    else parentPort.postMessage(run(batch));
  });
