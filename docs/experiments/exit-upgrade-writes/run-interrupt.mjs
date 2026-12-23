// node docs/experiments/exit-upgrade-writes/run-interrupt.mjs --old <built v1.7.36>
// The upgrade killed after a migration and before the next one: the file is as it was, the next start gives what an
// upgrade nobody interrupted gives, and the backup made before the upgrade still serves the released build.
import { copyFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { operationsOf } from "./operations.mjs";
import { each, Report } from "./report.mjs";
import { setDifference } from "./truth.mjs";
import {
  chosenSamples,
  delta,
  engineProblems,
  LATEST,
  NEW,
  oldBuild,
  openMcp,
  openRest,
  prepareSample,
  SAMPLE_VERSIONS,
  snapshot,
  temporaryFolder,
  upgradeKilledAfter,
  withDatabase,
  wording,
} from "./world.mjs";

const report = new Report("interrupt");
const old = oldBuild();
const versions = withDatabase(await upgraded(SAMPLE_VERSIONS.at(-1)), (db) =>
  db
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map(({ version }) => version),
);

async function start(world) {
  await (await openRest(NEW, world)).close();
}
async function upgraded(version) {
  const world = prepareSample(version);
  await start(world);
  return world.file;
}

/** The whole file as text: each table's rows in one wording, and the schema. */
function contents(world, original) {
  const say = wording(world, original);
  const rows = [...snapshot(world.file)].flatMap(([table, entries]) =>
    [...entries.values()].map((row) => `${table} ${JSON.stringify(say(row))}`),
  );
  const schema = withDatabase(world.file, (db) => db.prepare("SELECT type, name, sql FROM sqlite_master").all(), {
    readOnly: true,
  });
  // A database gets an identity of its own at the upgrade, and the hashes made from it.
  return [...rows, ...schema.map((row) => JSON.stringify(row))].map((row) =>
    row.replace(/\b[0-9a-f]{32}\b/g, "<identity>"),
  );
}
const backupsOf = (world) => {
  const folder = join(world.folder, "backups");
  return readdirSync(folder)
    .filter((name) => name.includes("pre-migration") && name.endsWith(".sqlite"))
    .map((name) => join(folder, name));
};
/** The rows of a file that is about to change its schema, read from a copy: no reader stays on the file itself. */
function rowsNow(world) {
  const copy = join(temporaryFolder(), "copy.sqlite");
  for (const part of ["", "-wal"]) if (existsSync(world.file + part)) copyFileSync(world.file + part, copy + part);
  return snapshot(copy);
}

/** Every pending migration for the oldest and the newest sample; the middle one and the last one for the others. */
function stops(version) {
  const pending = versions.filter((applied) => applied > version);
  const ends = [SAMPLE_VERSIONS[0], SAMPLE_VERSIONS.at(-1)];
  return ends.includes(version) ? pending : [pending[pending.length >> 1], pending.at(-1)];
}

const samples = chosenSamples();
const expected = new Map();
await each(samples, 4, async (version) => {
  const world = prepareSample(version);
  const original = rowsNow(world);
  await start(world);
  expected.set(version, contents(world, original));
});

const unchanged = [];
const reopened = [];
const engine = [];
const backups = [];
const jobs = samples.flatMap((version) => stops(version).map((after) => ({ version, after })));
await each(jobs, 4, async ({ version, after }) => {
  const at = `schema ${version} killed after ${after}`;
  const world = prepareSample(version);
  const original = rowsNow(world);
  await upgradeKilledAfter(world, after);
  const changes = delta(original, rowsNow(world));
  if (changes.length > 0) unchanged.push(`${at}: ${JSON.stringify(changes[0])}`);
  const [backup] = backupsOf(world);
  if (!backup) backups.push(`${at}: no backup was made before the upgrade`);
  else {
    const differences = delta(original, snapshot(backup));
    if (differences.length > 0) backups.push(`${at}: the backup differs: ${JSON.stringify(differences[0])}`);
  }
  await start(world);
  const { left: only, right: missing } = setDifference(contents(world, original), expected.get(version));
  reopened.push(
    ...only.map((row) => `${at}: only after the kill: ${row}`),
    ...missing.map((row) => `${at}: missing: ${row}`),
  );
  engine.push(...engineProblems(world.file).map((problem) => `${at}: ${problem}`));
});
report.check("a killed upgrade leaves every row it found", unchanged, jobs.length);
report.check("the next start gives what an uninterrupted upgrade gives", reopened, jobs.length);
report.check("the engine finds nothing wrong after the next start", engine, jobs.length);
report.check("the backup made before the upgrade holds the file as it was", backups, jobs.length);

// ---- The backup goes back to the released build ---------------------------------------------------------------------

/** What the released build answers to the whole list of requests, over the file as it is. */
async function released(world) {
  const original = snapshot(world.file);
  const say = wording(world, original);
  const entry = await openMcp(old, world);
  const answers = [];
  for (const { name, send } of operationsOf("mcp", world)) {
    const { ok, value } = await send(entry);
    answers.push(JSON.stringify({ name, ok, value: say(value) }));
  }
  await entry.close();
  return { answers, problems: engineProblems(world.file) };
}
const source = prepareSample(SAMPLE_VERSIONS.at(-1));
await start(source);
const [backup] = backupsOf(source);
const [fromBackup, fromOriginal] = await Promise.all([
  released({ ...source, file: backup }),
  released(prepareSample(SAMPLE_VERSIONS.at(-1))),
]);
const { left, right } = setDifference(fromBackup.answers, fromOriginal.answers);
report.check(
  "1.7.36 answers every request over the backup as it does over the file before the upgrade",
  [...left.map((a) => `over the backup: ${a}`), ...right.map((a) => `before: ${a}`), ...fromBackup.problems],
  fromOriginal.answers.length,
);

// ---- The wrong version ---------------------------------------------------------------------------------------------------

const wrong = prepareSample(SAMPLE_VERSIONS.at(-1));
const found = rowsNow(wrong);
const middle = stops(SAMPLE_VERSIONS.at(-1))[3];
await upgradeKilledAfter(wrong, middle, "migrations-commit-alone");
const kept = delta(found, rowsNow(wrong));
console.log(
  `\nwrong version, every migration commits alone: the killed upgrade left ${kept.length} changes, among them`,
);
console.log(`  ${JSON.stringify(kept.find(({ table }) => table === "schema_migrations"))}`);
report.check(
  "wrong version: migrations that commit alone are seen",
  kept.length === 0 ? ["the killed upgrade left every row it found"] : [],
);
console.log(`\n${jobs.length} kills, latest schema ${LATEST}`);
report.finish();
