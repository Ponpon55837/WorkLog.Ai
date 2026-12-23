import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "../../../packages/storage/dist/applies-to-match.js"; // not a package export

// node raw-vs-distinct.mjs     needs `pnpm build`
// n(e) = |listed paths ∪ both ends of renames| is a count after normalizing; "json_each ... LIMIT K + 1 on each list"
// is a count before. This stores the extreme lists through the product, then compares what each definition reads and
// decides. Costs are counts: JSON bytes parsed and items visited.
const K = 800;
const PATH_CHARS = 1_000; // the request schema's limit on one path
const ESCAPED = 6; // \u0001: the most bytes JSON.stringify makes of one character
/** Any two lists of at most K distinct paths, none listed twice, fit: K strings, and K changes of one path each. */
const BYTES = 2 * K * (ESCAPED * PATH_CHARS + 3) + K * 64;
const CALL = 200;

const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const exact = (stored) => stored.replaceAll("\\", "/").replace(/\/{2,}/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/$/, "");
const renamed = (index) => ({ path: `new-${index}`, status: "renamed", previousPath: `old-${index}` });
/** On POSIX a backslash is part of a file name, and the product turns it into "/" after resolving the path. */
const respelled = (index) => `a${"\\".repeat(index)}/b`;
const long = (index) => many(4, () => `${"\u6e2c".repeat(190)}`).join("/") + `-${index}`;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "raw-vs-distinct-"));
const root = path.join(directory, "project");
fs.mkdirSync(root);
const stores = [];
const open = (name) => {
  const store = new WorkIntelligenceStore(path.join(directory, name));
  stores.push(store);
  return store;
};
let wrong = 0;
const check = (holds, text) => {
  if (!holds) wrong += 1;
  console.log(`${holds ? "ok   " : "WRONG"} ${text}`);
};

try {
  const store = open("main.db");
  store.updateProject(store.addProject("Synthetic", root).id, { status: "tracked" });
  const finalize = (key, input) =>
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: "Synthetic.",
      completedAt: "2030-01-01T00:00:00.000Z",
      verification: { status: "passed" },
      ...input,
    }).session.id;
  const merge = (sessionId, changedFiles) =>
    store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "merge" });
  const fullCall = (path_) => ({
    changedFiles: many(CALL, (index) => path_(index)),
    changedFilesProvenance: many(CALL, (index) => ({ path: path_(index + CALL), sources: ["agent"] })),
  });
  const read = (from, id) =>
    from.db.prepare("SELECT changed_files_json AS files, changed_file_changes_json AS changes FROM sessions WHERE id = ?").get(id);

  const cases = [];
  const add = (name, origin, value) => cases.push({ name, origin, ...value });

  add(
    "one full call",
    "finalize",
    read(store, finalize("full", { ...fullCall((index) => `f-${index}`), changedFileChanges: many(CALL, renamed) })),
  );
  const longNames = finalize("long", {
    ...fullCall(long),
    changedFileChanges: many(CALL, (index) => ({ path: long(index + 2 * CALL), status: "renamed", previousPath: long(index + 3 * CALL) })),
  });
  add("one full call, long names", "finalize", read(store, longNames));
  if (path.sep === "/") {
    const spellings = finalize("spellings", { changedFiles: many(CALL, respelled) });
    for (let from = CALL; from < 5 * CALL; from += CALL) merge(spellings, many(CALL, (index) => respelled(from + index)));
    add("1,000 spellings of one file", "merge, POSIX", read(store, spellings));
  }
  const grown = finalize("grown", { changedFiles: many(CALL, (index) => `g-${index}`) });
  for (let from = CALL; from < 5 * CALL; from += CALL) merge(grown, many(CALL, (index) => `g-${from + index}`));
  add("1,000 different files", "merge", read(store, grown));

  // Every write path drops an exact repeat, so repeats reach the column only through an import (or a hand edit).
  const repeated = finalize("repeated", { changedFiles: many(CALL, () => "a/b") });
  check(JSON.parse(read(store, repeated).files).length === 1, "a write stores 200 equal entries once");
  const bundle = JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" })));
  bundle.tables.sessions.find((row) => row.id === repeated).changed_files_json = JSON.stringify(many(100_000, () => "a/b"));
  const other = open("imported.db");
  other.importProjectData({ bundle, remap: [] });
  add("100,000 repeats of one file", "import only", read(other, repeated));

  const db = new DatabaseSync(":memory:");
  const visit = (json, take) => {
    let items = 0;
    for (const { value } of db.prepare("SELECT value FROM json_each(?)").iterate(json)) {
      items += 1;
      if (take(value, items) === false) break;
    }
    return items;
  };
  const endsOf = (change) => [change.path, change.previousPath].filter((end) => typeof end === "string");

  console.log(`\nK = ${K}; over = left out and marked incomplete`);
  const rows = [];
  for (const { name, origin, files, changes } of cases) {
    const listed = JSON.parse(files);
    const ends = JSON.parse(changes).flatMap(endsOf);
    const n = new Set([...listed, ...ends].map(exact)).size;
    const bytes = Buffer.byteLength(files) + Buffer.byteLength(changes);

    // Raw, each list on its own: at most K + 1 items of each.
    const rawVisited = [files, changes].map((json) => visit(json, (_, items) => items <= K));
    // Distinct: stops at the (K + 1)th different path.
    const seen = new Set();
    const addPath = (value) => {
      if (exact(value) !== "") seen.add(exact(value));
      return seen.size <= K;
    };
    const distinctVisited =
      visit(files, addPath) + visit(changes, (value) => endsOf(JSON.parse(value)).every((end) => addPath(end)));
    rows.push({
      name,
      origin,
      n,
      "listed + ends": `${listed.length} + ${ends.length}`,
      bytes,
      "raw: visited": rawVisited[0] + rawVisited[1],
      "distinct: visited": distinctVisited,
      truth: n > K ? "over" : "fits",
      "raw each": rawVisited.some((items) => items > K) ? "over" : "fits",
      "raw sum": listed.length + ends.length > K ? "over" : "fits",
      "bytes, today's bound": Buffer.byteLength(files) > MAX_STORED_CHANGED_FILES_JSON_BYTES ? "over" : "fits",
      "bytes, then distinct": bytes > BYTES || seen.size > K ? "over" : "fits",
    });
  }
  for (const row of rows) {
    console.log(`${row.name} (${row.origin})`);
    for (const [key, value] of Object.entries(row).slice(2)) console.log(`    ${key.padEnd(22)} ${value}`);
  }

  console.log("");
  const row = (name) => rows.find((candidate) => candidate.name.startsWith(name));
  check(row("one full call")["raw sum"] === "over" && row("one full call").truth === "fits", "raw sum refuses one legal call");
  check(rows[1]["bytes, today's bound"] === "over" && rows[1].truth === "fits", "today's read bound refuses one legal call");
  check(!row("1,000 spellings") || row("1,000 spellings")["raw each"] === "over", "raw each refuses a legal merge on POSIX");
  check(row("100,000")["raw each"] === "over" && row("100,000").n === 1, "raw each refuses one imported file repeated");
  check(rows.every((each) => each["bytes, then distinct"] === each.truth), "bytes, then distinct agrees with n(e) every time");
  check(rows.every((each) => each["distinct: visited"] <= each.bytes / 2), "items visited <= bytes / 2, so bytes bound both");

  // Why LIMIT is no bound on parsing: an error after the last wanted item is still found.
  const tail = `[${many(100_000, () => '"a"').join(",")}, oops`;
  let parsedAll = false;
  try {
    db.prepare("SELECT value FROM json_each(?) LIMIT 1").all(tail);
  } catch (error) {
    parsedAll = /malformed JSON/.test(error.message);
  }
  check(parsedAll, "json_each ... LIMIT 1 reports an error 100,000 items later: the whole text is parsed first");
  db.close();
} finally {
  for (const store of stores) store.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
process.exitCode = wrong > 0 ? 1 : 0;
