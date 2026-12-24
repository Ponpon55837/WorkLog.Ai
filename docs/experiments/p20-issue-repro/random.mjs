// Fixed-seed random histories: the product beside the truth, and the shortest history that tells them apart.
import { isDeepStrictEqual } from "node:util";
import { World } from "./world.mjs";

const WORDS = ["amberfox", "青銅鐘", "qzx"];
const PATHS = ["src/a.ts", "src/b.ts"];
const PROJECTS = ["alpha", "beta"];

/** mulberry32: the same seed gives the same history on every machine. */
function randomOf(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (limit) => Math.floor(next() * limit);
  return { below, chance: (share) => next() < share, pick: (items) => items[below(items.length)] };
}

const SESSIONS = 12;
export function historyOf(seed) {
  const random = randomOf(seed);
  const { below, chance, pick } = random;
  const steps = PROJECTS.map((project) => ({ op: "project", project }));
  const anySession = () => `s${below(SESSIONS)}`;
  for (let index = 0; index < SESSIONS; index += 1) {
    const status = pick(["passed", "passed", "failed", "not_run"]);
    const broad = chance(0.1) ? Array.from({ length: 21 }, (_, file) => `src/batch-${file}.ts`) : [];
    steps.push({
      op: "session",
      name: `s${index}`,
      project: chance(0.8) ? "alpha" : "beta",
      ...(chance(0.15) ? { day: "2026-08-20" } : {}),
      minute: index,
      status,
      files: [...PATHS.filter(() => chance(0.7)), ...broad],
      ...(status === "passed" && chance(0.3) ? { gaps: [`${pick(WORDS)} g${index}`] } : {}),
      ...(chance(0.3) ? { checked: [`${pick(WORDS)} c${index}`] } : {}),
      ...(chance(0.6)
        ? {
            events: Array.from({ length: 1 + below(3) }, (_, event) => [
              pick(["note", "verification"]),
              `${pick(WORDS)} e${index}-${event}`,
            ]),
          }
        : {}),
    });
  }
  const section = (heading) => [heading, `${pick(WORDS)} rule.`, [anySession()]];
  const write = {
    link: () => ({ op: "link", from: anySession(), to: anySession() }),
    page: () => ({
      op: "page",
      page: pick(["rules", "setup"]),
      project: pick(PROJECTS),
      sections: [section("One"), section("Two")].slice(0, 1 + below(2)),
    }),
    report: (index) => ({
      op: "report",
      name: `r${index % 3}`,
      ...(chance(0.7) ? { project: "alpha" } : {}),
      blocks: [
        ["highlights", [anySession()]],
        ["risks", [anySession(), anySession()]],
      ],
    }),
    verify: () => ({ op: "verify", session: anySession(), status: "failed" }),
    void: () => ({ op: "void", session: anySession() }),
    restore: () => ({ op: "void", session: anySession(), voided: false }),
    pause: () => ({ op: "project", project: "beta", status: pick(["paused", "tracked"]) }),
  };
  const kinds = ["link", "link", "page", "page", "report", "report", "report", "verify", "verify", "void", "restore"];
  for (let index = 0; index < 14; index += 1) steps.push(write[chance(0.05) ? "pause" : pick(kinds)](index));
  const names = Array.from({ length: SESSIONS }, (_, index) => `s${index}`);
  const range = { from: "2026-09-01", to: "2026-09-30" };
  const words = WORDS.map((query) => ({ query }));
  return {
    steps,
    asks: {
      658: PATHS.map((path) => ({ paths: [path] })),
      637: PATHS.flatMap((path) => [{ path }, { path, ...range }]),
      "637-directory": [{ path: "src" }, { path: "src", ...range }],
      616: names.slice(1).map((to) => ({ from: "s0", to })),
      571: names.map((session) => ({ session })),
      567: ["r0", "r1", "r2"].flatMap((report) => [{ report }, { report, markdown: true }]),
      527: words,
      638: words,
      582: words,
    },
  };
}

const same = (right, less) => isDeepStrictEqual(right, less);
/** Where today's read is already right: a difference there is a fault of the truth or of the reader, not the issue. */
const RIGHT_TODAY = {
  658: () => true,
  637: ({ right }) => right.total <= 5,
  "637-directory": ({ right }) => right.total <= 5,
  616: () => true,
  571: ({ right }) => right.outcome !== "impact" || right.pages.length + right.reports.length === 0,
  567: ({ right }) => right.outcome === "refused" || (right.sources ? right.sources.length === 0 : !right.hint),
  527: ({ right, truth }) => same(right, truth("gaps")),
  638: ({ right, truth }) => same(right, truth("later events")),
  582: ({ right }) => right.pages.length === 0,
};
/** A path of the same length is as good; which one is shown is the product's choice. */
const comparable = (issue, answer) =>
  issue === 616 && answer.through ? { ...answer, through: answer.through.length } : answer;

/** The history lacks a record the question names, or no rule is decided for what it asks. */
function unasked(each, world, ask, facts) {
  const named = [
    ...[ask.session, ask.from, ask.to].filter((name) => name?.startsWith("s")).map((name) => ["session", name]),
    ...(ask.report ? [["report", ask.report]] : []),
  ];
  return named.some(([type, name]) => !world.idOf(type, name)) || each.undecided?.(world, ask, facts) === true;
}

/** Null when the question cannot be judged, undefined when the product and the truth agree, else both answers and whether today's read should have been right. */
function difference(each, world, ask, facts = world.facts()) {
  if (unasked(each, world, ask, facts)) return null;
  const truth = (without) => each.truth(world, ask, facts, without);
  const right = truth();
  const read = each.read(world, ask, world);
  const answer = each.judged?.(read) ?? read;
  if (same(comparable(each.issue, answer), comparable(each.issue, right))) return undefined;
  return { answer, right, fault: RIGHT_TODAY[each.issue]({ right, truth }) };
}

function differenceOf(each, steps, ask) {
  const world = World.of(steps, { strict: false });
  try {
    return difference(each, world, ask);
  } finally {
    world.close();
  }
}

const LISTS = ["files", "events", "gaps", "checked"];
/** The same history with one step saying less: a Session without one of its lists, or with one entry fewer. */
function* simpler(steps) {
  for (const [index, step] of steps.entries())
    for (const key of LISTS) {
      if (!step[key]) continue;
      yield steps.with(index, { ...step, [key]: undefined });
      if (step[key].length > 1)
        for (const at of step[key].keys()) yield steps.with(index, { ...step, [key]: step[key].toSpliced(at, 1) });
    }
}

/** Removes runs of steps, halving the run, until no single step can go, then entries of a step: the difference must stay of the same kind. */
function shortest(each, steps, ask, fault) {
  let kept = steps;
  for (let size = Math.ceil(steps.length / 2); size >= 1; ) {
    let removed = false;
    for (let index = 0; index < kept.length; ) {
      const fewer = kept.toSpliced(index, size);
      const still = differenceOf(each, fewer, ask);
      if (still && still.fault === fault) {
        kept = fewer;
        removed = true;
      } else index += size;
    }
    if (size > 1) size = Math.ceil(size / 2);
    else if (!removed) break;
  }
  const less = () => {
    for (const steps of simpler(kept)) if (differenceOf(each, steps, ask)?.fault === fault) return steps;
    return undefined;
  };
  for (let next = less(); next; next = less()) kept = next;
  return { steps: kept, ask, ...differenceOf(each, kept, ask) };
}

/** Per issue: how many questions were asked, how many differ, and the shortest one for the issue and for a fault. */
export function compareRandomly(cases, seeds) {
  const found = new Map(cases.map((each) => [each.issue, { asked: 0, differ: 0, faults: 0 }]));
  for (let seed = 1; seed <= seeds; seed += 1) {
    const { steps, asks } = historyOf(seed);
    const world = World.of(steps, { strict: false });
    try {
      const facts = world.facts();
      for (const each of cases)
        for (const ask of asks[each.issue]) {
          const entry = found.get(each.issue);
          const seen = difference(each, world, ask, facts);
          if (seen === null) continue;
          entry.asked += 1;
          if (!seen) continue;
          entry[seen.fault ? "faults" : "differ"] += 1;
          entry[seen.fault ? "firstFault" : "first"] ??= { seed, steps, ask, fault: seen.fault };
        }
    } finally {
      world.close();
    }
  }
  for (const each of cases) {
    const entry = found.get(each.issue);
    for (const key of ["first", "firstFault"])
      if (entry[key]) entry[key] = { seed: entry[key].seed, ...shortest(each, entry[key].steps, entry[key].ask, entry[key].fault) };
  }
  return found;
}
