// 裁定 6「版本放在表的一欄」和產品的 stamp 機制合不合：把 vv 當成 stamp 的一種（載入時改兩處產生器），和另開一張表比。
// node run-stamp-column.mjs（約 10 秒）。要看的：計數器只動 1、匯入單獨寫 vv 不動計數器、和內容一起寫會被擋。
import { performance } from "node:perf_hooks";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { patchedProduct } from "./setup.mjs";

const ROOT = await patchedProduct();
const EDITS = [
  [
    'content_seq: { definition: "INTEGER NOT NULL DEFAULT 0", unset: "0" },',
    `$&\n    vv: { definition: "TEXT NOT NULL DEFAULT '{}'", unset: "'{}'" },`,
  ],
  [
    "`${column} = ${CURRENT_REVISION_SQL}`).join",
    '`${column} = ${column === "vv" ? "json_object((SELECT replica FROM version_local), 1)" : CURRENT_REVISION_SQL}`).join',
  ],
];
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith("/packages/storage/dist/schema-migrations.js")) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of EDITS) {
      if (source.split(from).length !== 2) throw new Error(`not once: ${from}`);
      source = source.replace(from, () => to.replace("$&", () => from));
    }
    return { ...loaded, source };
  },
});
const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
const m = await load("packages/storage/dist/schema-migrations.js");
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const N = 20000,
  AT = "2030-01-01T00:00:00.000Z";
const CONTENT = ["title", "summary", "work_summary_json", "status", "commit_sha", "git_branch"];
const COND = CONTENT.map((c) => `NEW.${c} IS NOT OLD.${c}`).join(" OR ");
const next = (col) =>
  `json_set(${col}, '$.' || json_quote((SELECT replica FROM version_local)), COALESCE(json_extract(${col}, '$.' || json_quote((SELECT replica FROM version_local))), 0) + 1)`;
for (const kind of ["none", "table", "column"]) {
  const store = new WorkIntelligenceStore(":memory:");
  const db = store.db;
  db.exec(
    `CREATE TABLE version_local (singleton INTEGER PRIMARY KEY, replica TEXT NOT NULL); INSERT INTO version_local VALUES (1, 'AbCdEfGhIjk')`,
  );
  if (kind === "table")
    db.exec(`CREATE TABLE row_versions (tbl TEXT NOT NULL, id TEXT NOT NULL, vv TEXT NOT NULL, PRIMARY KEY (tbl,id)) WITHOUT ROWID;
    CREATE TRIGGER trg_version_sessions_insert AFTER INSERT ON sessions BEGIN INSERT INTO row_versions VALUES ('sessions', NEW.id, json_object((SELECT replica FROM version_local),1)); END;
    CREATE TRIGGER trg_version_sessions_update AFTER UPDATE OF ${CONTENT} ON sessions WHEN ${COND} BEGIN UPDATE row_versions SET vv = ${next("vv")} WHERE tbl='sessions' AND id = NEW.id; END;`);
  if (kind === "column") {
    const all = ["walk_seq", "change_seq", "content_seq"];
    db.exec(
      m.stampedTableSql(db, {
        table: "sessions",
        stamps: [...all, "vv"],
        previous: all,
        changes: m.MIGRATION_76_CHANGES.sessions,
        content: m.MIGRATION_77_SESSION_CLASSES,
      }),
    );
    db.exec(
      `CREATE TRIGGER trg_version_sessions_update AFTER UPDATE OF ${CONTENT} ON sessions WHEN NEW.vv IS OLD.vv AND (${COND}) BEGIN UPDATE sessions SET vv = ${next("vv")} WHERE rowid = NEW.rowid; END;`,
    );
  }
  db.exec(
    `INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES ('p','p','/p','tracked','${AT}','${AT}')`,
  );
  const size = () => db.prepare("PRAGMA page_count").get().page_count * 4096;
  const before = size();
  let t = performance.now();
  db.exec("BEGIN");
  const ins = db.prepare(
    `INSERT INTO sessions (id,project_id,idempotency_key,title,summary,status,completed_at,created_at,updated_at) VALUES (?, 'p', ?, 't', ?, 'finalized', '${AT}', '${AT}', '${AT}')`,
  );
  for (let i = 0; i < N; i++)
    ins.run(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, `k${i}`, "s".repeat(1500));
  db.exec("COMMIT");
  const insert = performance.now() - t;
  const grown = size() - before;
  const rev = () => db.prepare("SELECT data_revision AS n FROM change_revisions").get().n;
  const r0 = rev();
  const id = "00000000-0000-4000-8000-000000000040";
  const up = db.prepare("UPDATE sessions SET title = 'x' || title WHERE id = ?");
  up.stat("vmStep", true);
  up.run(id);
  const steps = up.stat("vmStep");
  const moved = rev() - r0;
  const all = db.prepare("UPDATE sessions SET title = 'y' || title");
  t = performance.now();
  all.run();
  const update = performance.now() - t;
  const vv =
    kind === "none"
      ? ""
      : kind === "table"
        ? db.prepare("SELECT vv FROM row_versions WHERE id = ?").get(id).vv
        : db.prepare("SELECT vv FROM sessions WHERE id = ?").get(id).vv;
  let alone = "";
  if (kind === "column") {
    const r = rev();
    db.prepare(`UPDATE sessions SET vv = '{"Q":3}' WHERE id = ?`).run(id);
    alone = `；匯入單獨寫 vv：計數器動 ${rev() - r}`;
    try {
      db.prepare(`UPDATE sessions SET vv = '{"Q":4}', title = 'z' WHERE id = ?`).run(id);
      alone += "；一起寫：沒擋";
    } catch (e) {
      alone += `；和內容一起寫：${e.message}`;
    }
  }
  console.log(
    `${kind}: 插入 ${N} 列 ${insert.toFixed(0)} ms，多 ${(grown / 1e6).toFixed(2)} MB；改一筆標題 ${steps} 步，計數器動 ${moved}；改全部 ${update.toFixed(0)} ms；vv ${vv}${alone}`,
  );
  store.close();
}
