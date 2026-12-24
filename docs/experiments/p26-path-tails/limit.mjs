// D. The limit N of index entries per queried path, exactly at N and at N + 1, on a table of nothing but search_paths.
import { measure } from "./meter.mjs";
import { random } from "./data.mjs";
import { DEFAULT_LIMIT as N, install, readPath } from "./tails.mjs";

const SEARCH_PATHS_SQL = `
  CREATE TABLE search_paths (
    doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, project_id TEXT NOT NULL, path TEXT NOT NULL, basename TEXT NOT NULL,
    weight REAL NOT NULL, doc_date TEXT NOT NULL);
  CREATE INDEX idx_search_paths_doc ON search_paths(doc_type, doc_id);
  CREATE INDEX idx_search_paths_basename ON search_paths(basename, doc_type);`;

/** Per case: the queried path and its rows as [path, how many documents have it]. `size` is N or N + 1. */
const CASES = {
  "one path in every document": (size) => ({ queried: "src/index.ts", files: [["src/index.ts", size]] }),
  "one document per path": (size) => ({
    queried: "dir",
    files: Array.from({ length: size }, (_, index) => [`dir/f${index}.ts`, 1]),
  }),
  "200 paths in 100 documents each": (size) => ({
    queried: "dir",
    files: Array.from({ length: 200 }, (_, index) => [`dir/f${index}.ts`, index === 0 ? size - 199 * 100 : 100]),
  }),
  "three classes, the weakest cut": (size) => ({
    queried: "lib/a",
    files: [
      ["lib/a", 5_000],
      ["x/lib/a", 6_000],
      ["a", 4_000],
      ["lib/a/b.ts", size - 15_000],
    ],
  }),
  "only misses: paths of Sessions, asked for Knowledge": (size) => ({
    queried: "dir",
    types: ["knowledge"],
    files: Array.from({ length: size }, (_, index) => [`dir/f${index}.ts`, 1]),
  }),
};

/** Runs every case at both sizes; returns what is wrong, and hands each measurement to `log`. */
export function limitProblems(db, log = () => {}) {
  const problems = [];
  db.exec(SEARCH_PATHS_SQL);
  install(db, "trigger");
  const insert = db.prepare("INSERT INTO search_paths VALUES ('session', ?, ?, ?, 'x', 1, ?)");
  for (const [name, build] of Object.entries(CASES)) {
    for (const size of [N, N + 1]) {
      const project = `${name} ${size}`;
      const { queried, files, types } = build(size);
      const next = random(size);
      const rows = [];
      db.exec("BEGIN");
      for (const [path, count] of files) {
        for (let index = 0; index < count; index += 1) {
          // 500 days for 20,000 rows, so the cut always falls between rows of one date.
          const date = new Date(Date.UTC(2025, 0, 1 + Math.floor(next() * 500))).toISOString();
          const row = Number(insert.run(`d${rows.length}`, project, path, date).lastInsertRowid);
          rows.push({ row, path, date });
        }
      }
      db.exec("COMMIT");
      const { value, steps, ms } = measure(() => readPath(db, queried, { projects: [project], types }, N));
      const got = new Set(value.rows.map((row) => row.row));
      const wrong = (what) => problems.push(`${name}, ${size} entries: ${what}`);
      if (value.work.truncated !== size > N) wrong(`truncated is ${value.work.truncated}`);
      if (value.work.entries > N) wrong(`${value.work.entries} entries kept`);
      if (types === undefined) {
        if (size === N && got.size !== N) wrong(`${got.size} rows`);
        // The cut class is the last one with rows: what is stronger is whole, and of it the newest are there. Each of
        // its paths costs one entry before the merge starts, so the newest `room - paths` are the ones promised.
        const last = files.at(-1)[0];
        const weakest = files.length === 4 ? rows.filter((row) => row.path === last) : rows;
        const stronger = files.length === 4 ? rows.filter((row) => row.path !== last) : [];
        if (stronger.some((row) => !got.has(row.row))) wrong("a stronger class is not whole");
        const promised = Math.max(0, N - stronger.length - new Set(weakest.map((row) => row.path)).size);
        const newest = weakest.toSorted((a, b) => (a.date === b.date ? b.row - a.row : a.date > b.date ? -1 : 1));
        const lost = newest.slice(0, promised).filter((row) => !got.has(row.row)).length;
        if (lost > 0) wrong(`${lost} of the newest ${promised} rows left out`);
      }
      log({ name, size, truncated: value.work.truncated, kept: got.size, steps, ms: Math.round(ms) });
      db.prepare("DELETE FROM search_paths WHERE project_id = ?").run(project);
    }
  }
  if (db.prepare("SELECT COUNT(*) AS count FROM exp_path_tails").get().count !== 0)
    problems.push("tails left after the last delete");
  return problems;
}
