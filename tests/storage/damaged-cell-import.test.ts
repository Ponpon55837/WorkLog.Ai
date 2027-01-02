import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { exported, seeded, tryOnEveryColumn, type Rows } from "../helpers/damaged-cell-lifecycle.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { rowsOf } from "../helpers/row-changes.js";

const LATER = { idempotencyKey: "later", title: "Later", summary: "A quokka came." };

let worlds: DamagedWorlds;
/** The project with one more Session, as another computer exports it. */
let later: ProjectDataExport;
/** The same where that Session used the convention, and the person's word for it is not known. */
let used: ProjectDataExport;
const open = seeded(() => worlds);

/** The seed where a person's word for a convention is the only report. */
const openConvention = () => {
  const opened = open();
  const { user, ids, root } = opened.w;
  opened.db.exec("DELETE FROM knowledge_feedback");
  user.setKnowledgeConvention({ projectRoot: root, knowledgeId: ids.kept!, confirmed: true });
  user.updateKnowledge({ projectRoot: root, knowledgeId: ids.kept!, confirm: true }, "user");
  return opened;
};

/** The seed with one more Session, which the page passed as nothing of its own. */
const openPassed = () => {
  const opened = open();
  const { user, root } = opened.w;
  const saved = user.finalizeSession({ ...LATER, projectRoot: root, changedFiles: ["docs/quokka.md"] });
  const page = { projectRoot: root, slug: "gates" };
  const read = user.getKnowledgePageContext(page);
  if (saved.outcome !== "finalized" || read.outcome !== "knowledge_page_context") throw new Error("Not seeded.");
  const checked = user.markKnowledgePageChecked({
    ...page,
    reviewToken: read.reviewToken,
    throughSessionId: saved.session.id,
  });
  if (checked.outcome !== "knowledge_page_checked") throw new Error(checked.outcome);
  return { ...opened, passed: saved.session.id, file: exported(opened.w) };
};

const PAGE_COLUMNS = ["knowledge_pages.sections_json", "sessions.changed_files_json", "sessions.verification_json"];

/** `file` with what `db` holds in those columns now: the text went bad on the way, not before the export read it. */
function onTheWay(file: ProjectDataExport, db: DatabaseSync): ProjectDataExport {
  const bad = structuredClone(file);
  for (const column of PAGE_COLUMNS) {
    const [table, name] = column.split(".") as ["knowledge_pages" | "sessions", string];
    const held = db.prepare(`SELECT ${name} AS text FROM ${table} WHERE id = ?`);
    for (const row of bad.tables[table]) row[name] = held.get(String(row.id))!.text as string | null;
  }
  return bad;
}

/** The Sessions to check of the page that `file` brings to a computer with none, where that Session is about it. */
function toCheck(path: ImportPath, file: ProjectDataExport): string[] {
  const { w, db, passed } = openPassed();
  const { user, ids, root } = w;
  // It never had one, so nothing tells of a deletion either.
  db.exec("DELETE FROM knowledge_pages; DELETE FROM deletion_record WHERE tbl LIKE 'knowledge_page%'");
  user.linkSessions({ sessionId: passed, relatedSessionId: ids.first!, relation: "related", linked: true }, "agent");
  importThrough(path, w.store, file);
  const read = user.getKnowledgePageContext({ projectRoot: root, slug: "gates" });
  if (!("sessions" in read)) throw new Error(read.outcome);
  return read.sessions.filter(({ reasons }) => reasons?.length).map(({ id }) => id);
}

beforeAll(() => {
  worlds = new DamagedWorlds();
  const w = worlds.open();
  w.user.finalizeSession({ ...LATER, projectRoot: w.root });
  later = exported(w);
  const other = openConvention();
  other.w.user.finalizeSession({ ...LATER, projectRoot: other.w.root, appliedKnowledgeIds: [other.w.ids.kept!] });
  other.db.exec("DELETE FROM knowledge_feedback WHERE session_id IS NULL");
  used = exported(other.w);
});
afterAll(() => worlds.close());

function takeIn(path: ImportPath, { w, db }: ReturnType<typeof open>, file: ProjectDataExport): Rows {
  importThrough(path, w.store, file);
  if (!db.prepare("SELECT 1 FROM sessions WHERE title = 'Later'").get()) throw new Error("The Session is missing.");
  return rowsOf(db);
}

for (const path of IMPORT_PATHS) {
  tryOnEveryColumn(`takes in a file beside its own bad text (${path})`, {
    open,
    run: (opened) => takeIn(path, opened, later),
  });
  tryOnEveryColumn(`takes in a use of a convention (${path})`, {
    open: openConvention,
    run: (opened) => takeIn(path, opened, used),
    columns: ["knowledge_feedback.seen_json"],
  });
  const listed = new Map<string, string[]>();
  tryOnEveryColumn(`takes in a page that is new here, the file with the bad text (${path})`, {
    open: openPassed,
    run: ({ db, passed, file }) => {
      // The other computer takes this one's place.
      const rows = rowsOf(db);
      const ids = toCheck(path, onTheWay(file, db));
      const whole = listed.get(path) ?? listed.set(path, ids).get(path)!;
      if (!whole.includes(passed)) throw new Error("The page has nothing to check.");
      const missed = whole.filter((id) => !ids.includes(id));
      if (missed.length > 0) throw new Error(`The page does not list ${missed.join(", ")}.`);
      return rows;
    },
    columns: PAGE_COLUMNS,
  });
}
