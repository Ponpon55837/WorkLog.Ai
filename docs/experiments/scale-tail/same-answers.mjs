/*
 * The Knowledge pages, the Attention list and the context a build answers on one file, as one digest per question.
 * `--random=<seed>` first gives every page a random position and an unrelated random reviewed revision, so that many
 * pages do have late arrivals (their number is printed). Compare the output of two builds of the same command.
 * `node same-answers.mjs --work=<directory> --tier=S --name=<own directory> [--root=<build>] [--database=] [--random=1]`
 */
import console from "node:console";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { copyOfData, dist, option } from "./lib.mjs";

const copy = copyOfData(option("name", "same"));
if (option("random")) {
  const random = mulberry32(Number(option("random")));
  const db = new DatabaseSync(copy.database);
  db.exec("BEGIN");
  for (const page of db.prepare("SELECT id, project_id FROM knowledge_pages").all()) {
    const pick = () =>
      db.prepare("SELECT id, completed_at, receipt_revision AS e FROM sessions WHERE project_id = ? ORDER BY completed_at LIMIT 1 OFFSET CAST(? * (SELECT COUNT(*) FROM sessions WHERE project_id = ?) AS INTEGER)")
        .get(page.project_id, random(), page.project_id);
    const at = pick();
    db.prepare("UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?, reviewed_through_revision = ? WHERE id = ?")
      .run(at.completed_at, random() < 0.5 ? at.id : null, pick().e, page.id);
  }
  db.exec("COMMIT");
  db.close();
}
const { WorkIntelligenceStore } = await dist("packages/storage/dist/index.js");
const store = new WorkIntelligenceStore(copy.database);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const pages = store.listKnowledgePages();
const { items, ...attention } = store.getAttention({ page: 1, pageSize: 50 });
console.log(
  JSON.stringify({
    pages: digest(pages),
    withLate: pages.items.filter((page) => page.lateSessionCount > 0).length,
    of: pages.items.length,
    attention: digest([items, attention]),
    perProject: digest(store.listProjects().map((project) => store.listKnowledgePages({ projectId: project.id }))),
  }),
);
store.close();
copy.remove();
