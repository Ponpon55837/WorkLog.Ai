/*
 * A database past the lock-byte page (1 GiB) through a failed upgrade, its retry and the commit, with time, memory and
 * bytes written. node large-file.mjs <dist> <MiB> [folder]: the padding is a zeroblob table, sparse on disk where the
 * file system allows it. The upgrade keeps it.
 */
import process from "node:process";
import console from "node:console";
import { performance } from "node:perf_hooks";
import { pathToFileURL, URL } from "node:url";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { arm } from "./faults.mjs";
const [dist, mib, folder = tmpdir()] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const root = mkdtempSync(join(folder, "bi-large-"));
const path = join(root, "wi.sqlite");
const directory = join(root, "backups");
mkdirSync(directory);
const io = () =>
  process.platform === "linux"
    ? Object.fromEntries(
        readFileSync("/proc/self/io", "utf8")
          .trim()
          .split("\n")
          .map((l) => l.split(": "))
          .map(([k, v]) => [k, Number(v)]),
      )
    : { rchar: 0, wchar: 0 };
const memory = () => Math.round(process.memoryUsage().rss / 2 ** 20);
try {
  copyFileSync(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url), path);
  const setup = new DatabaseSync(path);
  setup.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; CREATE TABLE padding (x)");
  const pad = setup.prepare("INSERT INTO padding VALUES (zeroblob(?))");
  for (let left = Number(mib); left > 0; left -= 256) pad.run(Math.min(left, 256) * 2 ** 20 - 8192);
  setup.exec("PRAGMA journal_mode = DELETE; PRAGMA journal_mode = WAL");
  setup.close();
  console.log(`file ${statSync(path).size} bytes, node ${process.version}`);
  for (const fails of [true, true, false]) {
    const db = openDatabaseConnection(path);
    arm(
      fails
        ? {
            only: (what) => what.includes("CREATE TABLE IF NOT EXISTS sessions"),
            fire: () => {
              throw new Error("injected");
            },
          }
        : {},
    );
    const before = io();
    const started = performance.now();
    let answer = "committed";
    try {
      initializeWorkIntelligenceDatabase(db, path, { directory });
    } catch (error) {
      answer = `${error.code} (${error.cause?.message ?? error.message})`;
    }
    const ms = Math.round(performance.now() - started);
    const after = io();
    arm({});
    db.close();
    const files = readdirSync(directory).map((name) => {
      const file = join(directory, name);
      return `${name} ${statSync(file).size}${readFileSyncTail(file)}`;
    });
    console.log(
      `${answer}: ${ms} ms, read ${Math.round((after.rchar - before.rchar) / 2 ** 20)} MiB, wrote ${Math.round((after.wchar - before.wchar) / 2 ** 20)} MiB, rss ${memory()} MiB; ${files.join(", ")}`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
function readFileSyncTail(file) {
  return statSync(file).size % 4096 === 149 ? " sealed" : " NOT SEALED";
}
