// Written cases for #592 and seeded random histories; `firstDifference` runs one of either on a reader.
import { checkCursor, checkList, checkLongSpellings, checkTogether } from "./check.mjs";
import { factsOf } from "./truth.mjs";
import { openWorld } from "./world.mjs";

const HOT = ["src/Rules.ts", "src/rules.ts", "SRC/rules.ts", "src/caf\u00e9.ts", "src/cafe\u0301.ts", "src/CAF\u00c9.ts", "docs/a.md"];
const ASKED = [...HOT, "SRC/RULES.TS", "./src//rules.ts", "src\\Rules.ts", "src/never.ts"];
const STATUSES = ["passed", "failed", "not_run"];

/** mulberry32 */
function randomOf(seed) {
  let state = seed >>> 0;
  return (count) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % count;
  };
}

/** The reader's answers over the world as it stands. */
function compare(world, reader, projects, asked, limits) {
  world.settle();
  const facts = factsOf(world.db);
  for (const project of projects) {
    for (const mode of ["key", "exact"]) {
      for (const path of asked)
        for (const limit of limits) {
          const problem = checkList(reader, facts, project, path, mode, limit);
          if (problem) return problem;
        }
      const problem =
        checkTogether(reader, facts, project, asked.slice(0, 2), mode) ??
        checkTogether(reader, facts, project, [asked[1], asked.at(-2), asked.at(-1)], mode);
      if (problem) return problem;
    }
  }
  return checkCursor(reader, projects[0], projects[1], asked.slice(0, 4));
}

export function randomHistory(Reader, seed, { steps = 40, every = 10 } = {}) {
  const below = randomOf(seed);
  const pick = (list) => list[below(list.length)];
  const world = openWorld(seed % 2 === 0 ? 48 : 3);
  try {
    const projects = [world.addProject("alpha"), world.addProject("beta")];
    const reader = world.reader(Reader);
    const made = [];
    const voided = new Set();
    const change = () => {
      const files = Array.from({ length: 1 + below(3) }, () => pick(HOT));
      const moves = below(3) === 0 ? [{ path: pick(HOT), previousPath: pick([...HOT, "src/old.ts"]), status: "renamed" }] : [];
      return { files: files.map((path) => (below(4) === 0 ? `./${path.replaceAll("/", "\\")}` : path)), changes: moves };
    };
    for (let step = 1; step <= steps; step += 1) {
      const kind = made.length === 0 ? 0 : below(10);
      if (kind < 6) {
        const more = { status: pick(STATUSES), pending: below(3), day: 1 + below(5), raw: true };
        made.push(world.finalize(pick(projects), { ...change(), ...more }));
      } else {
        const id = pick(made);
        if (kind === 6) {
          const { files, changes } = change();
          world.raw(id, files, changes);
        } else if (kind === 7) world.retime(id, 1 + below(5));
        else {
          world.void(id, !voided.has(id));
          if (!voided.delete(id)) voided.add(id);
        }
      }
      if (step % every !== 0) continue;
      const problem = compare(world, reader, projects, ASKED, [1 + below(3), 10]);
      if (problem) return `seed ${seed} step ${step}: ${problem}`;
    }
    return undefined;
  } finally {
    world.close();
  }
}

/** [name, writes, paths asked] */
export const CASES = [
  [
    "the issue's three records",
    (w, p) => {
      w.finalize(p, { files: ["src/Rules.ts"], status: "failed", pending: 1, day: 1 });
      w.finalize(p, { files: ["src/rules.ts"], day: 2 });
      w.finalize(p, { files: ["src/Unique.ts"], day: 3 });
    },
    ["src/Rules.ts", "src/rules.ts", "SRC/RULES.TS", "src/Unique.ts", "SRC/UNIQUE.TS"],
  ],
  [
    "a case-only rename, and one Session of both spellings from an old import",
    (w, p) => {
      w.finalize(p, { files: ["src/Lamp.ts"], day: 1 });
      const changes = [{ path: "src/lamp.ts", previousPath: "src/Lamp.ts", status: "renamed" }];
      w.finalize(p, { files: ["src/lamp.ts", "src/Lamp.ts"], changes, day: 2, raw: true });
      w.finalize(p, { files: ["src/lamp.ts"], day: 3 });
    },
    ["src/lamp.ts", "src/Lamp.ts", "SRC/lamp.ts", "src/none.ts"],
  ],
  [
    "an import brings the second spelling",
    (w, p) => {
      w.finalize(p, { files: ["src/Rules.ts"], status: "failed", pending: 1 });
      w.importInto(p, "alpha", [{ files: ["src/rules.ts"], day: 2 }, { files: ["src/rules.ts", "src/Rules.ts"], day: 3, raw: true }]);
    },
    ["src/Rules.ts", "src/rules.ts", "SRC/rules.ts"],
  ],
  [
    "one spelling stored with other separators",
    (w, p) => {
      w.finalize(p, { files: [".\\src\\a.ts"], raw: true });
      w.finalize(p, { files: ["./src//a.ts"], raw: true });
    },
    ["src/a.ts", "./src/a.ts", "src\\a.ts", "src/A.ts"],
  ],
  [
    "seven spellings, more than are shown, and a voided one",
    (w, p) => {
      for (const path of ["aa.ts", "aA.ts", "Aa.ts", "AA.ts", "aa.Ts", "aa.tS", "aa.TS", "aa.ts"]) w.finalize(p, { files: [path] });
      w.void(w.finalize(p, { files: ["aA.Ts"] }), true);
    },
    ["aa.ts", "AA.ts", "AA.TS", "aA.Ts"],
  ],
];

export function writtenCase(Reader, [name, write, asked]) {
  for (const bits of [48, 3]) {
    const world = openWorld(bits);
    try {
      const projects = [world.addProject("alpha"), world.addProject("beta")];
      write(world, projects[0]);
      // The same key in another project, in a spelling this project never recorded.
      world.finalize(projects[1], { files: ["SRC/Rules.TS", "SRC/Lamp.TS", "src/A.ts", "AA.TS"] });
      const problem = compare(world, world.reader(Reader), projects, asked, [1, 2, 10]);
      if (problem) return `${name}: ${problem}`;
    } finally {
      world.close();
    }
  }
  return undefined;
}

function longSpellings(Reader) {
  const world = openWorld();
  try {
    return checkLongSpellings(world.reader(Reader), world.addProject("alpha"), world);
  } finally {
    world.close();
  }
}

export function firstDifference(Reader, seeds) {
  for (const each of CASES) {
    const problem = writtenCase(Reader, each);
    if (problem) return problem;
  }
  const long = longSpellings(Reader);
  if (long) return long;
  for (const seed of seeds) {
    const problem = randomHistory(Reader, seed);
    if (problem) return problem;
  }
  return undefined;
}
