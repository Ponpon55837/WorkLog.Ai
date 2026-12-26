/*
 * Random histories of one database and its backups folder: upgrades that commit, fail or are killed at any statement or
 * file call, edits, a pinned WAL, file swaps, a clock that jumps, backups made, damaged or deleted by a person, another
 * database's backups in the same folder, restores. The four rules are checked after every step against the files alone.
 * node histories.mjs <dist> <first seed> <histories> [--stop-at-first]
 */
import console from "node:console";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { arm, ERRORS, fault } from "./faults.mjs";

const [dist, firstSeed, histories, mode] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const {
  backupDatabase,
  backupDatabaseBeforeMigration,
  backupFromSeparateReader,
  deleteDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  MIGRATION_BACKUP_KEEP: K,
} = await load("backup.js");
const { databaseName } = await load("database-open.js");
const FIXTURE = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));
const RealDate = Date;
let clock = 0;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(RealDate.now() + clock);
    else super(...args);
  }
};

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
/** The whole content, read by SQL alone: no byte of the identity's own reading is used. */
function contentOf(path) {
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
const versionOf = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT max(version) AS v FROM schema_migrations").get().v;
  } finally {
    db.close();
  }
};
const violationsOf = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("PRAGMA foreign_key_check").all().length;
  } finally {
    db.close();
  }
};
const lineage = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT applied_at AS at FROM schema_migrations ORDER BY version LIMIT 1").get().at;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
};

const contentCache = new Map();
function backupContent(path) {
  const key = sha(readFileSync(path));
  if (!contentCache.has(key)) {
    let value;
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const ok = db.prepare("PRAGMA integrity_check").get().integrity_check === "ok";
      value = ok ? contentOf(path) : undefined;
    } catch {
      value = undefined;
    } finally {
      // Windows cannot remove a folder that holds an open file.
      db?.close();
    }
    contentCache.set(key, value);
  }
  return contentCache.get(key);
}

const tally = {
  steps: 0,
  upgrades: 0,
  committed: 0,
  failed: 0,
  killed: 0,
  reused: 0,
  written: 0,
  withdrawn: 0,
  restored: 0,
  refused: 0,
};
const points = new Set();

function history(seed) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const root = mkdtempSync(join(tmpdir(), "bih-"));
  const databasePath = join(root, "wi.sqlite");
  const directory = join(root, "backups");
  mkdirSync(directory);
  const trace = [];
  let readers = [];
  let edits = 0;
  /** What each untouched pre-upgrade backup was made from: the file's own bytes, when the WAL was empty. */
  const madeFrom = new Map();
  const bad = (rule, detail) => {
    throw Object.assign(new Error(`${rule}: ${detail}`), { rule });
  };
  const unpin = () => {
    for (const reader of readers) reader.close();
    readers = [];
  };
  const files = () =>
    new Map(
      readdirSync(directory).map((name) => {
        const path = join(directory, name);
        return [name, statSync(path).isFile() ? sha(readFileSync(path)) : "directory"];
      }),
    );
  const migrationBackups = () =>
    listDatabaseBackups(databasePath, directory)
      .filter((b) => b.kind === "migration")
      .map((b) => b.fileName);
  const own = (name) => {
    try {
      return lineage(join(directory, name)) === "2026-12-02T14:48:41.602Z";
    } catch {
      return false;
    }
  };
  /** This database's own upgrade backups that `quick_check` passes. */
  const healthyOwn = () =>
    migrationBackups().filter((name) => {
      if (!own(name)) return false;
      let db;
      try {
        db = new DatabaseSync(join(directory, name), { readOnly: true });
        return db.prepare("PRAGMA quick_check(1)").get().quick_check === "ok";
      } catch {
        return false;
      } finally {
        db?.close();
      }
    });
  const walEmpty = () => !existsSync(`${databasePath}-wal`) || statSync(`${databasePath}-wal`).size === 0;
  const rawKey = () => (walEmpty() ? sha(readFileSync(databasePath)) : undefined);
  const edit = (sql) => {
    const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false });
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };
  function place(old) {
    unpin();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(databasePath + suffix, { force: true });
    copyFileSync(old, databasePath);
  }
  const olds = [0, 1, 2].map((n) => {
    const path = join(root, `old-${n}.sqlite`);
    copyFileSync(FIXTURE, path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    db.exec(`PRAGMA journal_mode = ${n === 1 ? "WAL" : "DELETE"}; UPDATE projects SET name = 'state-${n}'`);
    if (n > 0)
      db.exec(
        `UPDATE work_events SET session_id = 'ghost-' || rowid WHERE rowid IN (SELECT rowid FROM work_events ORDER BY rowid LIMIT ${n * 2})`,
      );
    db.close();
    return path;
  });
  const foreign = join(root, "other");
  mkdirSync(foreign);
  copyFileSync(FIXTURE, join(foreign, "wi.sqlite"));
  {
    const db = new DatabaseSync(join(foreign, "wi.sqlite"));
    db.exec("UPDATE schema_migrations SET applied_at = '2020-01-01T00:00:00.000Z' WHERE version = 1");
    db.close();
  }
  place(olds[0]);

  function upgrade(kind) {
    if (versionOf(databasePath) > 46) return;
    tally.upgrades += 1;
    const content = contentOf(databasePath);
    const key = rawKey();
    const before = files();
    const listed = migrationBackups();
    const healthyBefore = healthyOwn();
    const copyThere = key !== undefined && listed.find((name) => madeFrom.get(name) === `${key} ${before.get(name)}`);
    const mtimes = new Map([...before.keys()].map((name) => [name, statSync(join(directory, name)).mtimeMs]));
    let error;
    let clean = true;
    if (kind === "kill") {
      const at = rnd() < 0.5 ? 1 + Math.floor(rnd() * 90) : 1 + Math.floor(rnd() * 880);
      const child = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("upgrade-child.mjs", import.meta.url)), dist, databasePath, directory, String(at)],
        { encoding: "utf8" },
      );
      if (child.signal === "SIGKILL") {
        tally.killed += 1;
        points.add(`kill ${at}`);
        error = new Error("killed");
      } else if (!child.stdout.includes('"upgraded"')) error = new Error(child.stdout + child.stderr);
      clean = false;
    } else {
      const db = openDatabaseConnection(databasePath, { busyTimeoutMs: 100 });
      const raise = pick(ERRORS);
      if (kind === "late")
        arm({
          only: (what) => what.startsWith("sql.") && what.includes("CREATE TABLE IF NOT EXISTS sessions"),
          fire: () => {
            throw raise();
          },
        });
      if (kind === "any")
        arm({
          at: rnd() < 0.5 ? 1 + Math.floor(rnd() * 90) : 1 + Math.floor(rnd() * 880),
          fire: () => {
            throw raise();
          },
        });
      try {
        initializeWorkIntelligenceDatabase(db, databasePath, { directory });
      } catch (caught) {
        error = caught;
      }
      if (fault.fired) points.add(`fail ${fault.fired}`);
      if (kind === "any" && fault.fired) clean = false;
      if (kind === "late" && !fault.fired) bad("harness", "the late fault did not fire");
      arm({});
      try {
        db.close();
      } catch {
        // Closed by SQLite's own error.
      }
    }
    const committed = versionOf(databasePath) > 46;
    const after = files();
    // A staging folder is not a backup: the next attempt clears the one a killed attempt left.
    const gone = [...before.keys()].filter((name) => !after.has(name) && before.get(name) !== "directory");
    const changed = [...before].filter(([name, hash]) => after.has(name) && after.get(name) !== hash);
    const fresh = [...after.keys()].filter((name) => !before.has(name) && name.endsWith(".sqlite"));
    if (changed.length > 0) bad("R2", `a backup's bytes changed: ${changed}`);
    if (fresh.length > 1) bad("R2", `${fresh.length} new backups`);
    for (const name of fresh) {
      const copy = backupContent(join(directory, name));
      if (copy !== content) bad("R1", `the new backup ${name} is not the state the upgrade started from`);
      if (statSync(join(directory, name)).size % 4096 !== 0) bad("R1", "the backup is not whole pages");
      if (key !== undefined) madeFrom.set(name, `${key} ${after.get(name)}`);
    }
    const copies = migrationBackups().filter((name) => own(name) && backupContent(join(directory, name)) === content);
    if (committed) {
      tally.committed += 1;
      if (copies.length === 0) bad("R1", "the upgrade committed and no backup holds the state it started from");
      if (clean) {
        const mine = migrationBackups().filter(own);
        const pool = [...new Set([...listed, ...fresh])].filter((name) => after.has(name) || gone.includes(name));
        if (mine.length > K) bad("R3", `${mine.length} backups of this database after a commit`);
        const others = listed.filter((name) => ownBefore.get(name) ?? after.has(name));
        const right = copies.some((used) => {
          const kept = [used, ...others.filter((name) => name !== used).slice(0, K - 1)];
          return mine.length === kept.length && kept.every((name) => mine.includes(name));
        });
        if (!right) bad("R3", `kept ${mine} of ${pool}`);
      }
      const strangers = gone.filter((name) => !listed.includes(name) || !ownBefore.get(name));
      if (strangers.length > 0) bad("R3", `removed ${strangers}, which is not this database's upgrade backup`);
    } else {
      tally.failed += 1;
      if (gone.length > 0) bad("R2", `an upgrade that did not commit removed ${gone}`);
      if (error?.upgrade?.backup === "kept" && copies.length === 0)
        bad("R1", "said to be kept, and no backup holds that state");
      // The attempt's own backup goes again once K others are there, and only then.
      const healthy = healthyOwn().length;
      const withdrawn = kind === "late" && error.upgrade.backup === "none";
      if (withdrawn && (fresh.length > 0 || healthyBefore.length < K))
        bad("R2", `took its backup back with ${healthyBefore.length} others, ${fresh.length} new`);
      const said = /已保留/.test(error?.message)
        ? "kept"
        : /這次沒有多留一份/.test(error?.message)
          ? "none"
          : undefined;
      if (said !== undefined && said !== error.upgrade?.backup)
        bad("R1", `the message and the answer disagree: ${error.message}`);
      if (kind === "late" && healthy > Math.max(healthyBefore.length, K))
        bad("R4", `${healthyBefore.length} healthy backups became ${healthy}`);
      if (withdrawn) tally.withdrawn += 1;
      if (contentOf(databasePath) !== content) bad("harness", "a failed upgrade changed the database");
    }
    if (clean && (kind === "late" || committed)) {
      if (copyThere && fresh.length > 0) bad("R4", `wrote ${fresh} though ${copyThere} is a copy of the same bytes`);
      if (
        copyThere &&
        [...mtimes].some(([name, at]) => after.has(name) && statSync(join(directory, name)).mtimeMs !== at)
      )
        bad("R4", "a reused folder was written");
      if (!copyThere && fresh.length === 0) {
        // Reused on another ground: it must still be this state (the WAL was not empty, or a hidden twin).
        if (copies.length === 0 && (committed || healthyBefore.length < K))
          bad("R1", "nothing was written and no backup holds this state");
      }
      if (fresh.length === 0) tally.reused += copies.length > 0 ? 1 : 0;
      else tally.written += 1;
    }
    trace.push(
      `${kind}: ${committed ? "committed" : (error?.message ?? "").slice(0, 60)} ${fault.fired ?? ""} +${fresh.length} -${gone.length}`,
    );
  }
  let ownBefore = new Map();

  function restore() {
    const all = readdirSync(directory).filter((name) => name.endsWith(".sqlite"));
    if (all.length === 0) return;
    unpin();
    const name = pick(all);
    const source = join(directory, name);
    const intact = backupContent(source);
    const broken = intact === undefined ? 0 : violationsOf(source);
    const twist = pick(["none", "none", "rebuild", "replace", "exchange", "add"]);
    const before = files();
    const stateBefore = contentOf(databasePath);
    // A damaged copy can pass `integrity_check` and still not upgrade (a letter of a column's name), which refuses it.
    let expected = intact !== undefined && upgrades(source);
    let answer;
    const names = intact === undefined ? undefined : projectNames(source);
    try {
      answer = restoreDatabase({
        source,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        backup: { directory },
        initializeStaging: (db) => {
          initializeWorkIntelligenceDatabase(db, ":memory:");
          db.exec("PRAGMA foreign_keys = OFF");
          const ghosts = db
            .prepare(
              "SELECT rowid AS r, session_id AS s FROM work_events WHERE session_id LIKE 'ghost-%' ORDER BY rowid LIMIT 2",
            )
            .all();
          const whole = db
            .prepare(
              "SELECT rowid AS r, session_id AS s FROM work_events WHERE session_id NOT LIKE 'ghost-%' ORDER BY rowid DESC LIMIT 1",
            )
            .get();
          const set = db.prepare("UPDATE work_events SET session_id = ? WHERE rowid = ?");
          if (twist === "rebuild") {
            const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'work_events'").get().sql;
            const extra = db
              .prepare(
                "SELECT sql FROM sqlite_master WHERE tbl_name = 'work_events' AND type IN ('index', 'trigger') AND sql IS NOT NULL",
              )
              .all();
            db.exec("PRAGMA legacy_alter_table = ON");
            db.exec(
              `${sql.replace(/work_events"?/, "work_events_new")}; INSERT INTO work_events_new SELECT * FROM work_events ORDER BY rowid DESC; DROP TABLE work_events; ALTER TABLE work_events_new RENAME TO work_events`,
            );
            for (const { sql: one } of extra) db.exec(one);
          }
          if (twist === "replace" && ghosts.length > 0) {
            set.run(whole.s, ghosts[0].r);
            set.run("ghost-made-here", whole.r);
            expected = false;
          }
          if (twist === "exchange" && ghosts.length > 1) {
            set.run(ghosts[1].s, ghosts[0].r);
            set.run(ghosts[0].s, ghosts[1].r);
            expected = false;
          }
          if (twist === "add") {
            set.run("ghost-made-here", whole.r);
            expected = false;
          }
          db.exec("PRAGMA foreign_keys = ON");
        },
      });
    } catch (error) {
      answer = error;
    }
    const done = !(answer instanceof Error);
    if (done !== expected)
      bad(
        "R5",
        `restore (${twist}, ${broken} violations, intact ${intact !== undefined}) ${done ? "accepted" : `refused: ${answer.code} ${answer.message}`}`,
      );
    if (done) {
      tally.restored += 1;
      if (answer.foreignKeyViolations !== violationsOf(databasePath))
        bad("R5", `reported ${answer.foreignKeyViolations} violations of ${violationsOf(databasePath)}`);
      if (projectNames(databasePath) !== names) bad("R5", "the restored database is not the backup's");
    } else {
      tally.refused += 1;
      if (contentOf(databasePath) !== stateBefore) bad("R5", "a refused restore changed the database");
    }
    const after = files();
    if ([...before].some(([file, hash]) => file.includes("pre-migration") && after.get(file) !== hash))
      bad("R3", "a restore touched an upgrade backup");
    trace.push(`restore ${name} ${twist}: ${done ? "done" : answer.code}`);
  }
  function upgrades(source) {
    const trial = join(root, "trial.sqlite");
    copyFileSync(source, trial);
    const db = new DatabaseSync(trial);
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      return true;
    } catch {
      return false;
    } finally {
      db.close();
      rmSync(trial, { force: true });
    }
  }
  const projectNames = (path) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return JSON.stringify(db.prepare("SELECT id, name FROM projects ORDER BY id").all());
    } finally {
      db.close();
    }
  };

  const actions = {
    commit: () => upgrade("commit"),
    late: () => upgrade("late"),
    any: () => upgrade("any"),
    kill: () => upgrade("kill"),
    edit: () => edit(`UPDATE projects SET name = 'edit-${String((edits += 1)).padStart(4, "0")}'`),
    old: () => place(pick(olds)),
    pin: () => {
      if (versionOf(databasePath) > 46) return;
      // A reader keeps the WAL from being emptied, so the newest state is only there: the main file's bytes stay.
      const db = new DatabaseSync(databasePath);
      db.exec("PRAGMA journal_mode = WAL");
      const reader = new DatabaseSync(databasePath, { readOnly: true });
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM projects").get();
      db.exec(`UPDATE projects SET name = 'edit-${String((edits += 1)).padStart(4, "0")}'`);
      readers.push(reader, db);
    },
    unpin,
    clock: () => {
      clock = Math.floor((rnd() - 0.5) * 4 * 86_400_000);
    },
    manual: () => {
      const db = openDatabaseConnection(databasePath, { readOnly: true });
      try {
        backupDatabase(db, databasePath, { directory });
      } finally {
        db.close();
      }
    },
    remove: () => {
      const names = migrationBackups();
      if (names.length > 0) deleteDatabaseBackup(databasePath, pick(names), { directory });
    },
    damage: () => {
      const names = migrationBackups();
      if (names.length === 0) return;
      const path = join(directory, pick(names));
      const how = pick(["value", "value", "flip", "page", "page", "truncate", "append", "in place"]);
      const bytes = readFileSync(path);
      if (how === "value") {
        // One letter of a stored text: every page stays well formed, so `quick_check` passes.
        const at =
          bytes.indexOf(Buffer.from("Fictional")) >= 0
            ? bytes.indexOf(Buffer.from("Fictional"))
            : bytes.lastIndexOf(Buffer.from("state-"));
        if (at < 0) return;
        bytes[at] ^= 1;
        writeFileSync(path, bytes);
      } else if (how === "flip") {
        bytes[Math.floor(rnd() * (bytes.length - 200)) + 100] ^= 0x40;
        writeFileSync(path, bytes);
      } else if (how === "page") {
        // One whole page: the lineage is mostly still readable, so only `quick_check` tells.
        const page = 1 + Math.floor(rnd() * (Math.floor(bytes.length / 4096) - 1));
        bytes.fill(0xff, page * 4096, (page + 1) * 4096);
        writeFileSync(path, bytes);
      } else if (how === "truncate") truncateSync(path, Math.floor(rnd() * bytes.length));
      else if (how === "append") appendFileSync(path, "x");
      else {
        let db;
        try {
          db = new DatabaseSync(path);
          db.exec("UPDATE projects SET name = 'touched'");
        } catch {
          // Already damaged.
        } finally {
          db?.close();
        }
      }
      trace.push(`damage ${how}`);
    },
    foreign: () => {
      const other = join(foreign, "wi.sqlite");
      const copy = join(foreign, "wi-old.sqlite");
      copyFileSync(other, copy);
      const db = openDatabaseConnection(other);
      try {
        initializeWorkIntelligenceDatabase(db, other, { directory });
      } finally {
        db.close();
      }
      for (const suffix of ["", "-wal", "-shm"]) rmSync(other + suffix, { force: true });
      copyFileSync(copy, other);
    },
    restore,
    // Attempts from several states in a row, none of which commits, then sometimes one that does.
    campaign: () => {
      for (const old of [...olds].sort(() => rnd() - 0.5)) {
        place(old);
        if (rnd() < 0.3) actions.edit();
        // More than K are there only when they were not this build's own failures: killed attempts, an earlier version's.
        if (rnd() < 0.5) backUpOnly();
        else attempt("late");
        if (rnd() < 0.3) actions.damage();
        if (rnd() < 0.5) attempt(pick(["late", "any"]));
      }
      if (rnd() < 0.6) attempt("commit");
    },
    // The data changed and changed back between two attempts: the first one's backup is the one used again.
    "there and back": () => {
      if (versionOf(databasePath) > 46) place(pick(olds));
      const name = projectNames(databasePath);
      attempt("late");
      const first = migrationBackups();
      const db = new DatabaseSync(databasePath);
      const rename = db.prepare("UPDATE projects SET name = ? WHERE id = ?");
      const set = (row) => rename.run(row.name, row.id);
      const rows = JSON.parse(name);
      // Every write is counted in the database, so the state is the same again only with the count put back.
      const { n } = db.prepare("SELECT data_revision AS n FROM change_revisions").get();
      const recount = db.prepare("UPDATE change_revisions SET data_revision = ?");
      try {
        for (const row of rows) set({ ...row, name: `away-${row.id}` });
        if (rnd() < 0.5) attempt("late");
        const between = migrationBackups();
        for (const row of rows) set(row);
        recount.run(n);
        attempt("late");
        const extra = migrationBackups().filter((file) => !between.includes(file));
        if (extra.length > 0) bad("R4", `wrote ${extra} for a state ${first} already holds`);
      } finally {
        db.close();
      }
    },
    // A database with broken references, a backup of it, and a restore.
    "broken and restored": () => {
      place(olds[1 + Math.floor(rnd() * 2)]);
      attempt("late");
      restore();
    },
  };
  /** A backup of the current state, by the backup function alone. */
  const backUpOnly = () => {
    if (versionOf(databasePath) > 46) return;
    backupFromSeparateReader(databasePath, (db) =>
      backupDatabaseBeforeMigration(db, databasePath, 47, { directory }).close(),
    );
    trace.push("backup only");
  };
  const attempt = (kind) => {
    ownBefore = new Map(migrationBackups().map((name) => [name, own(name)]));
    upgrade(kind);
  };
  const deck = [
    "commit",
    "commit",
    "late",
    "late",
    "late",
    "late",
    "late",
    "any",
    "any",
    "kill",
    "edit",
    "edit",
    "old",
    "old",
    "pin",
    "unpin",
    "clock",
    "manual",
    "remove",
    "damage",
    "damage",
    "foreign",
    "foreign",
    "restore",
    "restore",
    "campaign",
    "campaign",
    "broken and restored",
    "broken and restored",
    "there and back",
    "there and back",
    "kill",
    "kill",
    "kill",
  ];
  let action;
  try {
    const length = 6 + Math.floor(rnd() * 8);
    for (let step = 0; step < length; step += 1) {
      action = pick(deck);
      ownBefore = new Map(migrationBackups().map((name) => [name, own(name)]));
      trace.push(`- ${action}`);
      tally.steps += 1;
      actions[action]();
    }
  } catch (error) {
    arm({});
    console.log(
      `SEED ${seed} ${error.rule ?? "CRASH"} ${error.rule ? error.message : error.stack}\n  ${trace.join("\n  ")}`,
    );
    return false;
  } finally {
    unpin();
    clock = 0;
    rmSync(root, { recursive: true, force: true });
  }
  return true;
}

let failures = 0;
let ran = 0;
for (let seed = Number(firstSeed); seed < Number(firstSeed) + Number(histories); seed += 1) {
  ran += 1;
  if (!history(seed)) {
    failures += 1;
    if (mode === "--stop-at-first") break;
  }
}
console.log(JSON.stringify({ histories: ran, failures, distinctPoints: points.size, ...tally }));
