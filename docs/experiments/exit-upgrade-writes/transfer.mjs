// Export and import through every entry a person has: REST with the file inside the request, REST with the file as the
// request (staged), and the command line, which reads the file as a stream.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { step } from "./report.mjs";
import { chainBreaches, previewBreaches } from "./truth.mjs";
import {
  delta,
  engineProblems,
  environment,
  NEW,
  openRest,
  snapshot,
  temporaryFolder,
  track,
  withDatabase,
} from "./world.mjs";

/** `pnpm db:<command>` of a build; an import asks before it writes, and that question is answered yes. */
export async function cli(build, world, args) {
  const entry = pathToFileURL(join(build, "apps/server/dist/cli-core.js")).href;
  const source = `import { runDatabaseCli } from ${JSON.stringify(entry)};
    process.exitCode = await runDatabaseCli(${JSON.stringify(args)}, { confirmPortableImport: async () => true });`;
  const program =
    args[0] === "import" ? ["--input-type=module", "-e", source] : [join(build, "apps/server/dist/cli.js"), ...args];
  const child = spawn(process.execPath, ["--no-warnings", ...program], {
    env: environment(world),
    stdio: ["ignore", "pipe", "pipe"],
  });
  track(child);
  let said = "";
  child.stdout.on("data", (data) => (said += data));
  child.stderr.on("data", (data) => (said += data));
  const code = await step(
    `db:${args[0]} ${args.slice(2).join(" ")}`,
    () => new Promise((done) => child.once("close", done)),
  );
  if (code !== 0) throw new Error(`db:${args.join(" ")} ended with ${code}: ${said.slice(0, 600)}`);
  return said;
}

export async function exportAll(entry) {
  const answer = await entry.call("POST", "/api/export", { scope: "all" });
  if (!answer.ok) throw new Error(`The export was refused: ${answer.text}`);
  return answer.text;
}

export const chainsOf = (file) =>
  withDatabase(file, (db) => chainBreaches(db.prepare("SELECT id, status, supersedes_id FROM knowledge").all()), {
    readOnly: true,
  });

/** An empty database of this build. */
export function emptyWorld() {
  const folder = temporaryFolder();
  return { version: "new", folder, file: join(folder, "work.sqlite") };
}

const answered = ({ ok, text, value }) => {
  if (!ok) throw new Error(`The import was refused: ${text.slice(0, 400)}`);
  return value;
};
/** Each way answers `{ preview, apply }`; apply runs the plan the preview named. */
const WAYS = {
  async body(entry, text, strategy) {
    const bundle = JSON.parse(text);
    const preview = answered(await entry.call("POST", "/api/import/preview", { bundle, strategy }));
    return {
      preview,
      apply: async () =>
        answered(await entry.call("POST", "/api/import", { bundle, strategy, expectedPlanDigest: preview.planDigest })),
    };
  },
  async staged(entry, text, strategy) {
    const { stagingId, preview } = answered(await entry.call("POST", `/api/import/staged?strategy=${strategy}`, text));
    return {
      preview,
      apply: async () =>
        answered(
          await entry.call("POST", `/api/import/staged/${stagingId}`, {
            strategy,
            expectedPlanDigest: preview.planDigest,
          }),
        ),
    };
  },
};
export const WAY_NAMES = [...Object.keys(WAYS), "command line"];

/** The log of imports, which every import signs, also one that changes nothing. */
const IMPORT_LOG = "project_data_import_audits";
/** Rows of the file that were added, by table. A row the import made itself is judged by `ownRowBreaches`. */
function added(changes, tables) {
  const counts = Object.fromEntries(Object.keys(tables).map((table) => [table, 0]));
  for (const { table, op, row } of changes)
    if (op === "added" && tables[table]?.some(({ id }) => id === row.id)) counts[table] += 1;
  return counts;
}
/** The only rows an import makes itself: its line in the log, and one audit row for each item it archives. */
function ownRowBreaches(changes, tables) {
  const own = changes.filter(({ table, op, row }) => op === "added" && tables[table]?.every(({ id }) => id !== row.id));
  const archived = own.filter(({ table, row }) => table === "knowledge_audit" && row.action === "archived");
  const left = own.length - archived.length;
  return left > 0 ? [`the import added ${left} rows the file does not hold`] : [];
}
/** A second import of the same file: nothing but its line in the log, and the revision of the data stays. */
const repeatBreaches = (changes) =>
  changes
    .filter(({ table, op }) => !(table === IMPORT_LOG && op === "added"))
    .map(({ table, op }) => `the second import wrote: ${table} ${op}`);
const sum = (counts) => Object.values(counts).reduce((total, count) => total + count, 0);

/** What the command line prints: its preview names the totals, and its last line the totals of the import. */
function printed(said) {
  const read = (pattern) => (pattern.exec(said) ?? []).slice(1).map(Number);
  const [additions, skipped, conflicts] = read(/新增 (\d+) 筆、略過 (\d+) 筆、衝突 (\d+) 筆/);
  const [updates, keptLocal] = read(/更新 (\d+) 筆、保留本機(?:較新)? (\d+) 筆/);
  const done = read(/匯入完成：新增 (\d+) 筆，更新 (\d+) 筆，保留本機 (\d+) 筆，略過 (\d+) 筆，衝突 (\d+) 筆/);
  return { preview: [additions, updates, keptLocal, skipped, conflicts], done };
}

/**
 * Imports `text` into the file of `world` one way, then once more, and judges both. The second import must
 * change nothing. Answers the breaches and the changes of the first one.
 */
export async function importTwice(way, world, text, strategy) {
  const breaches = [];
  const { tables } = JSON.parse(text);
  if (way !== "command line") {
    const entry = await openRest(NEW, world);
    const before = snapshot(world.file);
    const first = await WAYS[way](entry, text, strategy);
    if (delta(before, snapshot(world.file)).length > 0) breaches.push("the preview wrote");
    const result = await first.apply();
    const after = snapshot(world.file);
    const changes = delta(before, after);
    breaches.push(
      ...previewBreaches(first.preview, result, added(changes, tables)),
      ...ownRowBreaches(changes, tables),
    );
    breaches.push(...chainsOf(world.file), ...engineProblems(world.file));
    const second = await WAYS[way](entry, text, strategy);
    if (second.preview.writesData) breaches.push("the second preview says that it writes");
    if ((await second.apply()).changed) breaches.push("the second import says that it changed something");
    breaches.push(...repeatBreaches(delta(after, snapshot(world.file))));
    await entry.close();
    return { breaches, changes, result };
  }
  // The command line opens the file itself; the first call upgrades or makes it, so both snapshots see one schema.
  const file = join(world.folder, "import.json");
  writeFileSync(file, text);
  const args = ["import", file, "--strategy", strategy];
  const dry = printed(await cli(NEW, world, [...args, "--dry-run"]));
  const before = snapshot(world.file);
  const { preview, done } = printed(await cli(NEW, world, args));
  const after = snapshot(world.file);
  const changes = delta(before, after);
  const count = sum(added(changes, tables));
  if (`${dry.preview}` !== `${done}` || `${preview}` !== `${done}`)
    breaches.push(`dry run ${dry.preview}, preview ${preview}, import ${done}`);
  if (done[0] !== count) breaches.push(`${done[0]} additions were printed, ${count} rows were added`);
  breaches.push(...ownRowBreaches(changes, tables), ...chainsOf(world.file), ...engineProblems(world.file));
  await cli(NEW, world, args);
  breaches.push(...repeatBreaches(delta(after, snapshot(world.file))));
  return { breaches, changes };
}

/** Imports `text` one way, once. */
export async function importOnce(way, world, text, strategy) {
  if (way === "command line") {
    const file = join(world.folder, "import.json");
    writeFileSync(file, text);
    await cli(NEW, world, ["import", file, "--strategy", strategy]);
    return;
  }
  const entry = await openRest(NEW, world);
  try {
    await (await WAYS[way](entry, text, strategy)).apply();
  } finally {
    await entry.close();
  }
}

/** The rows of two export files that differ: `table.column` or `table: only in …`, with how many. */
export function fileDifferences(left, right) {
  const found = new Map();
  const add = (what) => found.set(what, (found.get(what) ?? 0) + 1);
  const a = JSON.parse(left).tables;
  const b = JSON.parse(right).tables;
  for (const table of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const rows = new Map((b[table] ?? []).map((row) => [row.id, row]));
    for (const row of a[table] ?? []) {
      const other = rows.get(row.id);
      rows.delete(row.id);
      if (!other) add(`${table}: only in the first`);
      else for (const column of Object.keys(row)) if (row[column] !== other[column]) add(`${table}.${column}`);
    }
    for (let rest = rows.size; rest > 0; rest -= 1) add(`${table}: only in the second`);
  }
  return found;
}
export const readText = (file) => readFileSync(file, "utf8");
