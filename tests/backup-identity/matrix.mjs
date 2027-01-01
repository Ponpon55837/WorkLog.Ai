/*
 * The fault matrix of an upgrade that keeps a backup (#676, item 9): every step it takes, each SQL text and file call,
 *   × the way it ends there: an error (the five of faults.mjs in turn) or a killed process
 *   × the journal: rollback, WAL, or a WAL a reader keeps from being emptied
 *   × the backups folder: empty, one of this state, or of other states: as many of this upgrade as are kept, or more
 *     backups than are kept, of this upgrade and of earlier ones.
 * An attempt that did not commit removes no backup, changes no byte of one, and leaves the data as it was. One that did
 * has a backup of the state it started from.
 * node matrix.mjs <dist> [<k>/<n>] [<file histories.mjs --covered wrote>]: share k of n, without the ones in the file.
 */
import console from "node:console";
import process from "node:process";
import { spawn } from "node:child_process";
import { cpSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { contentOf, sha, versionOf } from "./facts.mjs";
import { arm, ERRORS, fault } from "./faults.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.ts";

const [dist, share = "0/1", coveredFile] = process.argv.slice(2);
const [k, n] = share.split("/").map(Number);
const covered = new Set(coveredFile ? JSON.parse(readFileSync(coveredFile, "utf8")) : []);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const { backupDatabaseBeforeMigration, backupFromSeparateReader } = await load("backup.js");
const FIXTURE = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));
const CHILD = fileURLToPath(new URL("upgrade-child.mjs", import.meta.url));
const JOURNALS = ["delete", "wal", "pinned"];
/** The schema version each backup of another state was made for. */
const OTHERS = { kept: [47, 47], more: [40, 44, 47] };
const FOLDERS = ["empty", "same", "kept", "more"];

const work = makeTemporaryDirectory("bim-");
const rename = (path, name, journal = "delete") => {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = ${journal}; UPDATE projects SET name = '${name}'`);
  db.close();
};

/** A database in one journal mode with one backups folder, as every case of it starts. */
function template(journal, folder) {
  const root = join(work, `${journal}-${folder}`);
  const [databasePath, directory] = [join(root, "wi.sqlite"), join(root, "backups")];
  mkdirSync(directory, { recursive: true });
  copyFileSync(FIXTURE, databasePath);
  const backUp = (version) =>
    backupFromSeparateReader(databasePath, (db) =>
      backupDatabaseBeforeMigration(db, databasePath, version, { directory }).close(),
    );
  const mode = journal === "delete" ? "delete" : "wal";
  for (const [index, version] of (OTHERS[folder] ?? []).entries()) {
    rename(databasePath, `state ${index} before`);
    backUp(version);
  }
  rename(databasePath, "state", mode);
  if (folder === "same" && journal !== "pinned") backUp(47);
  return root;
}

/** One case: a copy of the template, held open where the WAL is to stay. */
function open(journal, folder, root) {
  const at = makeTemporaryDirectory("case-", work);
  cpSync(root, at, { recursive: true });
  const [databasePath, directory] = [join(at, "wi.sqlite"), join(at, "backups")];
  const held = [];
  if (journal === "pinned") {
    const db = new DatabaseSync(databasePath);
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM projects").get();
    db.exec("UPDATE projects SET name = 'only in the WAL'");
    held.push(reader, db);
    // Its backup holds what only the WAL says.
    if (folder === "same") {
      backupFromSeparateReader(databasePath, (source) =>
        backupDatabaseBeforeMigration(source, databasePath, 47, { directory }).close(),
      );
    }
  }
  return { at, databasePath, directory, release: () => held.splice(0).forEach((db) => db.close()) };
}

const filesOf = (directory) =>
  new Map(
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      return statSync(path).isFile() ? [[name, sha(readFileSync(path))]] : [];
    }),
  );

function fail(databasePath, directory, at) {
  const db = openDatabaseConnection(databasePath, { busyTimeoutMs: 100 });
  let error;
  arm({
    at,
    fire:
      at > 0 &&
      (() => {
        throw ERRORS[at % ERRORS.length]();
      }),
  });
  try {
    initializeWorkIntelligenceDatabase(db, databasePath, { directory });
  } catch (caught) {
    error = caught;
  }
  const steps = fault.count;
  arm({});
  try {
    db.close();
  } catch {
    // Closed by the error itself.
  }
  return { steps, error };
}

const kill = (databasePath, directory, at) =>
  new Promise((settle) => {
    const child = spawn(process.execPath, [CHILD, dist, databasePath, directory, String(at)], { stdio: "ignore" });
    child.on("exit", (_code, signal) => settle({ killed: signal === "SIGKILL" }));
  });

const tally = { cases: 0, uncommitted: 0, committed: 0, alreadyCovered: 0, bad: 0 };
const steps = {};

async function check(journal, folder, root, way, at) {
  const { at: place, databasePath, directory, release } = open(journal, folder, root);
  const bad = [];
  try {
    const [content, before] = [contentOf(databasePath), filesOf(directory)];
    const { error } = way === "kill" ? await kill(databasePath, directory, at) : fail(databasePath, directory, at);
    const committed = versionOf(databasePath) > 46;
    const after = filesOf(directory);
    const copies = () => [...after.keys()].filter((name) => contentOf(join(directory, name)) === content);
    tally.cases += 1;
    tally[committed ? "committed" : "uncommitted"] += 1;
    if (committed) {
      if (copies().length === 0) bad.push("committed, and no backup holds the state it started from");
    } else {
      const lost = [...before].filter(([name, bytes]) => after.get(name) !== bytes).map(([name]) => name);
      if (lost.length > 0) bad.push(`did not commit, and removed or changed ${lost}`);
      if (contentOf(databasePath) !== content) bad.push("did not commit, and changed the data");
      if (error?.upgrade?.backup === "kept" && copies().length === 0) bad.push("said to be kept, and no backup is");
    }
  } catch (error) {
    bad.push(String(error.stack));
  } finally {
    release();
    rmSync(place, { recursive: true, force: true });
  }
  if (bad.length > 0) {
    tally.bad += 1;
    console.log(`BAD ${way} | ${at} | ${journal} | ${folder}: ${bad.join("; ")}`);
  }
}

try {
  let index = 0;
  for (const journal of JOURNALS) {
    for (const folder of FOLDERS) {
      const root = template(journal, folder);
      const whole = open(journal, folder, root);
      const { steps: count, error } = fail(whole.databasePath, whole.directory, 0);
      whole.release();
      if (error) throw error;
      steps[`${journal}, ${folder}`] = count;
      for (let at = 1; at <= count; at += 1) {
        for (const way of ["fail", "kill"]) {
          if (covered.has([way, at, journal, folder].join(" | "))) {
            if (k === 0) tally.alreadyCovered += 1;
            continue;
          }
          if (index++ % n === k) await check(journal, folder, root, way, at);
        }
      }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(JSON.stringify({ share, ...tally, steps }));
process.exitCode = tally.bad === 0 ? 0 : 1;
