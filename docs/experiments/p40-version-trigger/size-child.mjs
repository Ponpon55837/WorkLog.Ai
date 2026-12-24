// D, one process per measurement: `node size-child.mjs <database> <session|project> <id> <plain|stream|whole> <file>`.
// Deletes with the product's own service. TEMP triggers on its connection write each row the deletion removes and each
// value it empties, whatever statement or foreign key does it, to a TEMP table; the file is written from that table.
import { createWriteStream, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createGzip } from "node:zlib";
import { performance } from "node:perf_hooks";
import { pipeline } from "node:stream/promises";
import { createReadStream } from "node:fs";
import { WorkIntelligenceStore } from "./lib.mjs";
import { rowJson, storedTables } from "./size-lib.mjs";

const [database, kind, id, mode, file] = process.argv.slice(2);
const store = new WorkIntelligenceStore(database);
const db = store.db;

if (mode !== "plain") {
  db.exec("CREATE TEMP TABLE deletion_log (line TEXT NOT NULL)");
  for (const { table, key, columns, nullable } of storedTables(db)) {
    db.exec(`CREATE TEMP TRIGGER log_delete_${table} AFTER DELETE ON main.${table} BEGIN
      INSERT INTO deletion_log VALUES (json_object('table', '${table}', 'row', json(${rowJson(columns, "OLD.")}))); END`);
    if (nullable.length === 0) continue;
    const cleared = nullable.map(
      (column) => `INSERT INTO deletion_log SELECT json_object('table', '${table}', 'key', json(${rowJson(key, "OLD.")}), 'column', '${column}', 'was', OLD.${column})
        WHERE OLD.${column} IS NOT NULL AND NEW.${column} IS NULL;`,
    );
    db.exec(`CREATE TEMP TRIGGER log_clear_${table} AFTER UPDATE OF ${nullable.join(", ")} ON main.${table} BEGIN ${cleared.join("\n")} END`);
  }
}

const started = performance.now();
if (kind === "session") {
  const { outcome } = store.deleteSession(id);
  if (outcome !== "session_deleted") throw new Error(outcome);
} else {
  const { name } = db.prepare("SELECT name FROM projects WHERE id = ?").get(id);
  store.deleteProject(id, name);
}
const deletedMs = performance.now() - started;
const afterDelete = process.resourceUsage().maxRSS;

let lines = 0;
let bytes = 0;
let gzip = 0;
if (mode !== "plain") {
  const rows = db.prepare("SELECT line FROM deletion_log ORDER BY rowid").iterate();
  if (mode === "whole") {
    const texts = [...rows].map((row) => row.line);
    lines = texts.length;
    writeFileSync(file, `${texts.join("\n")}\n`);
  } else {
    const out = createWriteStream(file);
    for (const { line } of rows) {
      lines += 1;
      if (!out.write(`${line}\n`)) await once(out, "drain");
    }
    out.end();
    await once(out, "close");
  }
  bytes = statSync(file).size;
}
const fileMs = performance.now() - started - deletedMs;
const peak = process.resourceUsage().maxRSS;
if (mode === "stream") {
  await pipeline(createReadStream(file), createGzip(), createWriteStream(`${file}.gz`));
  gzip = statSync(`${file}.gz`).size;
}
store.close();
console.log(JSON.stringify({ mode, lines, bytes, gzip, deletedMs, fileMs, afterDeleteMiB: afterDelete / 1024, peakMiB: peak / 1024 }));
