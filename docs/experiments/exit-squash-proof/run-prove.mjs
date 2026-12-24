// node run-prove.mjs: question A and question E. Each starting file is upgraded twice, step by step by the product as it
// is and by the product with the squash, and the two results are compared in both ways of normal.mjs.
//   --seeds=<count>    how many files of hard rows (100)
//   --file=<database>  only this file, as often as given: for large ones (README, "大檔")
//   --folder=<path>    where the temporary copies go
import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { buildHard } from "./hard.mjs";
import { differences, engineProblems, releasedLedger, setDifferences } from "./normal.mjs";
import { ROOT, squashOf, STEPWISE } from "./product.mjs";
import { args, check, copyDatabase, finish, folder, inWorkers, option, withDatabase } from "./report.mjs";
import { lineage, upgrade } from "./upgrade.mjs";

const SEEDS = Number(option("seeds", 100));
const WORKERS = 4;
const fixtures = join(ROOT, "tests", "fixtures");
const KILLED_AT = ["0.1", "0.5", "0.9", "0.999", "commit"];

/** name, and how the file is made at a path. */
function starts(place) {
  const named = args.filter((argument) => argument.startsWith("--file=")).map((argument) => argument.slice(7));
  if (named.length > 0)
    return named.map((from) => ({ kind: "named file", name: from, make: (path) => copyDatabase(from, path) }));
  const samples = readdirSync(join(fixtures, "upgrade"))
    .filter((name) => /^schema-\d+\.sqlite$/.test(name))
    .map((name) => ({ kind: "released sample", name, make: (path) => copyDatabase(join(fixtures, "upgrade", name), path) }));
  const list = [
    ...samples,
    {
      kind: "current hashes over respelled times",
      name: "time-hashes/schema-46",
      make: (path) => copyDatabase(join(fixtures, "time-hashes", "schema-46.sqlite"), path),
    },
    { kind: "new, empty database", name: "empty", make: () => undefined, fresh: true },
    ...Array.from({ length: SEEDS }, (_, index) => ({
      kind: "hard rows, broken JSON, old spellings",
      name: `seed ${index + 1}`,
      make: (path) => buildHard(path, index + 1),
    })),
    {
      kind: "a time nobody can read",
      name: "stops",
      make(path) {
        buildHard(path, 1);
        withDatabase(path, (db) => db.exec("UPDATE sessions SET started_at = 'yesterday' WHERE rowid % 3 = 0"));
      },
      stops: "DATABASE_UNREADABLE_TIMES",
    },
    {
      kind: "a time nobody can read",
      name: "with the owner's reading",
      make(path) {
        buildHard(path, 1);
        withDatabase(path, (db) => db.exec("UPDATE sessions SET started_at = 'yesterday' WHERE rowid % 3 = 0"));
      },
      readings: new Map([["yesterday", "2030-05-05T00:00:00.000Z"]]),
    },
  ];
  for (const mode of ["wal", "delete"])
    for (const by of [STEPWISE, squashOf()])
      for (const at of KILLED_AT)
        list.push({
          kind: "killed in the middle of an upgrade",
          name: `${mode}, ${by === STEPWISE ? "stepwise" : "squash"}, at ${at}`,
          // Killed after its COMMIT the file is finished, so only the build that finished it may go on with it.
          committedBy: at === "commit" ? by : undefined,
          make(path) {
            buildHard(path, 7, { sessions: 40 });
            withDatabase(path, (db) => db.exec(`PRAGMA journal_mode = ${mode}`));
            const run = (...rest) =>
              spawnSync(process.execPath, [fileURLToPath(new URL("./kill.mjs", import.meta.url)), by, ...rest], {
                encoding: "utf8",
              });
            const whole = copyDatabase(path, join(place, "whole.sqlite"));
            const total = run(whole, "count").stdout.trim();
            const killed = run(path, at, total);
            if (killed.signal !== "SIGKILL") throw new Error(`the upgrade was not killed: ${killed.stderr}`);
            const left = ["-wal", "-journal"].map((part) => (existsSync(path + part) ? statSync(path + part).size : 0));
            return { left: Math.max(...left) };
          },
          // What was there before anybody touched it: a killed upgrade must change nothing it has not committed.
          before(path) {
            buildHard(path, 7, { sessions: 40 });
          },
        });
  return list;
}

const attempt = async (...given) => {
  try {
    return await upgrade(...given);
  } catch (error) {
    return { error: { code: error.code, message: error.message, cause: String(error.cause?.message ?? "") } };
  }
};

async function prove(start, place) {
  const base = join(place, "start.sqlite");
  const made = start.make(base);
  const [first, second] = [join(place, "stepwise.sqlite"), join(place, "squash.sqlite")];
  if (!start.fresh) {
    copyDatabase(base, first);
    copyDatabase(base, second);
  }
  const problems = [];
  const before = start.fresh ? [] : withDatabase(copyDatabase(base, join(place, "read.sqlite")), releasedLedger);
  const owner = start.fresh ? undefined : withDatabase(join(place, "read.sqlite"), lineage);
  const options = { readings: start.readings };
  const one = await attempt(start.committedBy ?? STEPWISE, first, options);
  const two = await attempt(start.committedBy ?? squashOf(), second, options);
  if (start.stops) {
    for (const [name, result, path] of [["stepwise", one, first], ["squash", two, second]]) {
      if (result.error?.code !== start.stops) problems.push(`${name} gave ${result.error?.code ?? "an upgrade"}`);
      const { found } = compare(join(place, "read.sqlite"), path);
      problems.push(...found.map((line) => `${name} stopped but changed: ${line}`));
    }
    if (one.error?.message !== two.error?.message) problems.push("the two stops say different things");
    return { problems, rows: 0, stopped: true };
  }
  if (one.error || two.error) return { problems: [JSON.stringify([one.error, two.error])], rows: 0 };
  for (const [name, { restored }] of [["stepwise", one], ["squash", two]])
    if (restored.length > 0) problems.push(`${name} left the last step ${restored} to put back`);
  // A new database names itself with random bytes; nothing else in it may differ.
  if (start.fresh)
    for (const path of [first, second])
      withDatabase(path, (db) => db.exec("UPDATE change_revisions SET database_id = 'pinned'"));
  const { found, work, sets } = compare(first, second);
  problems.push(...found, ...sets.map((line) => `EXCEPT: ${line}`));
  withDatabase(second, (db) => {
    const { integrity, foreignKeys } = engineProblems(db);
    problems.push(...integrity);
    // Broken references a hard file starts with stay; the two results must have the same ones.
    const other = withDatabase(first, (stepwise) => engineProblems(stepwise).foreignKeys);
    if (other.join() !== foreignKeys.join()) problems.push("other broken references");
    if (start.fresh) return;
    const after = releasedLedger(db);
    if (after.slice(0, before.length).join() !== before.join()) problems.push("E: a released ledger row changed");
    if (lineage(db) !== owner) problems.push("E: the owner of the backups changed");
    if (start.committedBy === STEPWISE) return;
    if (db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version > 46").get().n !== 1)
      problems.push("the squash left more than one ledger row");
  });
  const reports = [first, second].map((path) =>
    withDatabase(path, (db) => {
      const parts = db.prepare("SELECT report FROM schema_migrations WHERE report IS NOT NULL ORDER BY version").all();
      return JSON.stringify(Object.assign({}, ...parts.map(({ report }) => JSON.parse(report))));
    }),
  );
  if (reports[0] !== reports[1]) problems.push(`other report: ${reports.join(" / ")}`);
  if (start.before) {
    start.before(join(place, "untouched.sqlite"));
    await upgrade(STEPWISE, join(place, "untouched.sqlite"));
    problems.push(...compare(join(place, "untouched.sqlite"), second).found.map((line) => `never killed: ${line}`));
  }
  return { problems, rows: work.rows, ledger: before.length, left: made?.left };
}

function compare(first, second) {
  const [left, right] = [new DatabaseSync(first), new DatabaseSync(second)];
  try {
    const { found, work } = differences(left, right);
    return { found, work, sets: setDifferences(left, second) };
  } finally {
    left.close();
    right.close();
  }
}

if (args.includes("--worker")) {
  const share = Number(option("share"));
  const own = folder();
  for (const [index, start] of starts(own).entries()) {
    if (index % WORKERS !== share) continue;
    const result = await prove(start, folder());
    console.log(JSON.stringify({ kind: start.kind, name: start.name, ...result }));
  }
} else {
  // One worker has another time zone: the zone 50 stores is gone after 56, in both.
  const zones = ["UTC", "Asia/Taipei", "UTC", "America/St_Johns"];
  const results = await inWorkers(
    import.meta.url,
    zones.map((TZ, share) => ({ argv: ["--worker", `--share=${share}`, ...args], env: { TZ } })),
  );
  for (const [kind, group] of Map.groupBy(results, (result) => result.kind)) {
    const rows = group.reduce((sum, result) => sum + result.rows, 0);
    const left = group.flatMap((result) => (result.left === undefined ? [] : [result.left]));
    check(
      `A: ${kind}`,
      group.flatMap(({ name, problems }) => problems.map((problem) => `${name}: ${problem}`)),
      `${group.length} files, ${rows} rows compared${left.length > 0 ? `, ${Math.min(...left)} to ${Math.max(...left)} bytes left behind by the kills` : ""}`,
    );
  }
  const kept = results.filter((result) => result.ledger > 0);
  check(
    "E: every ledger row up to 46, and the owner of the backups, byte for byte",
    results.flatMap(({ name, problems }) => problems.filter((line) => line.startsWith("E:")).map((line) => `${name}: ${line}`)),
    `${kept.reduce((sum, result) => sum + result.ledger, 0)} rows in ${kept.length} files`,
  );
  finish();
}
