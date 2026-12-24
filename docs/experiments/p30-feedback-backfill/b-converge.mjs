// B. Two computers upgrade copies of one old file, then act and import in every order.
// `node b-converge.mjs 1` and `2`  every sequence of up to 4 steps, 14 possible steps, in two halves by the first step
// `node b-converge.mjs starts`   two other starts and 16 possible steps, up to 3 of them
// `node b-converge.mjs mutants`  the wrong versions, every sequence of up to 2 of the 16 steps
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { URL } from "node:url";
import { Worker } from "node:worker_threads";
import { directory, replicaUrl } from "./replica.mjs";
import { check, Computer, finish, red } from "./world.mjs";

const startedAt = performance.now();
const WORKERS = 4;
const SLOTS = 144;
const OPS = ["confirm", "withdraw", "applied", "contradicted", "void", "contradicted later", "sync"];
const both = (ops) => ops.flatMap((op) => [0, 1].map((machine) => [op, machine]));
const ALPHABET = both(OPS);
const WIDER = both([...OPS, "applied, completion corrected"]);

const { WorkIntelligenceStore: New } = await import(replicaUrl());

const work = (workerData) =>
  new Worker(new URL("b-worker.mjs", import.meta.url), { workerData: { directory, ...workerData } });
const seed = (start) =>
  new Promise((resolve, reject) => {
    work({ seeding: { start, count: SLOTS } })
      .once("message", resolve)
      .once("error", reject);
  });

function upgradeTwice({ path }, name, mutant) {
  globalThis.p30Mutant = mutant;
  const files = [0, 1].map((machine) => {
    const copy = join(directory, `${name}-${machine}.db`);
    copyFileSync(path, copy);
    const upgraded = new Computer(New, copy);
    upgraded.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    upgraded.close();
    return copy;
  });
  globalThis.p30Mutant = undefined;
  return files;
}

function sequences(length, alphabet) {
  let all = [[]];
  for (let step = 0; step < length; step += 1) all = all.flatMap((head) => alphabet.map((next) => [...head, next]));
  return all;
}
/** Sequences that import at the same steps share one pair of stores. */
function batches(list) {
  const groups = Map.groupBy(list, (steps) => steps.map(([op, at]) => (op === "sync" ? at : "-")).join(""));
  return [...groups.values()]
    .flatMap((group) =>
      Array.from({ length: Math.ceil(group.length / SLOTS) }, (_, index) =>
        group.slice(index * SLOTS, (index + 1) * SLOTS),
      ),
    )
    .sort((x, y) => y.length - x.length);
}

async function explore(start, length, { mutant, strategy = "newer-wins", alphabet = ALPHABET, first } = {}) {
  const files = upgradeTwice(
    start,
    `${start.initial}-${length}-${mutant ?? "right"}-${strategy}`.replaceAll(/\W+/g, "-"),
    mutant,
  );
  const queue = batches(
    Array.from({ length }, (_, index) => sequences(index + 1, alphabet))
      .flat()
      .filter(([[, machine]]) => first === undefined || machine === first),
  );
  const total = {
    sequences: 0,
    wrong: 0,
    rounds: {},
    differentIds: 0,
    apart: { all: 0, withoutVoid: 0 },
    examples: [],
  };
  await Promise.all(
    Array.from({ length: WORKERS }, async () => {
      const worker = work({ files, slots: start.slots, initial: start.initial, mutant, strategy });
      const failed = new Promise((_, reject) => worker.once("error", reject));
      while (queue.length > 0) {
        const answered = new Promise((resolve) => worker.once("message", resolve));
        worker.postMessage(queue.shift());
        const result = await Promise.race([answered, failed]);
        total.sequences += result.count;
        total.wrong += result.wrong;
        for (const key of Object.keys(total.apart)) total.apart[key] += result.apart[key];
        total.differentIds += result.differentIds;
        total.rounds[result.rounds] = (total.rounds[result.rounds] ?? 0) + result.count;
        total.examples.push(...result.examples);
      }
      const ended = new Promise((resolve) => worker.once("exit", resolve));
      worker.postMessage(null);
      await ended;
    }),
  );
  return total;
}

const line = ({ sequences: count, wrong, rounds, differentIds }) =>
  `${count} sequences, ${wrong} differences, import rounds until nothing is written ${JSON.stringify(rounds)}, same report under two ids ${differentIds}`;

if (process.argv[2] === "mutants") {
  const start = await seed("confirmed");
  // The steps the last ones need: one Session and a person, three steps long.
  const NARROW = both(["confirm", "withdraw", "applied", "contradicted", "sync"]);
  const wide = { length: 2, alphabet: WIDER };
  const narrow = { length: 3, alphabet: NARROW };
  for (const { length, alphabet } of [wide, narrow]) {
    const right = await explore(start, length, { alphabet });
    check(`the right version, up to ${length} of ${alphabet.length} steps`, right.wrong === 0, line(right));
  }
  for (const [mutant, { length, alphabet }] of [
    ["a second id is skipped", wide],
    ["the time is not joined", wide],
    ["no conflict rule", wide],
    ["a person's time is the clock", wide],
    ["both stay live", wide],
    ["reversed counts", wide],
    ["voided counts", wide],
    ["the file's state wins", narrow],
    ["silent third report", narrow],
    ["random ids + a person's report has no natural key", wide],
  ]) {
    const result = await explore(start, length, { mutant, alphabet });
    red(`${mutant} (${result.wrong} differences)`, result.examples);
  }
  // Two lines of defence: with either one left the result is right.
  for (const mutant of ["random ids", "a person's report has no natural key"]) {
    const result = await explore(start, 2, { mutant, alphabet: WIDER });
    check(`alone, "${mutant}" is made good by the other`, result.wrong === 0, line(result));
  }
} else if (process.argv[2] === "starts") {
  for (const start of await Promise.all(["blank", "contradicted"].map(seed))) {
    const result = await explore(start, 3, { alphabet: WIDER });
    check(`start "${start.initial}": up to 3 steps, a corrected completion time too`, result.wrong === 0, line(result));
    for (const text of result.examples.slice(0, 8)) console.log(`     ${text}`);
  }
  // An import that keeps the local copy of a Session both hold does not carry a voiding: not part of the claim.
  const merge = await explore(await seed("confirmed"), 2, { strategy: "merge" });
  check(
    'strategy "merge": the two differ only after a voiding',
    merge.apart.withoutVoid === 0 && merge.apart.all > 0,
    `${merge.sequences} sequences, ${merge.apart.all} apart, ${merge.apart.withoutVoid} of them without a voiding`,
  );
} else {
  const half = process.argv[2] === "2" ? 1 : 0;
  const result = await explore(await seed("confirmed"), 4, { first: half });
  check(
    `start "columns only, a person confirmed": up to 4 steps, the first on computer ${half + 1}`,
    result.wrong === 0,
    line(result),
  );
  for (const text of result.examples.slice(0, 8)) console.log(`     ${text}`);
}
finish(startedAt);
