/*
 * A database whose old rows break a foreign key, upgraded in place or restored with them still there, is then used: a
 * capture, pages, details, search, report, export, import elsewhere, a second restore, deletion of every Session and
 * project, reopen. One orphan per foreign key of the fixture; each answer is compared with the same run without one.
 * node still-usable.mjs <storage dist> [shard/shards]
 */
import console from "node:console";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.ts";
const [dist, shard = "0/1"] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { WorkIntelligenceStore } = await load("store.js");
const { restoreDatabase } = await load("backup.js");
const { databaseName } = await load("database-open.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const fixture = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));

function run(change) {
  const root = makeTemporaryDirectory("biu-");
  const answers = {};
  const violations = [];
  const at = (name, action) => {
    try {
      const value = action();
      answers[name] = value === undefined ? "ok" : typeof value === "string" ? value : (value.outcome ?? "ok");
    } catch (error) {
      answers[name] = `THROWS ${error.code ?? error.name}: ${String(error.message).split("\n")[0].slice(0, 90)}`;
    }
  };
  try {
    const old = join(root, "old.sqlite");
    copyFileSync(fixture, old);
    const db = new DatabaseSync(old, { enableForeignKeyConstraints: false });
    if (change) change(db);
    db.exec("PRAGMA journal_mode = DELETE");
    db.close();
    const path = join(root, "live.sqlite");
    const backup = { directory: join(root, "backups") };
    const restoreTo = (source, target) => {
      const result = restoreDatabase({
        source,
        databasePath: target,
        upgradeAllowedAt: databaseName(target),
        backup,
        initializeStaging: (staging) => initializeWorkIntelligenceDatabase(staging, ":memory:"),
      });
      violations.push(result.foreignKeyViolations);
    };
    at("restore", () => restoreTo(old, path));
    let store;
    at("open", () => {
      store = new WorkIntelligenceStore(path, { backup });
    });
    if (!store) return { answers, violations };
    const projects = store.listProjects();
    at("finalize", () =>
      store.finalizeSession({
        projectRoot: projects[0].rootPath,
        idempotencyKey: "after-restore",
        title: "Written after the restore",
        summary: "A fictional capture.",
        completedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    at("page", () => {
      store.listSessionsPage({});
    });
    at("details", () => {
      for (const { id } of store.listSessions({ limit: 50 })) store.getSessionDetail(id);
    });
    at("search", () => {
      store.search("fictional");
    });
    at("report", () => store.getReport({ language: "en-US", period: "year", date: "2026-06-01", timeZone: "UTC" }));
    at("dashboard", () => {
      store.getDashboardSummary();
    });
    let bundle;
    at("export", () => {
      bundle = store.exportProjectData({ type: "all" });
    });
    at("import", () => {
      const other = new WorkIntelligenceStore(join(root, "other.sqlite"), {
        backup: { directory: join(root, "other-backups") },
      });
      try {
        return other.importProjectData({ bundle, remap: [] });
      } finally {
        other.close();
      }
    });
    let made;
    at("backup", () => {
      made = store.createBackup().created.fileName;
    });
    at("restore again", () => restoreTo(join(backup.directory, made), join(root, "second.sqlite")));
    store.listSessions({ limit: 50 }).forEach(({ id }, index) =>
      at(`delete session ${index}`, () => {
        store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." });
        return store.deleteSession(id);
      }),
    );
    for (const { id, name } of projects) at(`delete project ${name}`, () => store.deleteProject(id, name));
    at("close", () => store.close());
    at("reopen", () => {
      new WorkIntelligenceStore(path, { backup }).close();
    });
    const last = new DatabaseSync(path, { readOnly: true });
    answers["integrity at the end"] = last.prepare("PRAGMA integrity_check").get().integrity_check;
    violations.push(last.prepare("PRAGMA foreign_key_check").all().length);
    last.close();
    return { answers, violations };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const control = run();
console.log(
  "control",
  JSON.stringify(control.violations),
  Object.entries(control.answers)
    .map(([k, v]) => `${k}=${v}`)
    .join("; "),
);
const db = new DatabaseSync(fixture, { readOnly: true });
const keys = [];
for (const { name } of db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'")
  .all())
  if (db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n > 0)
    for (const { from, parent, id } of db
      .prepare(`SELECT id, "from", "table" AS parent FROM pragma_foreign_key_list(?) WHERE seq = 0`)
      .all(name))
      keys.push({ name, from, parent, id });
db.close();
const [mine, of] = shard.split("/").map(Number);
let same = 0;
for (const { name, from, parent } of keys.filter((_, index) => index % of === mine)) {
  let answer;
  try {
    answer = run((old) =>
      old.exec(
        `UPDATE "${name}" SET "${from}" = 'ghost' WHERE rowid = (SELECT min(rowid) FROM "${name}" WHERE "${from}" IS NOT NULL)`,
      ),
    );
  } catch (error) {
    console.log(`${name}.${from}: not made (${error.message.slice(0, 60)})`);
    continue;
  }
  const differs = Object.keys({ ...control.answers, ...answer.answers }).filter(
    (key) => control.answers[key] !== answer.answers[key],
  );
  if (differs.length === 0) same += 1;
  console.log(
    `${name}.${from}->${parent} violations ${answer.violations.join("/")}${differs.length ? ` DIFFERS ${differs.map((key) => `${key}: ${answer.answers[key]}`).join("; ")}` : ""}`,
  );
}
console.log(`same as control: ${same}`);
