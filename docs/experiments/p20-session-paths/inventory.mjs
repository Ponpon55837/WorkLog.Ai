/*
 * The minimal examples where the three path sources differ, run through the built store. Synthetic data in a
 * temporary directory. Rows a current build cannot write (marked "stored") are put in by SQL, as an import or an
 * older build could have left them.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LaterChangeIndex } from "../../../packages/storage/dist/later-change-index.js";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const scratch = mkdtempSync(join(tmpdir(), "p20-paths-"));
try {
  const root = join(scratch, "proj");
  mkdirSync(root);
  const file = join(scratch, "inventory.sqlite");
  const store = new WorkIntelligenceStore(file);
  const projectId = store.addProject("proj", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const sql = new DatabaseSync(file);
  const ids = new Map();
  let key = 0;
  const add = (name, input = {}, stored = {}) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `k${(key += 1)}`,
      title: name,
      summary: `Fictional ${name}.`,
      changedFiles: ["x.ts"],
      verification: { status: "passed" },
      completedAt: `2026-03-01T00:${String(key).padStart(2, "0")}:00.000Z`,
      ...input,
    });
    if (result.outcome !== "finalized") throw new Error(`${name}: ${JSON.stringify(result).slice(0, 300)}`);
    ids.set(name, result.session.id);
    for (const [column, value] of Object.entries(stored)) {
      sql.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, result.session.id);
    }
    return result.session.id;
  };

  add("E1 unconfirmed", {}, { changed_files_confirmed: 0 });
  add("E2 21 files", { changedFiles: Array.from({ length: 21 }, (_, i) => `n${i}.ts`) });
  add("E3 in progress", { verification: { status: "in_progress" } });
  const voided = add("E4 voided");
  sql.prepare("UPDATE sessions SET voided_at = ?, void_reason = 'x' WHERE id = ?").run("2026-03-02T00:00:00.000Z", voided);
  add("E5 two spellings", { changedFiles: ["A.ts", "a.ts"] });
  add("E6 rename", {
    changedFiles: [],
    changedFileChanges: [{ path: "new.ts", status: "renamed", previousPath: "old.ts" }],
  });
  const replaced = add("E7 rename, then list replaced", {
    changedFiles: [],
    changedFileChanges: [{ path: "new2.ts", status: "renamed", previousPath: "old2.ts" }],
  });
  const update = store.updateSessionMetadata({
    projectRoot: root,
    sessionId: replaced,
    changedFiles: ["new2.ts"],
    changedFilesMode: "replace",
  });
  console.log(`E7 update outcome: ${update.outcome}`);
  add("E8 stored outside root", {}, { changed_files_json: '["/elsewhere/o.ts","c:/o.ts"]' });
  add("E9 stored spellings", {}, {
    changed_files_json: JSON.stringify(["src\\b.ts", "././c.ts", "d//e.ts", "f.ts:12", "g.ts#L3", "proj/h.ts"]),
  });
  add("E10 stored 20 strings + 1 number", {}, {
    changed_files_json: JSON.stringify([...Array.from({ length: 20 }, (_, i) => `m${i}.ts`), 7]),
  });
  add("E11 unicode", { changedFiles: ["caf\u00e9.ts", "cafe\u0301.ts", "\u0130.ts"] });

  // Related work needs a focus Session sharing a path; asking it also builds related_work_paths.
  const focusFiles = ["x.ts", "n0.ts", "a.ts", "old.ts", "old2.ts", "m0.ts"];
  const focus = add("focus", { changedFiles: focusFiles });
  const related = store.getRelatedWork(focus);
  store.syncSearchIndex();

  const live = sql
    .prepare("SELECT id, title, completed_at, changed_files_json FROM sessions WHERE voided_at IS NULL ORDER BY completed_at, walk_seq")
    .all();
  const budget = { limit: 1e12, units: 0, exhausted: false };
  const index = new LaterChangeIndex([{ name: "proj", rootPath: root }], budget);
  for (const row of live) index.add(row.id, row.title, row.completed_at, row.changed_files_json);

  const searchCount = sql.prepare("SELECT COUNT(*) AS n FROM search_paths WHERE doc_type = 'session'").get().n;
  if (searchCount === 0) throw new Error("search_paths is empty: the index was not synced");
  const show = (list) => (list.length > 7 ? `${list.length} rows: ${list.slice(0, 3).join(", ")}, …` : list.join(", ") || "—");
  for (const [name, id] of ids) {
    if (name === "focus") continue;
    const stored = sql.prepare("SELECT changed_files_json f, changed_file_changes_json c FROM sessions WHERE id = ?").get(id);
    const search = sql
      .prepare("SELECT path, weight FROM search_paths WHERE doc_type = 'session' AND doc_id = ? ORDER BY path")
      .all(id)
      .map((r) => `${r.path}@${Number(r.weight.toFixed(3))}`);
    const relatedRows = sql
      .prepare("SELECT path FROM related_work_paths WHERE doc_id = ? ORDER BY path")
      .all(id)
      .map((r) => r.path);
    const at = index.indexOfSession(id);
    const later =
      at === undefined
        ? "not indexed"
        : `${show([...index.sessions[at].pathIds].map((p) => (p < 0 ? "-" : index.pathOf(p))))}${index.isBroad(at) ? " [broad]" : ""}`;
    console.log(`\n${name}\n  files   ${stored.f.slice(0, 120)}`);
    if (stored.c !== "[]") console.log(`  changes ${stored.c}`);
    console.log(`  search_paths       ${show(search)}`);
    console.log(`  related_work_paths ${show(relatedRows)}`);
    console.log(`  later-change-index ${later}`);
  }
  console.log(
    `\nrelated work of focus: ${related.state}; ${related.items.map((i) => `${i.title} [${i.sharedPaths}]`).join("; ")}`,
  );
  sql.close();
  store.close();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
