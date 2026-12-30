// What a database file says of itself, read by SQL alone: no byte of the identity's own reading is used.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The whole content. */
export function contentOf(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const hash = createHash("sha256");
    const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
    hash.update(JSON.stringify(objects));
    for (const { type, name, sql } of objects) {
      if (type !== "table" || /VIRTUAL/i.test(sql ?? "")) continue;
      for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate())
        hash.update(JSON.stringify(row, (_, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)));
    }
    return hash.digest("hex");
  } finally {
    db.close();
  }
}
export const versionOf = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT max(version) AS v FROM schema_migrations").get().v;
  } finally {
    db.close();
  }
};
export const journalOf = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("PRAGMA journal_mode").get().journal_mode;
  } finally {
    db.close();
  }
};
