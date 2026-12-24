// A database of one tracked project with many Sessions, written by the product's own schema and triggers from copies of
// one finalized Session: synthetic, and the same for the same size. Eleven pages stand near the end and one in the
// middle, each citing a Session that changed the hot file; one Knowledge record covers a file a third of the Sessions changed.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const START = Date.UTC(2020, 0, 1);
const MINUTE = 60_000;
const at = (index) => new Date(START + index * MINUTE).toISOString();
export const sessionId = (index) => `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
const otherId = (kind, index) => `00000000-0000-4000-9${kind}00-${String(index).padStart(12, "0")}`;
const HOT = "src/hot.ts";

const areaFile = (index) => `src/area-${(index % 1009) % 97}/file-${index % 1009}.ts`;

/** Session `index` changed these; one in fifty does not say, one in three changed the hot file. */
const filesOf = (index) =>
  index % 50 === 7 ? null : [areaFile(index), `docs/note-${index % 503}.md`, ...(index % 3 === 0 ? [HOT] : [])];

export function buildScale(product, path, sessions) {
  mkdirSync(dirname(path), { recursive: true });
  const root = join(dirname(path), "project");
  mkdirSync(root, { recursive: true });
  const store = new product.WorkIntelligenceStore(path, { backup: { directory: join(dirname(path), "backups") } });
  const { db } = store;
  db.exec("PRAGMA synchronous = OFF");
  const projectId = store.addProject("Fictional", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const { session } = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "first",
    title: "Fictional work",
    summary: "Fictional summary. ".repeat(12),
    completedAt: at(0),
    changedFiles: ["src/first.ts"],
    verification: { status: "passed" },
    workSummary: { outcomes: ["Fictional outcome."], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  const own = "id idempotency_key walk_seq change_seq content_seq receipt_revision".split(" ");
  const varied =
    "started_at completed_at created_at updated_at content_updated_at changed_files_json changed_files_confirmed changed_file_changes_json changed_files_provenance_json".split(
      " ",
    );
  const kept = db
    .prepare("SELECT name FROM pragma_table_info('sessions')")
    .all()
    .map(({ name }) => name)
    .filter((name) => ![...own, ...varied].includes(name))
    .join(", ");
  db.exec("BEGIN");
  const copy = db.prepare(
    `INSERT INTO sessions (id, idempotency_key, started_at, completed_at, created_at, updated_at, content_updated_at,
       changed_files_json, changed_files_confirmed, receipt_revision, ${kept})
     SELECT ?1, ?2, ?3, ?3, ?3, ?3, ?3, ?4, ?5, (SELECT data_revision + 1 FROM change_revisions), ${kept}
     FROM sessions WHERE id = ?6`,
  );
  for (let index = 1; index <= sessions; index += 1) {
    const files = filesOf(index);
    copy.run(sessionId(index), `copy-${index}`, at(index), JSON.stringify(files ?? []), files ? 1 : 0, session.id);
  }
  const item = db.prepare(
    `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, 0, 'Fictional open item', 'pending', ?4, ?4)`,
  );
  for (let index = 100; index <= sessions; index += 100)
    item.run(otherId(1, index), sessionId(index), projectId, at(index));
  const knowledge = db.prepare(
    `INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status,
       created_at, updated_at, applies_to_json)
     VALUES (?1, ?2, ?1, 'gotcha', 'Fictional rule', 'Fictional rule body.', '[]', '[]', 'active', ?3, ?3, ?4)`,
  );
  for (let index = 0; index < 100; index += 1) {
    const file = index === 0 ? HOT : areaFile(index * 7);
    knowledge.run(otherId(2, index), projectId, at(Math.floor((index * sessions) / 100)), JSON.stringify([file]));
  }
  const page = db.prepare(
    `INSERT INTO knowledge_pages (id, project_id, slug, title, question, sections_json, version, sourced_through,
       last_author, created_at, updated_at, covered_through_completed_at, covered_through_session_id,
       reviewed_through_revision, review_basis_json)
     VALUES (?1, ?2, ?1, 'Fictional page', 'Fictional question?', ?3, 1, ?4, 'agent', ?4, ?4, ?4, ?5, ?6, ?7)`,
  );
  const revisionOf = db.prepare(
    "SELECT receipt_revision AS revision, changed_files_json AS files FROM sessions WHERE id = ?",
  );
  for (let index = 0; index < 12; index += 1) {
    const position = Math.floor(index === 0 ? sessions / 2 : sessions - 40 * index);
    const cited = position - (position % 150) - 150;
    const { files } = revisionOf.get(sessionId(cited));
    page.run(
      otherId(3, index),
      projectId,
      JSON.stringify([{ heading: "Fictional", content: "Fictional.", sourceSessionIds: [sessionId(cited)] }]),
      at(position),
      sessionId(position),
      revisionOf.get(sessionId(position)).revision,
      JSON.stringify({ lack: false, cited: [sessionId(cited)], files: JSON.parse(files), linked: [] }),
    );
  }
  // What waits for the search index is dropped: nothing measured here searches.
  db.exec("DELETE FROM search_dirty; COMMIT; PRAGMA wal_checkpoint(TRUNCATE);");
  return { store, projectId, root };
}
