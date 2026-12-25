// The reference: what the preview reads, what it binds the confirmation to, and where the restore checks that.
// `RULES` holds each decision on its own, so that a mutant replaces one of them (mutants.mjs).
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { readChangeRevisions, storage } from "./product.mjs";

const { openDatabaseConnection, readDatabaseLineageId, LATEST_SCHEMA_VERSION } = storage;
const CHUNK = 1 << 20;

/** σ(s), one row per Session; the product reads a status it cannot parse, or none, as `not_supplied`. */
export const STATE_SQL = `SELECT id,
  COALESCE(CASE WHEN json_valid(verification_json) THEN json_extract(verification_json, '$.status') END, 'not_supplied') AS verification,
  voided_at IS NOT NULL AS voided
  FROM sessions`;

const stateOf = (row) => `${row.verification}|${row.voided}`;

/** The three numbers, from two readers: one pass over each, one map of the current side. */
export function compareStates(current, backup, sql = STATE_SQL, state = stateOf) {
  const left = new Map();
  for (const row of current.prepare(sql).iterate()) left.set(row.id, state(row));
  let onlyBackup = 0;
  let stateChanged = 0;
  for (const row of backup.prepare(sql).iterate()) {
    const seen = left.get(row.id);
    if (seen === undefined) onlyBackup += 1;
    else {
      left.delete(row.id);
      if (seen !== state(row)) stateChanged += 1;
    }
  }
  return { onlyCurrent: left.size, onlyBackup, stateChanged };
}

function feed(hash, path) {
  const file = openSync(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    for (let read = readSync(file, chunk); read > 0; read = readSync(file, chunk)) hash.update(chunk.subarray(0, read));
  } finally {
    closeSync(file);
  }
}

/** key(b): the bytes SQLite reads the backup from. An empty `-wal` holds nothing and is what a read may leave. */
export function sourceKey(path) {
  const hash = createHash("sha256");
  feed(hash, path);
  if (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size) feed(hash.update("-wal"), `${path}-wal`);
  return hash.digest("hex");
}

/** key(c) of an open reader: which database this is and how many project-data writes it has had. */
export const revisionKey = (reader) => {
  const { databaseId, dataRevision } = readChangeRevisions(reader);
  return `${databaseId}:${dataRevision}`;
};

/** key(c) by path, total: a missing or unreadable file has a key too, so the rescue of one is bound like any other. */
export function currentKey(path, read = revisionKey) {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return "absent";
  let reader;
  try {
    reader = openDatabaseConnection(path, { readOnly: true });
    return read(reader);
  } catch {
    return "unreadable";
  } finally {
    reader?.close();
  }
}

const versionOf = (reader) => reader.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version;

/** Why the two cannot be compared, or null. */
function incomparable(current, backup) {
  if (versionOf(current) !== LATEST_SCHEMA_VERSION || versionOf(backup) !== LATEST_SCHEMA_VERSION) return "older-schema";
  const lineage = readDatabaseLineageId(current);
  return lineage !== null && lineage === readDatabaseLineageId(backup) ? null : "different-lineage";
}

export const RULES = {
  compare: compareStates,
  sourceKey,
  revisionKey,
  /** The bytes are hashed before they are compared here, and after they are copied in the restore. */
  hashFirst: true,
  checkSourceAt: "after-copy",
  checkCurrentAt: "under-lock",
};

/**
 * The preview: read-only, one snapshot per side. `during` lets another process in between its two steps.
 * `expected` is for the restore and stays in the main process; the rest is for the person.
 */
export function preview(source, databasePath, rules = RULES, during = () => undefined) {
  let sourceIs = rules.hashFirst ? rules.sourceKey(source) : undefined;
  if (rules.hashFirst) during();
  let backup;
  let current;
  let seen = { status: "not-comparable", reason: "no-current" };
  let currentIs = "absent";
  try {
    backup = openDatabaseConnection(source, { readOnly: true });
    if (statSync(databasePath, { throwIfNoEntry: false })?.isFile()) {
      currentIs = "unreadable";
      seen = { status: "not-comparable", reason: "current-unreadable" };
      try {
        current = openDatabaseConnection(databasePath, { readOnly: true });
        current.exec("BEGIN");
        currentIs = rules.revisionKey(current);
        const reason = incomparable(current, backup);
        seen = reason
          ? { status: "not-comparable", reason }
          : { status: "compared", ...rules.compare(current, backup, undefined, undefined, { databasePath, source }) };
      } catch {
        // The current side stopped being readable: the key read so far still says which file this was.
      }
    }
  } finally {
    current?.close();
    backup?.close();
  }
  if (!rules.hashFirst) {
    during();
    sourceIs = rules.sourceKey(source);
  }
  return { ...seen, expected: { source: sourceIs, current: currentIs } };
}

export class PreviewChanged extends Error {}

/** The checks of the restore, as the points of product.mjs call them. */
export function checks(expected, source, rules = RULES) {
  return (point, name) => {
    if (point === rules.checkSourceAt && rules.sourceKey(source) !== expected.source) throw new PreviewChanged("source");
    if (point === rules.checkCurrentAt && currentKey(name, rules.revisionKey) !== expected.current) {
      throw new PreviewChanged("current");
    }
  };
}
