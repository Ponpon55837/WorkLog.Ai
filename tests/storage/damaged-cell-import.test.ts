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
}
