// node docs/experiments/exit-upgrade-writes/run-compare.mjs --old <built v1.7.36>
// The same list of requests against the same schema 46 file through the released build and through this one. Every
// place where the answers or the stored rows differ must be explained by exactly one row of differences.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { URL } from "node:url";
import { answerDifference, fileDifference, schemaDifference } from "./compare.mjs";
import { operationsOf } from "./operations.mjs";
import { FLAGS, Report } from "./report.mjs";
import { setDifference } from "./truth.mjs";
import {
  delta,
  NEW,
  OLD_SUMMARY,
  oldBuild,
  oldWork,
  openMcp,
  openRest,
  prepareSample,
  snapshot,
  START_KEYS,
  startRequest,
  withDatabase,
  wording,
  writeHandoff,
} from "./world.mjs";
import { recordTables } from "./watch.mjs";

const SCHEMA = 46;
const CLASSES = ["expected", "undocumented", "error"];
const DERIVED = /^(change_revisions|search_|related_work|schema_migrations|agent_read_audit)/;
const old = oldBuild();
const report = new Report("compare");

const columnsOf = (file) =>
  withDatabase(
    file,
    (db) =>
      new Map(
        recordTables(db)
          .filter((table) => !DERIVED.test(table))
          .map((table) => [
            table,
            new Set(
              db
                .prepare(`PRAGMA table_info("${table}")`)
                .all()
                .map(({ name }) => name),
            ),
          ]),
      ),
    { readOnly: true },
  );

async function run(kind, build) {
  const world = prepareSample(SCHEMA);
  const entry = await (kind === "mcp" ? openMcp : openRest)(build, world);
  let before = snapshot(world.file);
  const say = wording(world, before);
  const columns = columnsOf(world.file);
  const steps = [];
  for (const { name, send } of operationsOf(kind, world)) {
    const answer = await send(entry);
    const after = snapshot(world.file);
    steps.push({
      name,
      answer: { ok: answer.ok, value: say(answer.value) },
      changes: delta(before, after).map((c) => say(c)),
    });
    before = after;
  }
  await entry.close();
  return { steps, columns };
}

// ---- The rows prepareSample writes through SQL are the ones the released build writes -------------------------------

async function plantedRows() {
  const planted = prepareSample(SCHEMA);
  const written = prepareSample(SCHEMA, { plant: false });
  const plain = snapshot(prepareSample(SCHEMA, { plant: false }).file);
  const entry = await openMcp(old, written);
  const projectRoot = written.roots.alpha;
  const corrected = withDatabase(written.file, (db) =>
    db.prepare("SELECT id FROM sessions WHERE idempotency_key = 'beta-session-2'").get(),
  ).id;
  const call = async (tool, operation, input) => {
    const { ok, value } = await entry.call(tool, operation, input);
    if (!ok) throw new Error(`${operation}: ${JSON.stringify(value)}`);
  };
  for (const key of START_KEYS)
    await call("work_write_idempotent", "work_finalize_session", { projectRoot, ...startRequest(key) });
  await call("work_write_idempotent", "work_import_handoffs", {
    projectRoot,
    sourcePaths: [writeHandoff(projectRoot, "imported", "The coil was replaced.")],
  });
  await call("work_write_overwrite", "work_update_session_summary", { sessionId: corrected, ...OLD_SUMMARY });
  await call("work_write_overwrite", "work_update_session_work_summary", { sessionId: corrected, ...oldWork(SCHEMA) });
  await entry.close();
  /** The rows by what they say: ids and times of the two runs differ, and the client name is the client's. */
  const rowsOf = (world) => {
    const say = wording(world, plain);
    return delta(plain, snapshot(world.file))
      .filter(({ table }) => !DERIVED.test(table) && table !== "projects")
      .map((change) => {
        const row = { ...(change.row ?? change.to) };
        delete row.agent_client;
        delete row.content_updated_at;
        return JSON.stringify(say({ table: change.table, op: change.op, row }));
      });
  };
  const { left, right } = setDifference(rowsOf(planted), rowsOf(written));
  report.check(
    "the planted old rows are the ones 1.7.36 writes",
    [...left.map((row) => `only planted: ${row}`), ...right.map((row) => `only written by 1.7.36: ${row}`)],
    rowsOf(planted).length,
  );
}

// ---- The table of differences ------------------------------------------------------------------------------------------

const rules = JSON.parse(readFileSync(new URL("./differences.json", import.meta.url), "utf8"));
const flat = (text) => text.replaceAll(/\s+/g, " ");
const unproven = rules.flatMap(({ id, classification, basis }) => {
  if (!CLASSES.includes(classification)) return [`${id}: no such class: ${classification}`];
  const file = join(NEW, basis.file ?? "");
  if (basis.quote === undefined) return classification === "expected" ? [`${id}: expected, but nothing says so`] : [];
  return existsSync(file) && flat(readFileSync(file, "utf8")).includes(flat(basis.quote))
    ? []
    : [`${id}: ${basis.file} does not say: ${basis.quote}`];
});
report.check("every documented change is said where the table points", unproven, rules.length);

const uses = new Map(rules.map(({ id }) => [id, 0]));
/** An outcome is never matched in passing: its rule must name both values. */
const DECISIVE = /^(taken|answer\.outcome|answer\.duplicate)$/;
const explains = (rule, kind, operation, { place, old: was, new: is }) =>
  rule.match.some(
    (part) =>
      (part.entry === undefined || part.entry === kind) &&
      new RegExp(part.operation).test(operation) &&
      new RegExp(part.place).test(place) &&
      (part.values === undefined
        ? !DECISIVE.test(place)
        : JSON.stringify(part.values) === JSON.stringify([was ?? null, is ?? null])),
  );

const unexplained = [];
let places = 0;
function explain(kind, operation, difference) {
  places += 1;
  const found = rules.filter((rule) => explains(rule, kind, operation, difference));
  for (const { id } of found) uses.set(id, uses.get(id) + 1);
  if (found.length === 1) return;
  const names = found.length === 0 ? "no row" : found.map(({ id }) => id).join(" and ");
  unexplained.push(`${kind} ${operation}: ${names} of the table: ${JSON.stringify(difference)}`);
}

const runs = await Promise.all([run("mcp", old), run("mcp", NEW), run("rest", old), run("rest", NEW), plantedRows()]);
let compared = 0;
for (const [kind, was, is] of [
  ["mcp", runs[0], runs[1]],
  ["rest", runs[2], runs[3]],
]) {
  for (const [index, step] of was.steps.entries()) {
    compared += 1;
    const now = is.steps[index];
    for (const difference of [
      ...answerDifference(step.answer, now.answer),
      ...fileDifference(step.changes, now.changes, was.columns),
    ])
      explain(kind, step.name, difference);
  }
}
for (const place of schemaDifference(runs[0].columns, runs[1].columns)) explain("file", "schema", { place });

report.check(`every difference is explained by one row of the table (${places} places)`, unexplained, compared);
report.check(
  "every row of the table explains a difference",
  [...uses].filter(([, count]) => count === 0).map(([id]) => `${id} explains nothing`),
  rules.length,
);
report.check(
  "no difference is an error",
  rules.filter(({ classification }) => classification === "error").map(({ id, new: is }) => `${id}: ${is}`),
  rules.length,
);
console.log("");
for (const { id, classification } of rules)
  if (FLAGS.verbose || classification !== "expected") console.log(`${classification}: ${id} (${uses.get(id)} places)`);
report.finish();
