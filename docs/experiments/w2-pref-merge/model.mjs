// node docs/experiments/w2-pref-merge/model.mjs [--trace]
// Every reachable state of two computers, one source and a few versions of it. `truth` is written by the reader's own
// actions only and no rule reads it. --trace prints the shortest counterexample of every wrong rule.
/* global structuredClone, URL */
import { isMainThread, parentPort, Worker } from "node:worker_threads";

const LAST_VERSION = 2;
const LAST_TIME = 1;
const LAST_ACTION = 2;
const NAMES = ["A", "B"];
const revision = (content, spelling) => `${content}/${spelling}`;
const row = (value) => JSON.stringify(value);

const asVisible = (file) => ({ ...file, state: "visible", until: null });
/** The product's merge with the columns of `kept` taken from this computer's row. */
const byColumns = (kept) => (local, file, strategy) => {
  if (!local) return [asVisible(file), "add"];
  if (local.id !== file.id) return [local, "conflict"];
  const differs = ["rev", "count", "at"].some((column) => !kept.includes(column) && local[column] !== file[column]);
  if (!differs) return [local, "skip"];
  if (kept.includes("at") || local.at === file.at) return [local, "conflict"];
  if (local.at > file.at) return [local, "keep"];
  if (strategy === "merge") return [local, "conflict"];
  const next = { ...asVisible(file) };
  for (const column of kept) next[column] = local[column];
  return [next, "update"];
};
const wholeRow = (local, file) => (local ? [local, "skip"] : [asVisible(file), "add"]);
const right = {
  merge: wholeRow,
  carry: (stored, before, after) => (stored === before ? after : stored),
  shows: (pref, current, time) =>
    pref.rev === current && (pref.state === "hidden" || (pref.state === "snoozed" && pref.until > time)),
};
const RULES = {
  "this computer's row whole, found by ID or key": right,
  "nothing taken from a file": { ...right, merge: (local) => [local, "skip"] },
};
const WRONG = {
  "released code: state and until kept, revision from the file": {
    ...right,
    merge: byColumns(["state", "until"]),
    looksFor: "hides what",
  },
  "five columns kept, row found by ID only": {
    ...right,
    merge: byColumns(["state", "until", "rev", "count", "at"]),
  },
  "the newer row whole": {
    ...right,
    merge: (local, file) =>
      !local ? [asVisible(file), "add"] : file.at > local.at ? [{ ...file }, "update"] : [local, "skip"],
  },
  "the newer row, shown again": {
    ...right,
    merge: (local, file) =>
      !local ? [asVisible(file), "add"] : file.at > local.at ? [asVisible(file), "update"] : [local, "skip"],
  },
  "an added row keeps the file's choice": {
    ...right,
    merge: (local, file) => (local ? [local, "skip"] : [{ ...file }, "add"]),
  },
  "the kept choice moved to the version now here": {
    ...right,
    merge: (local, file, _strategy, current) => {
      if (!local) return [asVisible(file), "add"];
      return local.rev === current ? [local, "skip"] : [{ ...local, rev: current }, "update"];
    },
  },
  "the later of two snoozes": {
    ...right,
    merge: (local, file) => {
      if (!local) return [asVisible(file), "add"];
      if (local.state !== "snoozed" || file.state !== "snoozed" || file.until <= local.until) return [local, "skip"];
      return [{ ...local, until: file.until }, "update"];
    },
  },
  "any import shows everything again": {
    ...right,
    merge: (local, file) => {
      if (!local) return [asVisible(file), "add"];
      return local.state === "visible" ? [local, "skip"] : [asVisible(local), "update"];
    },
  },
  "whole row kept but counted as updated": {
    ...right,
    merge: (local, file) => (local ? [local, "update"] : [asVisible(file), "add"]),
  },
  "whole row kept but its count rewritten": {
    ...right,
    merge: (local, file) => (local ? [{ ...local, count: local.count + 1 }, "update"] : [asVisible(file), "add"]),
  },
  "an upgrade leaves the stored revision": { ...right, carry: (stored) => stored },
  "an upgrade carries an outdated revision too": { ...right, carry: (_stored, _before, after) => after },
  "a read that ignores the revision": {
    ...right,
    shows: (pref, _current, time) => right.shows(pref, pref.rev, time),
  },
  "a read that ignores the end of a snooze": {
    ...right,
    shows: (pref, current) => pref.rev === current && pref.state !== "visible",
  },
  "a read that hides at the end itself": {
    ...right,
    shows: (pref, current, time) =>
      pref.rev === current && (pref.state === "hidden" || (pref.state === "snoozed" && pref.until >= time)),
  },
};

/** Two kinds of source: one record the newer copy replaces, and a set of items two computers add to. */
const SOURCES = {
  record: {
    made: (_content, number) => number,
    merged: (here, there, strategy) => (here === 0 || (there > here && strategy === "newer-wins") ? there : here),
  },
  set: { made: (content, number) => content | (1 << (number - 1)), merged: (here, there) => here | there },
};

const start = () => ({
  time: 0,
  made: 0,
  actions: 0,
  computers: NAMES.map(() => ({ content: 0, spelling: 0, pref: null, truth: null })),
  files: [null, null],
});

function steps(state, rule, source) {
  const result = [];
  const step = (name, change) => {
    const next = structuredClone(state);
    const problem = change(next);
    result.push({ name, next, problem });
  };
  if (state.time < LAST_TIME) step("a day passes", (next) => void (next.time += 1));
  state.computers.forEach((computer, m) => {
    const name = NAMES[m];
    if (state.made < LAST_VERSION)
      step(`${name}: new content`, (next) => {
        next.made += 1;
        next.computers[m].content = source.made(computer.content, next.made);
      });
    if (computer.content !== 0 && state.actions < LAST_ACTION)
      for (const chosen of ["snoozed", "hidden", "visible"])
        step(`${name}: ${chosen}`, (next) => {
          next.actions += 1;
          const until = chosen === "snoozed" ? next.time + 1 : null;
          const here = next.computers[m];
          here.truth = { content: here.content, state: chosen, until };
          here.pref = {
            id: here.pref?.id ?? name,
            rev: revision(here.content, here.spelling),
            state: chosen,
            until,
            count: (here.pref?.count ?? 0) + 1,
            at: next.actions,
          };
        });
    if (computer.content !== 0)
      step(`${name}: exports`, (next) => {
        const { content, spelling, pref } = next.computers[m];
        next.files[m] = { content, spelling, pref };
      });
    if (computer.spelling === 0)
      step(`${name}: upgrades`, (next) => {
        const here = next.computers[m];
        here.spelling = 1;
        if (here.pref && here.pref.state !== "visible")
          here.pref.rev = rule.carry(here.pref.rev, revision(here.content, 0), revision(here.content, 1));
      });
    state.files.forEach((file, from) => {
      if (!file || file.spelling > computer.spelling) return;
      for (const strategy of ["merge", "newer-wins"])
        step(`${name}: imports ${NAMES[from]}'s file (${strategy})`, (next) => {
          const here = next.computers[m];
          here.content = source.merged(here.content, file.content, strategy);
          if (!file.pref) return undefined;
          const current = revision(here.content, here.spelling);
          const [stored, counted] = rule.merge(here.pref, file.pref, strategy, current);
          const wrote = row(stored) === row(here.pref) ? "nothing" : here.pref ? "update" : "add";
          here.pref = stored;
          if (counted === "conflict") return "a choice of this computer is reported as a conflict";
          if ((counted === "add" || counted === "update" ? counted : "nothing") !== wrote)
            return `the preview counts ${counted}, the import writes ${wrote}`;
          const [again, countedAgain] = rule.merge(stored, file.pref, strategy, current);
          if (row(again) !== row(stored) || countedAgain === "add" || countedAgain === "update")
            return "the same file changes something the second time";
          return undefined;
        });
    });
  });
  return result;
}

function broken(state, rule) {
  for (const [m, { content, spelling, pref, truth }] of state.computers.entries()) {
    const hidden = pref !== null && rule.shows(pref, revision(content, spelling), state.time);
    const chosen =
      truth !== null &&
      truth.content === content &&
      (truth.state === "hidden" || (truth.state === "snoozed" && truth.until > state.time));
    if (hidden && !chosen) return `${NAMES[m]} hides what its reader never put off`;
    if (!hidden && chosen) return `${NAMES[m]} lost its reader's own choice`;
  }
  return undefined;
}

/** Breadth first, so the first counterexample is a shortest one. */
function explore(rule, source, stopAtFirst) {
  const first = start();
  const seen = new Set([row(first)]);
  let level = [{ state: first, path: null }];
  let imports = 0;
  const found = new Map();
  while (level.length > 0) {
    const following = [];
    for (const { state, path } of level)
      for (const { name, next, problem } of steps(state, rule, source)) {
        if (name.includes("imports")) imports += 1;
        const here = { name, before: path };
        const wrong = problem ?? broken(next, rule);
        if (wrong) {
          if (!found.has(wrong)) found.set(wrong, here);
          if (stopAtFirst && wrong.includes(rule.looksFor ?? "")) return { states: seen.size, imports, found };
        }
        const key = row(next);
        if (seen.has(key)) continue;
        seen.add(key);
        following.push({ state: next, path: here });
      }
    level = following;
  }
  return { states: seen.size, imports, found };
}

const walked = (path) => (path ? [...walked(path.before), path.name] : []);

if (!isMainThread) {
  parentPort.on("message", ({ name, kind }) => {
    const wrongRule = name in WRONG;
    const { states, imports, found } = explore((wrongRule ? WRONG : RULES)[name], SOURCES[kind], wrongRule);
    const list = [...found].map(([wrong, path]) => `${wrong}: ${walked(path).join(" > ")}`);
    parentPort.postMessage({ name, kind, states, imports, found: list });
  });
} else {
  const jobs = Object.keys({ ...RULES, ...WRONG }).flatMap((name) =>
    Object.keys(SOURCES).map((kind) => ({ name, kind })),
  );
  const results = new Map();
  const waiting = [...jobs];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      const worker = new Worker(new URL(import.meta.url));
      for (let job = waiting.shift(); job; job = waiting.shift()) {
        const answer = new Promise((resolve, reject) => worker.once("message", resolve).once("error", reject));
        worker.postMessage(job);
        results.set(row(job), await answer);
        worker.removeAllListeners("error");
      }
      await worker.terminate();
    }),
  );
  let states = 0;
  let counterexamples = 0;
  const red = new Set(Object.keys(WRONG));
  for (const job of jobs) {
    const { name, kind, found, ...counted } = results.get(row(job));
    if (name in RULES) {
      states += counted.states;
      counterexamples += found.length;
      console.log(`${name} | ${kind} | states ${counted.states} | imports ${counted.imports} | wrong ${found.length}`);
      for (const line of found) console.log(`  ${line}`);
      continue;
    }
    const shown = found.filter((line) => line.includes(WRONG[name].looksFor ?? ""));
    if (shown.length === 0) red.delete(name);
    if (shown.length === 0) console.log(`SURVIVED | ${name} | ${kind}`);
    else if (process.argv.includes("--trace")) console.log(`red | ${name} | ${kind} | ${shown[0]}`);
  }
  const survived = Object.keys(WRONG).length - red.size;
  console.log(`錯版：紅 ${red.size}`);
  console.log(`窮舉結果：反例 ${counterexamples}｜狀態 ${states}`);
  if (counterexamples > 0 || survived > 0) process.exitCode = 1;
}
