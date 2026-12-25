// The truth: written from the words of the issue, over whole tables held in memory. It uses no product code, no SQL
// beyond SELECT *, no revision and no hash.
import { DatabaseSync } from "node:sqlite";

function read(path, use) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const sessionsOf = (path) => read(path, (db) => db.prepare("SELECT * FROM sessions").all());

function verificationOf(row) {
  try {
    return String(JSON.parse(row.verification_json)?.status ?? "not_supplied");
  } catch {
    return "not_supplied";
  }
}

export function truthOf(currentPath, backupPath) {
  const current = sessionsOf(currentPath);
  const backup = sessionsOf(backupPath);
  const inBackup = (row) => backup.find((other) => other.id === row.id);
  const changed = (row, other) =>
    verificationOf(row) !== verificationOf(other) || (row.voided_at === null) !== (other.voided_at === null);
  return {
    onlyCurrent: current.filter((row) => !inBackup(row)).length,
    onlyBackup: backup.filter((row) => !current.some((other) => other.id === row.id)).length,
    stateChanged: current.filter((row) => inBackup(row) && changed(row, inBackup(row))).length,
  };
}

/** Everything a person wrote, as text: two equal answers mean the same data. */
export function contentOf(path, tables) {
  return read(path, (db) =>
    JSON.stringify(
      tables.map((table) => [
        table,
        db
          .prepare(`SELECT * FROM ${table}`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    ),
  );
}
