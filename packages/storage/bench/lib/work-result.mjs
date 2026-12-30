// What a work measurement says about the answer and the data behind it (docs/testing.md, "讀取工作量"): `result`, a
// hash of what a case returned, and `(fixture)`, a hash of the seeded databases. Both are hashes of a normalized text,
// so the same code on the same seed gives the same hash on every run, whatever the temporary directory and the clock.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** An ISO-8601 instant in UTC, the one timestamp format the store writes. */
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

/** Bytes as `canonicalJson` writes them. */
const STORED_BYTES = /@bytes:[0-9a-f]+/g;

/** Hex digits of a hash that is kept: 128 bits, far past any collision among a few hundred values. */
const HASH_LENGTH = 32;

/**
 * The fields that hold a paging cursor or a review token. A client treats it as opaque, and its bytes carry the data revision and the
 * instant of the read (a Knowledge page's cursor has both) and a hash of the filter that includes them, so they follow
 * how many writes and clock reads the run made before. That a cursor is there is kept; its bytes are the cursor
 * tests' (`tests/storage/*cursor*`).
 */
const OPAQUE_TOKEN_KEYS = new Set(["cursor", "nextCursor", "reviewToken"]);

/**
 * JSON with every object's keys sorted, and the values JSON drops or flattens (Map, Set, bytes, bigint, undefined)
 * written out, so two answers that carry the same facts give the same text; a string under one of `opaqueKeys` is
 * written as a token.
 * @param {unknown} value
 * @param {ReadonlySet<string>} [opaqueKeys]
 * @returns {string}
 */
export function canonicalJson(value, opaqueKeys = new Set()) {
  const text = JSON.stringify(value, function replacer(key, item) {
    if (opaqueKeys.has(key) && typeof item === "string") return "@token";
    if (item === undefined) return "@undefined";
    if (typeof item === "bigint") return `@bigint:${item}`;
    if (item instanceof Map) return { "@map": [...item].map(([key, entry]) => [key, entry]) };
    if (item instanceof Set) return { "@set": [...item] };
    if (item instanceof Uint8Array) return `@bytes:${Buffer.from(item).toString("hex")}`;
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const record = /** @type {Record<string, unknown>} */ (item);
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, record[key]]),
      );
    }
    return item;
  });
  return text ?? "@undefined";
}

/**
 * The rank of an instant among `instants`: its place in their order, the same for the same moment however spelled.
 * @param {readonly string[]} instants
 * @returns {(instant: string) => number | undefined}
 */
function rankOf(instants) {
  const order = [...new Set(instants.map((value) => Date.parse(value)))].sort((left, right) => left - right);
  const rank = new Map(order.map((value, index) => [value, index]));
  return (instant) => rank.get(Date.parse(instant));
}

/**
 * Coordinate compression of the instants in `text`: each is replaced by its rank among the distinct instants, sorted.
 * The order of events is kept and their millisecond values (which follow the clock the run started) are not. Sorting
 * is O(k log k) for k distinct instants; the replacement is one pass over the text.
 * @param {string} text
 * @returns {string}
 */
export function compressTimestamps(text) {
  const rank = rankOf(text.match(TIMESTAMP) ?? []);
  return text.replace(TIMESTAMP, (instant) => `<T${rank(instant)}>`);
}

/**
 * Random directories replaced by their placeholders, also as a path is stored to compare it: in lower case. The text is
 * JSON, where the separator of Windows is written twice.
 * @param {string} text
 * @param {ReadonlyArray<readonly [string, string]>} placeholders
 * @returns {string}
 */
function replacePaths(text, placeholders) {
  let replaced = text;
  for (const [directory, placeholder] of placeholders)
    for (const spelling of [directory, directory.toLowerCase()])
      replaced = replaced.replaceAll(JSON.stringify(spelling).slice(1, -1), placeholder);
  return replaced;
}

/**
 * `result`: the hash of what a case returned.
 * @param {unknown} value
 * @param {Array<[string, string]>} [placeholders] random directories and what replaces each
 * @returns {string}
 */
export function resultHash(value, placeholders = []) {
  return createHash("sha256")
    .update(compressTimestamps(replacePaths(canonicalJson(value, OPAQUE_TOKEN_KEYS), placeholders)))
    .digest("hex")
    .slice(0, HASH_LENGTH);
}

/**
 * @param {DatabaseSync} database
 * @returns {Array<{ name: string, sql: string }>}
 */
function tablesOf(database) {
  return /** @type {Array<{ name: string, sql: string }>} */ (
    database
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name",
      )
      .all()
  );
}

/**
 * Every row of a table in a fixed order: primary key for a WITHOUT ROWID table, rowid for the rest.
 * @param {DatabaseSync} database
 * @param {{ name: string, sql: string }} table
 */
function rowsOf(database, table) {
  const order = /WITHOUT\s+ROWID/i.test(table.sql)
    ? database
        .prepare(`SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`)
        .all(table.name)
        .map((column) => `"${/** @type {{ name: string }} */ (column).name}"`)
        .join(", ")
    : "rowid";
  return database.prepare(`SELECT * FROM "${table.name}" ORDER BY ${order}`).iterate();
}

/**
 * Every `*.sqlite` under `directory`, in path order.
 * @param {string} directory
 * @returns {string[]}
 */
export function databaseFiles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sqlite"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

/**
 * Gives the database at `file` an identity that is a function of `name`. A database draws its identity from SQLite's
 * `randomblob` when it is created, which no seed reaches, and the identity goes into what the store hands out (a
 * cursor's database hash, a Knowledge revision's prefix), so two runs of the same seed returned different cursors. The
 * identity is part of the fixture: `fixtureHash` includes it. Set it before anything is read that carries it.
 *
 * The author its rows count their changes under is drawn at creation too, and stays one of this file alone: two files
 * of a fixture are two computers. An older build (WI_BACKUP_BENCH_BUILD_ROOT) has no such column.
 * @param {string} file
 * @param {string} name
 * @returns {void}
 */
export function seedDatabaseId(file, name) {
  const database = new DatabaseSync(file);
  try {
    const digest = createHash("sha256").update(name).digest();
    const id = digest.toString("hex").slice(0, 32);
    database.prepare("UPDATE change_revisions SET database_id = ? WHERE singleton = 1").run(id);
    if (!database.prepare("SELECT 1 FROM pragma_table_info('change_revisions') WHERE name = 'author'").get()) return;
    const author = digest.subarray(0, 8).toString("base64url");
    database.prepare("UPDATE change_revisions SET author = ? WHERE singleton = 1").run(author);
  } finally {
    database.close();
  }
}

/**
 * The hash of each project's name and root that a projection stores, as `canonicalJson` writes bytes: a root lies in a
 * random directory, and its hash shows none to replace.
 * @param {DatabaseSync} database
 * @param {(project: { name: string, rootPath: string }) => Uint8Array} contextHashOf
 * @returns {Map<string, string>}
 */
function storedContexts(database, contextHashOf) {
  const projects = /** @type {Array<{ walk_seq: number, name: string, rootPath: string }>} */ (
    database.prepare("SELECT walk_seq, name, root_path AS rootPath FROM projects").all()
  );
  return new Map(
    projects.map((project) => [
      `@bytes:${Buffer.from(contextHashOf(project)).toString("hex")}`,
      `@context:${project.walk_seq}`,
    ]),
  );
}

/**
 * `(fixture)`: the hash of the content of every `*.sqlite` under `directory`, table by table in a fixed row order,
 * normalized like a result. It says whether two measurements read the same seed: a case's work follows its data, and
 * `result` cannot see a change in rows the case does not return (an unrelated project doubled `recall`'s VM steps with
 * every result unchanged). Two passes over the rows: the first collects the instants, the second hashes. O(rows) plus
 * the sort of the distinct instants.
 * @param {string} directory
 * @param {Array<[string, string]>} placeholders
 * @param {(project: { name: string, rootPath: string }) => Uint8Array} contextHashOf
 * @returns {string}
 */
export function fixtureHash(directory, placeholders, contextHashOf) {
  const files = databaseFiles(directory);
  /** @type {Set<string>} */
  const instants = new Set();
  const visit = (/** @type {(text: string) => void} */ each) => {
    for (const file of files) {
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        const contexts = storedContexts(database, contextHashOf);
        const rowText = (/** @type {unknown} */ row) =>
          replacePaths(canonicalJson(row), placeholders).replace(STORED_BYTES, (bytes) => contexts.get(bytes) ?? bytes);
        each(`@file ${relative(directory, file)}`);
        for (const table of tablesOf(database)) {
          each(`@table ${table.name} ${table.sql}`);
          for (const row of rowsOf(database, table)) each(rowText(row));
        }
      } finally {
        database.close();
      }
    }
  };
  visit((text) => {
    for (const value of text.match(TIMESTAMP) ?? []) instants.add(value);
  });
  const rank = rankOf([...instants]);
  const hash = createHash("sha256");
  visit((text) => hash.update(text.replace(TIMESTAMP, (instant) => `<T${rank(instant)}>`)).update("\n"));
  return hash.digest("hex").slice(0, HASH_LENGTH);
}
