// The other process of the WAL size-limit scenarios (#672): it keeps a connection to the database open and, when told,
// holds a read snapshot. It only reads, so it never rewinds the WAL and its own settings do not matter.
import { DatabaseSync } from "node:sqlite";
import process from "node:process";

let database;

process.on("message", (message) => {
  try {
    if (message.op === "open") {
      database = new DatabaseSync(message.path, { readOnly: true });
      database.exec("PRAGMA busy_timeout = 5000");
      database.prepare("SELECT count(*) AS n FROM sqlite_master").get();
    } else if (message.op === "read") {
      database.prepare("SELECT count(*) AS n FROM sessions").get();
    } else if (message.op === "hold") {
      database.exec("BEGIN");
      database.prepare("SELECT count(*) AS n FROM sessions").get();
    } else if (message.op === "release") {
      database.exec("COMMIT");
    } else if (message.op === "close") {
      database.close();
    }
    process.send({ id: message.id, ok: true });
  } catch (error) {
    process.send({ id: message.id, error: String(error?.message ?? error) });
  }
});
