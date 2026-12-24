// Question D: every page against the truth, with Sessions added, voided and deleted between pages; then the wrong
// versions, each of which must fail.
import assert from "node:assert/strict";
import { createDatabase, createMeter, createWriter, instant, random } from "./lib.mjs";
import { readDirRows, readDirStats, readMerge } from "./merge.mjs";
import { truth } from "./truth.mjs";

const PATHS = [
  "src/a.ts",
  "src/b.ts",
  "src/c.ts",
  "src/sub",
  "src/sub/d.ts",
  "src/sub/deep/e.ts",
  "src/sub0.ts",
  "src/z.ts",
  "srcx/f.ts",
  "root.md",
];
const DIRECTORIES = ["src", "src/sub", "."];
const READERS = {
  merge: ["brief", readMerge],
  "merge+partial": ["partial", readMerge],
  甲: ["dirStats", readDirStats],
  "乙-scan": ["dirRows", readDirRows],
  "乙-skip": ["dirRows", (meter, directory, options) => readDirRows(meter, directory, { ...options, skip: true })],
};

const keyBelow = (item, cursorItem) =>
  item.at < cursorItem.at || (item.at === cursorItem.at && item.seq < cursorItem.seq);

/** Walks one directory to the end. Returns the first disagreement as text, or undefined. */
function walk(seed, reader, bug, mutate, tally) {
  const [shape, read] = READERS[reader];
  const next = random(seed);
  const db = createDatabase(shape);
  const writer = createWriter(db);
  const meter = createMeter(db);
  const sessions = new Map();
  let seq = 0;
  const add = (tick) => {
    seq += 1;
    const chosen = new Set();
    for (let n = 1 + next(5); n > 0; n -= 1) chosen.add(PATHS[next(PATHS.length)]);
    const session = {
      id: `s${seq}`,
      seq,
      at: instant(tick),
      paths: [...chosen],
      role: next(8) === 0 ? "mentioned" : "changed",
      project: next(12) === 0 ? "p2" : "p1",
      voided: false,
    };
    sessions.set(session.id, session);
    writer.add(session);
  };
  const count = next(40);
  for (let i = 0; i < count; i += 1) add(next(12));
  const directory = DIRECTORIES[next(DIRECTORIES.length)];
  const limit = 1 + next(4);

  const initial = new Set(truth(sessions, directory).map((s) => s.id));
  const returned = [];
  let cursor;
  let last;
  for (let page = 0; page < 200; page += 1) {
    const expected = truth(sessions, directory).filter((s) => !last || keyBelow(s, last));
    let result;
    try {
      result = read(meter, directory, { limit, cursor, bug });
    } catch (error) {
      return `seed ${seed}: ${error.message}`;
    }
    const got = result.items.map((item) => item.id);
    const want = expected.slice(0, limit).map((item) => item.id);
    if (got.join() !== want.join() || Boolean(result.nextCursor) !== expected.length > limit) {
      return `seed ${seed} dir ${directory} limit ${limit} page ${page}: got [${got}] want [${want}]`;
    }
    returned.push(...got);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
    last = expected[limit - 1];
    if (!mutate) continue;
    for (let n = next(4); n > 0; n -= 1) {
      const kind = next(4);
      if (kind === 0) add(100 + page);
      if (kind === 1) add(next(12));
      const ids = [...sessions.keys()];
      if (kind >= 2 && ids.length) {
        const victim = sessions.get(ids[next(ids.length)]);
        if (!victim.voided) writer.remove(victim.id);
        if (kind === 2) victim.voided = true;
        else sessions.delete(victim.id);
        tally[kind === 2 ? "voided" : "deleted"] += 1;
      }
    }
  }
  // The contract across pages: nothing twice; a Session live from the first page to the last is returned exactly once;
  // a live one that is missing was added after the walk had passed its key.
  if (new Set(returned).size !== returned.length) return `seed ${seed}: a Session was returned twice`;
  for (const session of truth(sessions, directory)) {
    if (returned.includes(session.id)) continue;
    if (initial.has(session.id)) return `seed ${seed}: ${session.id} was there all along and is missing`;
    if (last && keyBelow(session, last)) return `seed ${seed}: ${session.id} is below the last cursor and missing`;
    tally.addedAboveCursor += 1;
  }
  tally.walks += 1;
  tally.returned += returned.length;
  return undefined;
}

const SEEDS = 1500;
let failed = false;
for (const reader of Object.keys(READERS)) {
  for (const mutate of [false, true]) {
    const tally = { walks: 0, returned: 0, voided: 0, deleted: 0, addedAboveCursor: 0 };
    let problem;
    for (let seed = 1; seed <= SEEDS && !problem; seed += 1) problem = walk(seed, reader, undefined, mutate, tally);
    console.log(`${reader} ${mutate ? "with writes" : "static"}: ${problem ?? JSON.stringify(tally)}`);
    failed ||= Boolean(problem);
  }
}

console.log("\nwrong versions (each must fail):");
const BUGS = [
  ["merge", "noDedupe"],
  ["merge", "timeOnly"],
  ["merge", "tieAscending"],
  ["merge", "inclusive"],
  ["merge", "noRole"],
  ["merge", "subtree"],
  ["merge", "skipSlash"],
  ["甲", "openOne"],
  ["乙-scan", "noDedupe"],
];
for (const [reader, bug] of BUGS) {
  const tally = { walks: 0, returned: 0, voided: 0, deleted: 0, addedAboveCursor: 0 };
  let problem;
  for (let seed = 1; seed <= SEEDS && !problem; seed += 1) problem = walk(seed, reader, bug, false, tally);
  console.log(`  RED? ${reader}/${bug}: ${problem ? `yes — ${problem}` : "NO"}`);
  failed ||= !problem;
}

// A cursor of one directory must be refused by another.
{
  const db = createDatabase();
  const writer = createWriter(db);
  for (let seq = 1; seq <= 4; seq += 1) {
    writer.add({ id: `s${seq}`, seq, at: instant(seq), paths: ["src/a.ts", "lib/a.ts"] });
  }
  const meter = createMeter(db);
  const { nextCursor } = readMerge(meter, "src", { limit: 2 });
  assert.throws(() => readMerge(meter, "lib", { limit: 2, cursor: nextCursor }), /invalid_cursor/);
  assert.throws(() => readMerge(meter, "src", { limit: 2, cursor: nextCursor, databaseId: "restored" }));
  const wrong = readMerge(meter, "lib", { limit: 2, cursor: nextCursor, bug: "noFingerprint" });
  console.log(
    `  RED? merge/noFingerprint: yes — accepted src's cursor for lib and answered ${wrong.items.map((i) => i.id)}`,
  );
}

// Outside the contract, the smallest example: completed_at rewritten between two pages repeats or skips a row.
{
  const db = createDatabase();
  const writer = createWriter(db);
  for (let seq = 1; seq <= 3; seq += 1) writer.add({ id: `s${seq}`, seq, at: instant(seq), paths: ["src/a.ts"] });
  const meter = createMeter(db);
  const first = readMerge(meter, "src", { limit: 1 });
  writer.remove("s3");
  writer.add({ id: "s3", seq: 3, at: instant(0), paths: ["src/a.ts"] });
  writer.remove("s1");
  writer.add({ id: "s1", seq: 1, at: instant(9), paths: ["src/a.ts"] });
  const rest = readMerge(meter, "src", { limit: 5, cursor: first.nextCursor });
  console.log(`\nrewritten completed_at: pages [${first.items.map((i) => i.id)}] [${rest.items.map((i) => i.id)}]`);
}
process.exitCode = failed ? 1 : 0;
