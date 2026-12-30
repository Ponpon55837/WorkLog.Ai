/**
 * The seven histories the random run of the backbone's model stopped at, played by the product. The product has no
 * answer to a question yet: `answerFile` writes what the rule says an answer writes, the file's words under the counts
 * of both and one more of this computer.
 */
import { copyFileSync } from "node:fs";
import { joinVersions, type ProjectDataExport, type ProjectDataRow } from "../../../packages/core/src/index.js";
import { countedVersion } from "../../../packages/core/src/version-vector.js";
import { redactDatabase } from "../../../packages/storage/src/database-redaction.js";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { bring, fileOf, first, openPc, row, type Pc } from "./world.js";

export const later = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
/** The computer as 1.7 left it, opened by this version. */
export function upgrade(pc: Pc): Pc {
  undoMigrationsAfter(pc.db, 94);
  pc.store.close();
  return openPc(pc.name, pc.path, pc.projectId);
}
/** The file as 1.7 writes it: no row has a count. */
export function oldFile(pc: Pc): ProjectDataExport {
  const file = fileOf(pc);
  for (const rows of Object.values(file.tables)) for (const each of rows as ProjectDataRow[]) delete each.vv;
  return file;
}
/** Computers of 1.7 that hold one database; `prepare` writes to it as 1.7 would have. */
export function alike(names: string, prepare: (pc: Pc) => void): Pc[] {
  const made = first("A");
  prepare(made);
  undoMigrationsAfter(made.db, 94);
  made.store.close();
  return [...names].map((name) => {
    const path = `${made.path}.${name}`;
    copyFileSync(made.path, path);
    const pc = openPc(name, path, made.projectId);
    pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
    return pc;
  });
}
export function answerFile(pc: Pc, file: ProjectDataExport, table: "session_decisions", id: string): void {
  const theirs = (file.tables[table] as ProjectDataRow[]).find((each) => each.id === id)!;
  const author = String(row(pc, "change_revisions").author);
  const here = row(pc, table, `id = '${id}'`);
  pc.db
    .prepare(`UPDATE ${table} SET review_status = ?, knowledge_id = ?, reviewed_at = ? WHERE id = ?`)
    .run(
      theirs.review_status as string,
      (theirs.knowledge_id ?? null) as string | null,
      (theirs.reviewed_at ?? null) as string | null,
      id,
    );
  const vv = countedVersion(joinVersions(String(here.vv), String(theirs.vv)), author);
  pc.db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(vv, id);
}
/** Hides `token` in a computer that is closed for it, and opens it again. */
export function redact(pc: Pc): Pc {
  pc.store.close();
  redactDatabase({ databasePath: pc.path, apply: true, backup: { directory: `${pc.path}-kept` } });
  return openPc(pc.name, pc.path, pc.projectId);
}
export const listed = (result: ReturnType<typeof bring>) =>
  result.conflictDetails.map(({ table, category }) => `${table}:${category}`);
