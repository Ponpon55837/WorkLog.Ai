/*
 * Another program writes to the same rollback-journal database while an upgrade runs: it must wait or be refused, and
 * what it committed must survive. node two-processes.mjs <dist> [raw]: with `raw`, the file is also opened and closed
 * by descriptor under the write lock, as hashing the main file with node:fs would.
 */
import console from "node:console";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { spawnSync } from "node:child_process";
import fs, { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { arm } from "./faults.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.ts";
const [dist, raw] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const fixture = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));
for (const journal of ["DELETE", "WAL"]) {
  const root = makeTemporaryDirectory("bi2-");
  const path = join(root, "wi.sqlite");
  copyFileSync(fixture, path);
  const setup = new DatabaseSync(path);
  setup.exec(`PRAGMA journal_mode = ${journal}`);
  setup.close();
  const db = openDatabaseConnection(path);
  let other;
  // The migrations have begun: the write lock is held and the backup is there.
  arm({
    only: (what) => what.includes("CREATE TABLE IF NOT EXISTS sessions"),
    fire: () => {
      if (raw) fs.closeSync(fs.openSync(path, "r"));
      other = spawnSync(
        process.execPath,
        [
          "-e",
          `
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(${JSON.stringify(path)}, { timeout: 0 });
        try { db.exec("UPDATE projects SET name = 'written by the other program'"); console.log("committed"); }
        catch (error) { console.log(error.message); }
        db.close();`,
        ],
        { encoding: "utf8" },
      ).stdout.trim();
    },
  });
  let upgrade = "committed";
  try {
    initializeWorkIntelligenceDatabase(db, path, { directory: join(root, "b") });
  } catch (error) {
    upgrade = `${error.code} ${error.cause?.message}`;
  }
  arm({});
  db.close();
  const after = new DatabaseSync(path, { readOnly: true });
  const names = after
    .prepare("SELECT DISTINCT name FROM projects")
    .all()
    .map((row) => row.name);
  const ok = after.prepare("PRAGMA integrity_check").get().integrity_check;
  after.close();
  const lost = other === "committed" && !names.includes("written by the other program");
  console.log(
    `${journal}: other program: ${other}; upgrade: ${upgrade}; integrity ${ok}; ${lost ? "ITS COMMIT IS LOST" : "nothing lost"}`,
  );
  rmSync(root, { recursive: true, force: true });
}
