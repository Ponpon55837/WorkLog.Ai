// What the four projections would hold if rebuilt from the facts, split by the entity each part belongs to, and the
// check that every part a write changed has a queue row that would make a projection recompute it.
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js"; // Not exported by the root.
import { rowsOf } from "../p26-file-history/truth.mjs";
import { truth as adjacencyTruth } from "../p20-adjacency/truth.mjs";
import { edgesOf } from "../p20-record-refs/truth.mjs";

const REFERENCE_TABLES = [
  "projects",
  "sessions",
  "session_links",
  "knowledge",
  "knowledge_pages",
  "report_summaries",
  "knowledge_candidates",
  "knowledge_feedback",
  "outstanding_items",
  "outstanding_item_events",
  "outstanding_cleanup_proposal_evidence",
];

const cover = (type, id) => `${type}\u0000${id}`;
const sorted = (list) => list.map((entry) => JSON.stringify(entry)).sort();

/** Map of part key -> { value, covers }. A queue row for any of `covers` recomputes the part. */
export function rebuild(db) {
  const parts = new Map();
  const put = (key, value, covers) => parts.set(key, { value: JSON.stringify(value), covers });
  const all = (table) => db.prepare(`SELECT * FROM ${table}`).all();
  const facts = Object.fromEntries(REFERENCE_TABLES.map((table) => [table, all(table)]));

  // References (p20-record-refs): the edges of one owner row, under (src_type, src_id).
  for (const [key, edges] of Map.groupBy(edgesOf(facts), (edge) => cover(edge.srcType, edge.srcId)))
    put(`refs\u0000${key}`, sorted(edges), [key]);

  // Files (p26-file-history): one Session's path rows and what places it in a list.
  for (const session of facts.sessions) {
    const rows = [...rowsOf({ filesJson: session.changed_files_json, changesJson: session.changed_file_changes_json })];
    put(
      `files\u0000${session.id}`,
      [
        session.project_id,
        session.completed_at,
        session.walk_seq,
        session.voided_at !== null,
        sorted(rows.map(([path, directions]) => [path, [...directions].sort()])),
      ],
      [cover("session", session.id)],
    );
  }

  // Adjacency (p20-adjacency): the rows one link gives, with the columns the readers order and filter its ends by.
  const byId = new Map(facts.sessions.map((session) => [session.id, session]));
  const view = {
    projects: facts.projects.map(({ id, status, name }) => ({ id, status, name })),
    sessions: facts.sessions.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      walkSeq: row.walk_seq,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      voidedAt: row.voided_at,
      title: row.title,
    })),
    links: facts.session_links.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      relatedId: row.related_session_id,
      relation: row.relation,
      removedAt: row.removed_at,
      walkSeq: row.walk_seq,
    })),
  };
  const table = adjacencyTruth(view, { reader: "table" });
  for (const link of view.links) {
    const rows = table.filter((row) => row.split("|")[2] === String(link.walkSeq));
    if (rows.length === 0) continue;
    const ends = [link.sessionId, link.relatedId].map((id) => byId.get(id));
    put(
      `adjacency\u0000${link.id}`,
      [rows, ends.map((end) => end && [end.started_at, end.completed_at, end.voided_at, end.project_id])],
      [
        cover("session_link", link.id),
        ...ends.flatMap((end) =>
          end ? [cover("session_link_inputs", end.id), cover("project_status", end.project_id)] : [],
        ),
      ],
    );
  }

  // Search: the documents the product's indexer builds, without writing them.
  const indexer = new SearchRepository(db);
  const reads = indexer.prepareIndexReads();
  for (const [type, table, load] of [
    ["session", "sessions", "loadSession"],
    ["knowledge", "knowledge", "loadKnowledge"],
  ]) {
    for (const { id, project_id: projectId } of db.prepare(`SELECT id, project_id FROM ${table}`).all()) {
      const document = indexer[load](reads, id);
      if (!document) continue;
      const own = cover(type, id);
      put(`search-chunks\u0000${own}`, [document.projectId, document.date, sorted(document.chunks)], [own]);
      put(`search-paths\u0000${own}`, sorted(document.paths), [own, cover("project_path_inputs", projectId)]);
    }
  }
  return parts;
}

/** The parts that differ between two rebuilds, and among them those no queued key covers. */
export function uncovered(before, after, queued) {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => before.get(key)?.value !== after.get(key)?.value,
  );
  const missing = changed.filter(
    (key) => ![...(before.get(key)?.covers ?? []), ...(after.get(key)?.covers ?? [])].some((each) => queued.has(each)),
  );
  return { changed, missing };
}

export const counterOf = (db) => db.prepare("SELECT data_revision FROM change_revisions").get().data_revision;

/** The queue rows written since the counter read `after`. */
export function queuedSince(db, after) {
  const rows = db.prepare("SELECT entity_type, entity_id FROM record_changes WHERE revision > ?").all(after);
  return new Set(rows.map((row) => cover(row.entity_type, row.entity_id)));
}

/** `--without a,b`: the database as if the map had no entry for those tables. */
export function withoutEntries(db, tables) {
  for (const table of tables)
    for (const operation of ["insert", "update", "delete"])
      db.exec(`DROP TRIGGER IF EXISTS main.trg_queue_${table}_${operation}`);
}
