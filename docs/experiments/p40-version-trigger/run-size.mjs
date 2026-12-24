// D. How large the file of a permanent deletion is, and the peak memory of writing it: the rows deleted, and for each
// value emptied its table, primary key, column and old value; one JSON object per line.
//
//   node docs/experiments/p40-version-trigger/run-size.mjs [M|L] [<an already generated database of that tier>]
//
// The truth does not use the triggers that write the file: it compares the database before with the one after.
import { spawn } from "node:child_process";
import { constants, copyFileSync, createReadStream, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { check, expect, finish, ROOT, scratch, WorkIntelligenceStore } from "./lib.mjs";
import { rowJson, storedTables } from "./size-lib.mjs";

const tier = process.argv[2] ?? "M";
let source = process.argv[3];
if (!source) {
  const { generateScaleDatabase } = await import(
    pathToFileURL(join(ROOT, "packages/storage/bench/lib/synthetic-scale.mjs")).href
  );
  const started = performance.now();
  const { store, databasePath } = await generateScaleDatabase({ tier, directory: join(scratch, tier), repositoryRoot: ROOT });
  store.close();
  source = databasePath;
  console.log(`generated tier ${tier} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

const reader = new DatabaseSync(source, { readOnly: true });
const project = reader.prepare("SELECT project_id AS id, count(*) AS sessions FROM sessions GROUP BY 1 ORDER BY 2 DESC LIMIT 1").get();
// Of the Sessions some Knowledge cites, by their number of evidence rows and events: the middle one, and the widest of all Sessions.
const bySize = (where) =>
  reader
    .prepare(
      `SELECT s.id, (SELECT count(*) FROM evidence e WHERE e.session_id = s.id) AS evidence, (SELECT count(*) FROM work_events w WHERE w.session_id = s.id) AS events
       FROM sessions s WHERE ${where} ORDER BY evidence + events, s.id`,
    )
    .all();
const cited = bySize("s.id IN (SELECT session_id FROM knowledge) AND s.voided_at IS NULL");
const typical = cited[Math.floor(cited.length / 2)];
const widest = bySize(`s.project_id = '${project.id}' AND s.voided_at IS NULL`).at(-1);
reader.close();

// The product deletes a voided Session only, so both are voided first, in a copy: that copy is the state before.
const before = join(scratch, "before.sqlite");
copyFileSync(source, before, constants.COPYFILE_FICLONE);
{
  const store = new WorkIntelligenceStore(before);
  for (const { id } of [typical, widest]) expect(store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }), "session_void_updated");
  store.close();
}

async function measure(name, kind, id, mode) {
  const copy = join(scratch, `${name}-${mode}.sqlite`);
  const file = join(scratch, `${name}-${mode}.jsonl`);
  copyFileSync(before, copy, constants.COPYFILE_FICLONE);
  const child = spawn(process.execPath, [join(import.meta.dirname, "size-child.mjs"), copy, kind, id, mode, file], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (text) => (output += text));
  const code = await new Promise((resolve) => child.on("close", resolve));
  if (code !== 0) throw new Error(`${name} ${mode}: exit code ${code}`);
  return { copy, file, ...JSON.parse(output) };
}

/** The lines the file should have, read by comparing the two databases. */
function truth(after) {
  const db = new DatabaseSync(before, { readOnly: true });
  db.prepare("ATTACH DATABASE ? AS after").run(after);
  const lines = new Map();
  const add = (kind, rows) => rows.forEach(({ line }) => lines.set(line, kind));
  for (const { table, key, columns, nullable } of storedTables(db)) {
    const same = key.map((c) => `a.${c} = b.${c}`).join(" AND ");
    add(
      "row",
      db.prepare(`SELECT json_object('table', '${table}', 'row', json(${rowJson(columns, "b.")})) AS line
        FROM main.${table} b WHERE NOT EXISTS (SELECT 1 FROM after.${table} a WHERE ${same})`).all(),
    );
    for (const column of nullable)
      add(
        "cleared",
        db.prepare(`SELECT json_object('table', '${table}', 'key', json(${rowJson(key, "b.")}), 'column', '${column}', 'was', b.${column}) AS line
          FROM main.${table} b JOIN after.${table} a ON ${same} WHERE b.${column} IS NOT NULL AND a.${column} IS NULL`).all(),
      );
  }
  db.close();
  return lines;
}

/** Compares a file with the truth; `keep` leaves lines out, for the wrong versions. */
async function compare(file, expected, keep = () => true) {
  const missing = new Map(expected);
  let extra = 0;
  const first = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!keep(line)) continue;
    if (!missing.delete(line)) {
      extra += 1;
      first.push(line.slice(0, 200));
    }
  }
  const kinds = [...missing.values()];
  return { extra, first: first[0], rows: kinds.filter((k) => k === "row").length, cleared: kinds.filter((k) => k === "cleared").length };
}

const cases = [
  ["session", "session", typical.id, `a typical Session (${typical.evidence} evidence rows, ${typical.events} events)`],
  ["widest", "session", widest.id, `the widest Session (${widest.evidence} evidence rows, ${widest.events} events)`],
  ["project", "project", project.id, `the largest project (${project.sessions} Sessions)`],
];
const modes = ["plain", "stream", "whole"];
const measured = await Promise.all(
  cases.map(async ([name, kind, id, title]) => {
    const runs = {};
    // One deletion at a time within a case; at tier L a copy is 2.5 GB, so each goes as soon as it is not needed.
    for (const mode of kind === "project" ? modes : ["plain", "stream"]) {
      runs[mode] = await measure(name, kind, id, mode);
      if (mode !== "stream") rmSync(runs[mode].copy);
    }
    return { name, title, runs };
  }),
);

const mib = (value) => `${value.toFixed(0)} MiB`;
for (const { name, title, runs } of measured) {
  const { plain, stream, whole } = runs;
  const expected = truth(stream.copy);
  const rows = [...expected.values()].filter((kind) => kind === "row").length;
  const cleared = expected.size - rows;
  console.log(`\n${title}: ${rows} rows deleted, ${cleared} values emptied`);
  console.log(`  file ${stream.bytes.toLocaleString("en")} bytes (gzip ${stream.gzip.toLocaleString("en")}), ${(stream.bytes / stream.lines).toFixed(0)} bytes per line`);
  console.log(`  peak memory: deletion alone ${mib(plain.peakMiB)}; with the file, line by line ${mib(stream.peakMiB)}${whole ? `; with every line in memory first ${mib(whole.peakMiB)}` : ""}`);
  console.log(`  time: deletion alone ${plain.deletedMs.toFixed(0)} ms, with the log ${stream.deletedMs.toFixed(0)} ms, writing the file ${stream.fileMs.toFixed(0)} ms (cases ran side by side)`);
  const right = await compare(stream.file, expected);
  check(`${name}: the file has exactly the rows and values that differ`, right.extra === 0 && right.rows === 0 && right.cleared === 0, JSON.stringify(right));
  if (cleared > 0) {
    const without = await compare(stream.file, expected, (line) => line.includes('"row":'));
    check(`${name}: wrong: the emptied values left out (${without.cleared} missing)`, without.cleared === cleared);
  }
  if (name === "project") {
    const own = await compare(stream.file, expected, (line) => line.includes(`"project_id":"${project.id}"`));
    check(`${name}: wrong: only the rows that name the project (${own.rows} missing)`, own.rows > 0);
    if (whole) check(`${name}: line by line needs less memory than every line at once`, stream.peakMiB < whole.peakMiB);
  }
  rmSync(stream.copy);
}
finish();
