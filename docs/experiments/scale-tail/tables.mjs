/*
 * Two tables of paths on a copy of the upgraded file: whether the reader of `idx_search_paths_basename` can use an
 * index of the Knowledge rows alone, and whether `session_paths` gives the related work its postings. Synthetic
 * Knowledge rows are added first, as the fixture has none in `search_paths`. `node tables.mjs --work=<dir> --tier=M`
 */
import console from "node:console";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { copyOfData, median, round } from "./lib.mjs";

const copy = copyOfData("tables");
const db = new DatabaseSync(copy.database);
db.exec(`INSERT INTO search_paths SELECT 'knowledge', 'extra-' || rowid, path_exact, project_id,
  replace(path_exact, rtrim(path_exact, replace(path_exact, '/', '')), ''), 1.0, '2026-01-01T00:00:00.000Z'
  FROM session_paths WHERE rowid % 400 = 0`);
const project = db.prepare("SELECT project_id AS id FROM sessions GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1").get().id;
const names = JSON.stringify(Array.from({ length: 20 }, (_, index) => `file-${index}.ts`));
const reader = (type) => `SELECT sp.doc_id, sp.path, sp.weight FROM json_each(?) wanted
  CROSS JOIN search_paths sp INDEXED BY idx_search_paths_basename ON sp.project_id = ? AND sp.basename = wanted.value
  WHERE sp.doc_type ${type} ORDER BY sp.doc_date DESC, sp.doc_id, sp.path`;
const time = (run) => {
  const samples = [];
  for (let index = 0; index < 9; index += 1) {
    const begun = performance.now();
    run();
    samples.push(performance.now() - begun);
  }
  return `${round(median(samples))} ms`;
};
const before = db.prepare(reader("IN (?)")).all(names, project, "knowledge");
console.log("basename, full index:", before.length, "rows,", time(() => db.prepare(reader("IN (?)")).all(names, project, "knowledge")));
db.exec(`DROP INDEX idx_search_paths_basename;
  CREATE INDEX idx_search_paths_basename ON search_paths(project_id, basename) WHERE doc_type = 'knowledge'`);
try {
  db.prepare(reader("IN (?)"));
  console.log("a bound doc type: accepted");
} catch (error) {
  console.log("a bound doc type:", error.message);
}
const after = db.prepare(reader("= 'knowledge'")).all(names, project);
console.log("basename, Knowledge only:", after.length, "rows,", time(() => db.prepare(reader("= 'knowledge'")).all(names, project)), "same rows:", JSON.stringify(before) === JSON.stringify(after));
console.log("plan:", db.prepare(`EXPLAIN QUERY PLAN ${reader("= 'knowledge'")}`).all(names, project).map((row) => row.detail).join(" | "));

const LIMIT = 1001;
const old = db.prepare(`SELECT doc_id AS id FROM related_work_paths WHERE project_id = ? AND path = ? AND doc_id <> ? ORDER BY doc_date DESC, doc_id LIMIT ${LIMIT}`);
const next = db.prepare(`SELECT session_id AS id FROM session_paths INDEXED BY idx_session_paths_exact
  WHERE exact_hash = ? AND project_id = ? AND path_exact = ? AND role = 'changed' AND file_count <= 20 AND confirmed = 1 AND session_id <> ?
  ORDER BY completed_at DESC, session_walk_seq DESC LIMIT ${LIMIT}`);
const paths = db.prepare("SELECT path_exact AS path, exact_hash AS hash FROM session_paths WHERE session_id = ? AND role = 'changed'");
const sessions = db.prepare("SELECT id, project_id FROM sessions WHERE voided_at IS NULL AND changed_files_confirmed = 1 AND json_array_length(changed_files_json) <= 20 ORDER BY completed_at DESC LIMIT 40").all();
let same = 0;
let cut = 0;
const took = { old: [], next: [] };
for (const session of sessions) {
  const files = paths.all(session.id);
  const read = (kind, statement, key) => {
    const begun = performance.now();
    const lists = files.map((file) => statement.all(...key(file)).map((row) => row.id));
    took[kind].push(performance.now() - begun);
    return lists;
  };
  const left = read("old", old, (file) => [session.project_id, file.path, session.id]);
  const right = read("next", next, (file) => [file.hash, session.project_id, file.path, session.id]);
  if (left.some((list) => list.length === LIMIT)) cut += 1;
  if (JSON.stringify(left.map((list) => [...list].sort())) === JSON.stringify(right.map((list) => [...list].sort()))) same += 1;
}
console.log(`related work: ${same} of ${sessions.length} Sessions with the same postings (${cut} reach the limit), ${round(median(took.old))} → ${round(median(took.next))} ms`);
db.close();
copy.remove();
