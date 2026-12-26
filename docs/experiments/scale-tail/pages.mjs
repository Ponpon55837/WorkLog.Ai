/*
 * Two more shapes of the upgraded file, for the Knowledge pages alone: the fixture never records how far a page was
 * reviewed (position "" and revision 0), so every page counts every Session of its project as a possible late arrival.
 * `reviewed.sqlite` keeps its pages and gives each a position, spread from the newest Session back to the oldest;
 * `few.sqlite` keeps the first 6 pages of each project, with 0, 1, 5, 10, 25 and 50 % of the Sessions not reviewed yet.
 * `node pages.mjs --work=<directory> --tier=M`
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { work } from "./lib.mjs";

const SHARES = [0, 0.01, 0.05, 0.1, 0.25, 0.5];
for (const shape of ["reviewed", "few"]) {
  const path = join(work, `${shape}.sqlite`);
  copyFileSync(join(work, "new.sqlite"), path);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; BEGIN");
  const place = db.prepare(`UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?,
    reviewed_through_revision = ? WHERE id = ?`);
  for (const { id: project } of db.prepare("SELECT id FROM projects").all()) {
    const sessions = db
      .prepare("SELECT id, completed_at, MAX(receipt_revision) OVER (ORDER BY completed_at, id) AS e FROM sessions WHERE project_id = ? ORDER BY completed_at DESC, id DESC")
      .all(project);
    const pages = db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ? ORDER BY id").all(project);
    pages.forEach(({ id }, index) => {
      if (shape === "few" && index >= SHARES.length) return db.prepare("DELETE FROM knowledge_pages WHERE id = ?").run(id);
      const share = shape === "few" ? SHARES[index] : index / pages.length;
      const at = sessions[Math.min(sessions.length - 1, Math.floor(share * sessions.length))];
      place.run(at.completed_at, at.id, at.e, id);
    });
  }
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}
