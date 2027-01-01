/*
 * File states an identity could misread, one line each: a hot journal played back, free pages after a rollback, a WAL a
 * reader holds, a file put in place by a sync tool with the same size and time, damaged and missing backups, folders
 * that cannot be written. node file-states.mjs <dist>
 */
import process from "node:process";
import console from "node:console";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { arm } from "./faults.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.ts";
const [dist] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const fixture = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));
const name = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  const value = db.prepare("SELECT name FROM projects ORDER BY id").get().name;
  db.close();
  return value;
};
function attempt(path, directory, fails = true) {
  const db = openDatabaseConnection(path, { busyTimeoutMs: 100 });
  if (fails)
    arm({
      only: (what) => what.includes("CREATE TABLE IF NOT EXISTS sessions"),
      fire: () => {
        throw new Error("injected");
      },
    });
  try {
    initializeWorkIntelligenceDatabase(db, path, { directory });
    return "committed";
  } catch (error) {
    return error.code;
  } finally {
    arm({});
    db.close();
  }
}
const list = (directory) =>
  existsSync(directory)
    ? readdirSync(directory)
        .filter((file) => file.endsWith(".sqlite"))
        .sort()
    : [];
function scene(title, run) {
  const root = makeTemporaryDirectory("bis-");
  const path = join(root, "wi.sqlite");
  const directory = join(root, "backups");
  copyFileSync(fixture, path);
  try {
    console.log(`${title}: ${run({ root, path, directory })}`);
  } catch (error) {
    console.log(`${title}: CRASH ${error.stack.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const twice = ({ path, directory }, between = () => {}) => {
  const first = attempt(path, directory);
  const one = list(directory);
  between(one.map((file) => join(directory, file)));
  const second = attempt(path, directory);
  const two = list(directory);
  return `${first}, ${second}; backups ${one.length} then ${two.length} (${two
    .map((file) => {
      try {
        return name(join(directory, file));
      } catch (error) {
        return `unreadable: ${error.message}`;
      }
    })
    .join(" | ")})`;
};
const journal = (path, mode) => {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = ${mode}`);
  db.close();
};

scene("nothing changed, WAL", (s) => {
  journal(s.path, "WAL");
  return twice(s);
});
scene("nothing changed, DELETE", (s) => {
  journal(s.path, "DELETE");
  return twice(s);
});
scene("hot journal of a killed writer, played back between the attempts", (s) => {
  journal(s.path, "DELETE");
  return twice(s, () => {
    spawnSync(process.execPath, [
      "-e",
      `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(s.path)}); db.exec("PRAGMA cache_size = 2; BEGIN; UPDATE projects SET name = 'lost'; UPDATE sessions SET summary = summary || hex(randomblob(9000))"); process.kill(process.pid, "SIGKILL");`,
    ]);
    const hot = existsSync(`${s.path}-journal`) && statSync(`${s.path}-journal`).size;
    const db = new DatabaseSync(s.path);
    db.prepare("SELECT count(*) FROM projects").get();
    db.close();
    console.log(`  (hot journal ${hot} bytes; after playback: ${name(s.path)})`);
  });
});
for (const mode of ["DELETE", "WAL"])
  scene(`free pages in the file, ${mode}`, (s) => {
    const db = new DatabaseSync(s.path);
    db.exec(
      `PRAGMA journal_mode = ${mode}; CREATE TABLE filler (x); INSERT INTO filler WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300) SELECT randomblob(4000) FROM n; DROP TABLE filler`,
    );
    db.close();
    return twice(s);
  });
scene("a reader holds the WAL and the newest write is only there", (s) => {
  journal(s.path, "WAL");
  const db = new DatabaseSync(s.path);
  const reader = new DatabaseSync(s.path, { readOnly: true });
  reader.exec("BEGIN");
  reader.prepare("SELECT count(*) FROM projects").get();
  db.exec("UPDATE projects SET name = 'one'");
  const answer = twice(s, () => db.exec("UPDATE projects SET name = 'two'"));
  reader.close();
  db.close();
  return answer;
});
scene("another file put at the name, same size and time", (s) => {
  journal(s.path, "DELETE");
  const other = join(s.root, "other.sqlite");
  copyFileSync(s.path, other);
  const db = new DatabaseSync(other);
  db.exec("UPDATE projects SET name = 'Another alpha!!'");
  db.close();
  const { atime, mtime } = statSync(s.path);
  return twice(s, () => {
    copyFileSync(other, s.path);
    utimesSync(s.path, atime, mtime);
  });
});
scene("backup cut short", (s) => twice(s, ([file]) => truncateSync(file, 500_000)));
scene("backup cut short by its last page only", (s) =>
  twice(s, ([file]) => truncateSync(file, statSync(file).size - 4096)),
);
scene("backup emptied", (s) => twice(s, ([file]) => truncateSync(file, 0)));
scene("one letter of a stored text changed", (s) =>
  twice(s, ([file]) => {
    const bytes = readFileSync(file);
    bytes[bytes.lastIndexOf("Synthetic alpha")] ^= 1;
    writeFileSync(file, bytes);
  }),
);
scene("backup deleted", (s) => twice(s, ([file]) => unlinkSync(file)));
scene("backup replaced by a link to itself elsewhere", (s) =>
  twice(s, ([file]) => {
    copyFileSync(file, join(s.root, "moved"));
    unlinkSync(file);
    symlinkSync(join(s.root, "moved"), file);
  }),
);
scene("backup made older by its name's clock", (s) =>
  twice(s, ([file]) => {
    copyFileSync(file, file.replace(/v47-\d{8}/, "v47-20990101"));
    unlinkSync(file);
  }),
);
scene("backups folder is a file", (s) => {
  writeFileSync(s.directory, "");
  return `${attempt(s.path, s.directory, false)}; project ${name(s.path)}`;
});
scene("backups folder cannot be written, a copy is there (needs a user other than root)", (s) => {
  if (process.getuid?.() === 0) {
    chmodSync(s.root, 0o755);
    process.setegid(65534);
    process.seteuid(0);
  }
  const first = attempt(s.path, s.directory);
  chmodSync(s.directory, 0o500);
  const second = attempt(s.path, s.directory, false);
  chmodSync(s.directory, 0o700);
  return `${first}, then ${second}; backups ${list(s.directory).length}`;
});
mkdirSync(join(tmpdir()), { recursive: true });
