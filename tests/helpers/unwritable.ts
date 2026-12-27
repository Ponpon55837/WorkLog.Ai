import type { DatabaseSync } from "node:sqlite";
import { whileWriteLocked } from "./write-lock.js";

/** From now on every transaction of `db` that wrote a row fails at its commit, as on a full disk; returns the way back. */
export function fillDisk(db: DatabaseSync): () => void {
  const exec = db.exec.bind(db);
  const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  let before = 0;
  db.exec = (sql) => {
    if (sql === "COMMIT" && changes() !== before) {
      throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    }
    exec(sql);
    if (sql.startsWith("BEGIN")) before = changes();
  };
  return () => {
    db.exec = exec;
  };
}

function onFullDisk<T>(db: DatabaseSync, call: () => T): T {
  const free = fillDisk(db);
  try {
    return call();
  } finally {
    free();
  }
}

function readOnly<T>(db: DatabaseSync, call: () => T): T {
  db.exec("PRAGMA query_only = ON");
  try {
    return call();
  } finally {
    db.exec("PRAGMA query_only = OFF");
  }
}

/** Another process holds the lock for the whole call, which waits for it only a moment. */
function locked<T>(db: DatabaseSync, call: () => T): T {
  db.exec("PRAGMA busy_timeout = 50");
  try {
    return whileWriteLocked(db, call);
  } finally {
    db.exec("PRAGMA busy_timeout = 5000");
  }
}

/** The ways a database cannot be written now, each around one call. */
export const UNWRITABLE = { busy: locked, read_only: readOnly, disk_full: onFullDisk } as const;
export type Unwritable = keyof typeof UNWRITABLE;
