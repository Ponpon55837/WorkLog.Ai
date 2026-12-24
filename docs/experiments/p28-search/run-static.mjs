/*
 * node run-static.mjs [wrong version] : the tests of the spec's table that need no history. With a name, that wrong
 * version is made first, and the run must fail.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DERIVED_TABLES, clearDerived } from "../../../packages/storage/dist/projector/derived-tables.js";
import { tokenize } from "../../../packages/storage/dist/search-text.js";
import { createSearch, TABLES, TABLES_SQL } from "./projection.mjs";
import { all, check, open, settle, slice, wire } from "./world.mjs";

const wrong = process.argv[2];
const known = ["table left out of DERIVED_TABLES", "fingerprint", "fields", "search_dirty kept", "full-text table kept"];
assert.ok(wrong === undefined || known.includes(wrong), "no such wrong version");
const projection = createSearch({ W: 12 });
wire(projection);
const world = open();
const { store, db, directory } = world;
const root = join(directory, "p");
mkdirSync(root);
store.updateProject(store.addProject("p", root).id, { status: "tracked" });
const add = (key) =>
  store.finalizeSession({ projectRoot: root, idempotencyKey: key, title: "Synthetic", summary: "alpha beta", changedFiles: ["src/a.ts"], completedAt: "2026-01-01T00:00:00.000Z",
    verification: { status: "passed" }, workSummary: { outcomes: [], scope: [], verification: [], decisions: [], nextSteps: [] } });
try {
  for (let i = 0; i < 5; i += 1) add(`k${i}`);
  settle(db, projection);

  // Every table is emptied with the derived rows.
  if (wrong === "table left out of DERIVED_TABLES") DERIVED_TABLES.splice(DERIVED_TABLES.indexOf("p28_search_paths"), 1);
  db.exec("BEGIN IMMEDIATE");
  clearDerived(db);
  db.exec("COMMIT; INSERT INTO projection_walks SELECT 'x', 'x', 'x', NULL WHERE 0");
  assert.deepEqual(TABLES.map((table) => all(db, `SELECT COUNT(*) AS n FROM ${table}`)[0].n), [0, 0, 0], "a derived table keeps rows");

  // The words a text is cut into, pinned with the version.
  const cut = wrong === "fingerprint" ? (text) => tokenize(text).slice(0, -1) : tokenize;
  const print = createHash("sha256").update(JSON.stringify(["HTTPServer v1.7.36", "查詢索引", "カタカナ エラー", "C++ c# x_y"].map((text) => cut(text)))).digest("hex").slice(0, 16);
  assert.equal(`${projection.version}:${print}`, "1:a9d8648397011014", "the cut changed without a new version");

  // Every text column of the sources is indexed or listed as left out.
  const COLUMNS = {
    "sessions": [
      "agent_client",
      "agent_model",
      "changed_file_changes_json",
      "changed_files_json",
      "changed_files_provenance_json",
      "checkout",
      "commit_sha",
      "completed_at",
      "content_updated_at",
      "created_at",
      "execution_status",
      "external_session_id",
      "git_branch",
      "id",
      "idempotency_key",
      "project_id",
      "request_fingerprint",
      "started_at",
      "status",
      "summary",
      "title",
      "updated_at",
      "verification_json",
      "void_reason",
      "voided_at",
      "work_summary_json"
    ],
    "work_events": [
      "details_json",
      "id",
      "occurred_at",
      "origin",
      "session_id",
      "summary",
      "type"
    ],
    "raw_snapshots": [
      "captured_at",
      "content",
      "id",
      "kind",
      "project_id",
      "session_id",
      "source_path"
    ],
    "knowledge": [
      "applies_to_json",
      "body",
      "convention_confirmed_at",
      "convention_withdrawal_json",
      "created_at",
      "id",
      "idempotency_key",
      "kind",
      "last_confirmed_at",
      "last_confirmed_session_id",
      "project_id",
      "references_json",
      "review_json",
      "session_id",
      "status",
      "supersedes_id",
      "tags_json",
      "title",
      "updated_at"
    ],
    "knowledge_pages": [
      "checked_through_session_id",
      "covered_through_completed_at",
      "covered_through_session_id",
      "created_at",
      "id",
      "last_author",
      "project_id",
      "question",
      "review_basis_json",
      "sections_json",
      "slug",
      "sourced_through",
      "title",
      "update_requested_at",
      "updated_at"
    ]
  };
  if (wrong === "fields") db.exec("ALTER TABLE knowledge ADD COLUMN synthetic_note TEXT");
  for (const [table, names] of Object.entries(COLUMNS))
    assert.deepEqual(all(db, `SELECT name FROM pragma_table_info('${table}') WHERE type = 'TEXT' ORDER BY name`).map(({ name }) => name), names, `${table}: a text column is not registered`);

  // Statistics that drifted are those of the facts after the switch.
  settle(db, projection);
  db.enableDefensive(false);
  db.prepare("UPDATE p28_search_fts_data SET block = x'0a3203' WHERE id = 1").all();
  assert.throws(() => check(db, { W: 12 }), "the fixture has not drifted");
  db.exec("DELETE FROM projection_state; DELETE FROM projection_walks; DELETE FROM projection_skips");
  // The migration of the spec makes the three tables anew; the wrong one keeps the full-text table.
  const fresh = TABLES_SQL.split(";").filter((sql) => sql.trim());
  for (const table of TABLES) if (wrong !== "full-text table kept" || !table.endsWith("fts")) db.exec(`DROP TABLE ${table}`);
  for (const sql of fresh) if (wrong !== "full-text table kept" || !sql.includes("VIRTUAL")) db.exec(sql);
  slice(db, projection, "walk");
  settle(db, projection);
  check(db, { W: 12 });

  // An older build on the switched file: an error, not an old answer.
  const names = all(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_search_%'").map(({ name }) => name);
  store.recall({ q: "alpha" });
  for (const name of names) db.exec(`DROP TRIGGER ${name}`);
  if (wrong !== "search_dirty kept") db.exec("DROP TABLE search_dirty");
  assert.throws(() => store.recall({ q: "alpha" }), /no such table/, "the older build answers from the new index");
  console.log("every static test passed");
} finally {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
