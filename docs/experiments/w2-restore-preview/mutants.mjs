// Each mutant is the reference with one decision replaced (RULES in model.mjs).
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readChangeRevisions, inspectDatabaseBackup } from "./product.mjs";
import { compareStates, RULES, sourceKey, STATE_SQL } from "./model.mjs";

const countOf = (db) => db.prepare("SELECT count(*) AS n FROM sessions").get().n;
const withState = (state) => (current, backup) => compareStates(current, backup, STATE_SQL, state);
const withSql = (sql) => (current, backup) => compareStates(current, backup, sql);

/** A merge of two lists ordered by SQLite, stepped by JavaScript's string order. */
function mergeByJavaScriptOrder(current, backup) {
  const rows = (db) => db.prepare(`${STATE_SQL} ORDER BY id`).all();
  const [left, right] = [rows(current), rows(backup)];
  const result = { onlyCurrent: 0, onlyBackup: 0, stateChanged: 0 };
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (j >= right.length || (i < left.length && left[i].id < right[j].id)) {
      result.onlyCurrent += 1;
      i += 1;
    } else if (i >= left.length || right[j].id < left[i].id) {
      result.onlyBackup += 1;
      j += 1;
    } else {
      const [a, b] = [left[i++], right[j++]];
      if (a.verification !== b.verification || a.voided !== b.voided) result.stateChanged += 1;
    }
  }
  return result;
}

const change = (rules) => ({ ...RULES, ...rules });

export const MUTANTS = {
  "the numbers are differences of the two totals": change({
    compare: (current, backup) => {
      const by = countOf(current) - countOf(backup);
      return { ...compareStates(current, backup), onlyCurrent: Math.max(0, by), onlyBackup: Math.max(0, -by) };
    },
  }),
  "only in the current one = completed after the backup's newest": change({
    compare: (current, backup) => {
      const newest = backup.prepare("SELECT max(completed_at) AS at FROM sessions").get().at ?? "";
      const { n } = current.prepare("SELECT count(*) AS n FROM sessions WHERE completed_at > ?").get(newest);
      return { ...compareStates(current, backup), onlyCurrent: n };
    },
  }),
  "a verification change and a void change count as two": change({
    compare: (current, backup) => {
      const verification = withState((row) => row.verification)(current, backup);
      const voided = withState((row) => row.voided)(current, backup);
      return { ...verification, stateChanged: verification.stateChanged + voided.stateChanged };
    },
  }),
  "the void is not compared": change({ compare: withState((row) => row.verification) }),
  "the verification is not compared": change({ compare: withState((row) => row.voided) }),
  "the time of the void is compared": change({
    compare: withSql(STATE_SQL.replace("voided_at IS NOT NULL AS voided", "voided_at AS voided")),
  }),
  "the whole verification is compared, words included": change({
    compare: withSql("SELECT id, verification_json AS verification, voided_at IS NOT NULL AS voided FROM sessions"),
  }),
  "a missing verification equals any (SQL <> with NULL)": change({
    compare: (current, backup) => {
      const sql = "SELECT id, json_extract(verification_json, '$.status') AS v, voided_at IS NOT NULL AS voided FROM sessions";
      const right = new Map(backup.prepare(sql).all().map((row) => [row.id, row]));
      const pairs = current.prepare(sql).all().filter((row) => right.has(row.id));
      const differs = (a, b) => (a.v !== null && b.v !== null && a.v !== b.v) || a.voided !== b.voided;
      return { ...compareStates(current, backup), stateChanged: pairs.filter((a) => differs(a, right.get(a.id))).length };
    },
  }),
  "a verification that is not JSON is read without a guard": change({
    compare: withSql(
      "SELECT id, COALESCE(json_extract(verification_json, '$.status'), 'not_supplied') AS verification, voided_at IS NOT NULL AS voided FROM sessions",
    ),
  }),
  "two ordered lists merged by JavaScript's string order": change({ compare: mergeByJavaScriptOrder }),
  "the current file is read without its WAL": change({
    compare: (_current, backup, _sql, _state, { databasePath }) => {
      const still = new DatabaseSync(`file:${databasePath}?immutable=1`, { readOnly: true });
      try {
        return compareStates(still, backup);
      } finally {
        still.close();
      }
    },
  }),
  "nothing is checked": change({ checkSourceAt: "never", checkCurrentAt: "never" }),
  "the backup is known by its path, size and number of Sessions": change({
    sourceKey: (path) => `${path}:${statSync(path).size}:${inspectDatabaseBackup(path, { integrity: false }).sessions}`,
  }),
  "the backup is known by its own revision": change({
    sourceKey: (path) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return JSON.stringify(readChangeRevisions(db));
      } finally {
        db.close();
      }
    },
  }),
  "the backup's WAL is left out of its hash": change({
    sourceKey: (path) => createHash("sha256").update(readFileSync(path)).digest("hex"),
  }),
  "that a WAL is there counts, though it is empty": change({
    sourceKey: (path) => `${sourceKey(path)}:${statSync(`${path}-wal`, { throwIfNoEntry: false }) !== undefined}`,
  }),
  "the backup is hashed after it is compared": change({ hashFirst: false }),
  "the backup is checked before it is copied": change({ checkSourceAt: "before-copy" }),
  "the current database is known by its number of Sessions": change({ revisionKey: (db) => String(countOf(db)) }),
  "the current database is known by its revision without its id": change({
    revisionKey: (db) => String(readChangeRevisions(db).dataRevision),
  }),
  "an Agent's read counts as a change": change({ revisionKey: (db) => JSON.stringify(readChangeRevisions(db)) }),
  "the current file is known by its bytes": change({
    revisionKey: (db) => createHash("sha256").update(readFileSync(db.location())).digest("hex"),
  }),
  "the current database is checked before the copy is built": change({ checkCurrentAt: "after-copy" }),
  "the current database is checked after it was moved aside": change({ checkCurrentAt: "moved-aside" }),
};
