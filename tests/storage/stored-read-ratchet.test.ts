import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ratchetProblems,
  scanStoredReads,
  storageSources,
  type ReadAllowlist,
  type ReadCounts,
  type ReadKind,
} from "../helpers/stored-read-scan.js";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const allowlist = JSON.parse(
  readFileSync(new URL("./fixtures/stored-read-allowlist.json", import.meta.url), "utf8"),
) as Record<ReadKind, ReadAllowlist>;
const sources = storageSources(repositoryRoot);
const found = scanStoredReads(sources);

/*
 * The allowlist is keyed by file and function. After a file moves or splits, its entries show as a fall under the old
 * path and a rise under the new one with the same function name and count: move each entry to the new path, reason and
 * all. A rise with no matching fall is a new read.
 */
/** Not readers: one-time migration SQL, the index's definitions, and the projection that writes the index. */
const NOT_READERS: Record<ReadKind, RegExp | undefined> = {
  parse: undefined,
  sql: /\/schema-migrations\.ts$/,
  searchPaths: /\/(schema-migrations|database-schema)\.ts$|\/projector\//,
};
/**
 * Inside `projector/`, stored JSON is read in these functions only: each projection reads what it derives from, the
 * projector its own queue of owed work.
 */
const PROJECTOR_PARSERS = [
  "packages/storage/src/projector/graph-file-counts.ts namesRead",
  "packages/storage/src/projector/knowledge-applies.ts storedEntries",
  "packages/storage/src/projector/knowledge-page-state.ts derivePage",
  "packages/storage/src/projector/knowledge-page-state.ts needsSourceCheck",
  "packages/storage/src/projector/knowledge-page-state.ts passedSessions",
  "packages/storage/src/projector/knowledge-waiting.ts store",
  "packages/storage/src/projector/knowledge-waiting.ts store.valueOf",
  "packages/storage/src/projector/row-difference.ts projectionValue",
  "packages/storage/src/projector/session-paths.ts readList",
];

function readers(kind: ReadKind): ReadCounts {
  return Object.fromEntries(Object.entries(found[kind]).filter(([file]) => !NOT_READERS[kind]?.test(file)));
}

function probe(text: string) {
  const file = "packages/storage/src/zz-probe.ts";
  const scanned = scanStoredReads([...sources, { file, text }]);
  return { parse: scanned.parse[file], sql: scanned.sql[file], searchPaths: scanned.searchPaths[file] };
}

describe("stored JSON and search_paths read ratchets", () => {
  it.each(["parse", "sql", "searchPaths"] as const)(
    "allows no new %s read in packages/storage/src, and no stale allowance",
    (kind) => {
      expect(ratchetProblems(kind, readers(kind), allowlist[kind])).toEqual([]);
    },
  );

  it("reads stored JSON in projector/ only through the projection's parsers", () => {
    const inProjector = (["parse", "sql"] as const).flatMap((kind) =>
      Object.entries(found[kind])
        .filter(([file]) => file.includes("/projector/"))
        .flatMap(([file, functions]) => Object.keys(functions).map((name) => `${file} ${name}`)),
    );
    expect(inProjector.sort()).toEqual(PROJECTOR_PARSERS);
  });

  it("scans a set that is not empty", () => {
    expect(sources.length).toBeGreaterThan(0);
    for (const kind of ["parse", "sql"] as const) expect(Object.keys(readers(kind)).length, kind).toBeGreaterThan(0);
    // The writer of the index, so that the scan is shown to work even when no reader of `search_paths` is left.
    expect(found.searchPaths["packages/storage/src/projector/search.ts"]).toBeDefined();
  });

  it("gives every allowance a reason", () => {
    for (const byFile of Object.values(allowlist))
      for (const [file, functions] of Object.entries(byFile))
        for (const [name, entry] of Object.entries(functions))
          expect(entry.reason.trim().length, `${file} ${name}`).toBeGreaterThan(10);
  });

  it.each([
    ["JSON.parse", "function a(row: any) { return JSON.parse(row.tags_json); }", { parse: { a: 1 } }],
    ["a shared reader", "function a(row: any) { return readChangedFiles(row.files).files; }", { parse: { a: 1 } }],
    ["a cell", "const a = (row: any) => decode(CELLS.knowledge.tags_json, row.tags_json);", { parse: { a: 1 } }],
    ["the fields of a record", 'const a = (row: any) => readFields("sessions", row, ["x"]);', { parse: { a: 1 } }],
    ["an expression of a cell", "const a = (c: string) => storedCountSql(c, CELL);", { sql: { a: 1 } }],
    [
      "a new helper and its caller",
      "function parseTags(v: string) { return JSON.parse(v); }\nconst b = (row: any) => parseTags(row.tags_json);",
      { parse: { parseTags: 1, b: 1 } },
    ],
    ["a method", "class K { read(v: string) { return JSON.parse(v); } }", { parse: { "K.read": 1 } }],
    ["json_each of a column", 'const SQL = "FROM json_each(s.changed_files_json)";', { sql: { SQL: 1 } }],
    ["an operator", "const a = () => `SELECT s.verification_json ->> '$.status'`;", { sql: { a: 1 } }],
    ["a substituted input", "const a = (c: string) => `FROM json_each(${c})`;", { sql: { a: 1 } }],
    [
      "search_paths by name and by index",
      'function a(db: any) { db.prepare("FROM search_paths"); throughIndex("idx_search_paths_basename", "sp"); }',
      { searchPaths: { a: 2 } },
    ],
    ["a bound list", "const SQL = \"IN (SELECT value FROM json_each(?)) AND json_extract(@list, '$[0]')\";", {}],
    ["prose", 'const a = () => "before -> after"; // JSON.parse(x) json_each(y)', {}],
  ])("counts %s", (_name, text, expected) => {
    const nothing = { parse: undefined, sql: undefined, searchPaths: undefined };
    expect(probe(text)).toEqual({ ...nothing, ...expected });
  });

  it("reports a rise and a fall", () => {
    const allowed = { f: { a: { count: 1, reason: "a reason long enough" } } };
    expect(ratchetProblems("parse", { f: { a: 2 } }, allowed)).toEqual(["f a: parse rose from 1 to 2"]);
    expect(ratchetProblems("parse", {}, allowed)).toEqual(["f a: parse fell from 1 to 0; lower the allowlist"]);
  });
});
