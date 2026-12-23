// The designed table kept up to date owner by owner: TEMP triggers mark the owner of a changed fact row, `step` derives
// that owner again in SQL. The stored database is not changed. A formal projection adds a driver with these methods.
import { issueSpansIn } from "../../../packages/storage/dist/outstanding-item-relevance.js"; // Not exported by the root.
import { World } from "./world.mjs";

/** Each owner table and its src_type. Every owner is one row, named by its id: a mark is (table, id). */
const ROW_OWNERS = {
  knowledge: "knowledge",
  knowledge_pages: "knowledge_page",
  report_summaries: "report",
  knowledge_candidates: "candidate",
  knowledge_feedback: "feedback",
  outstanding_items: "outstanding_item",
  outstanding_item_events: "item_event",
  outstanding_cleanup_proposal_evidence: "cleanup_evidence",
  session_links: "session_link",
};
const REPORT_SECTIONS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"];

const SCHEMA = `
  CREATE TEMP TABLE record_refs (
    src_type TEXT NOT NULL, src_id TEXT NOT NULL, role TEXT NOT NULL, slot TEXT NOT NULL,
    dst_type TEXT NOT NULL, dst_id TEXT NOT NULL, project_id TEXT,
    PRIMARY KEY (src_type, src_id, role, slot, dst_type, dst_id)
  ) WITHOUT ROWID;
  CREATE INDEX temp.record_refs_to ON record_refs (dst_type, dst_id, role, src_type, src_id);
  CREATE INDEX temp.record_refs_project ON record_refs (project_id, dst_type, role, dst_id);
  CREATE TEMP TABLE ref_dirty (owner TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (owner, key)) WITHOUT ROWID;
  CREATE TEMP TABLE ref_writes (inserted INTEGER NOT NULL, deleted INTEGER NOT NULL);
  INSERT INTO ref_writes VALUES (0, 0);
  CREATE TEMP TRIGGER refs_count_insert AFTER INSERT ON record_refs
    BEGIN UPDATE ref_writes SET inserted = inserted + 1; END;
  CREATE TEMP TRIGGER refs_count_delete AFTER DELETE ON record_refs
    BEGIN UPDATE ref_writes SET deleted = deleted + 1; END;`;

/** Not INSERT OR IGNORE: an outer statement's conflict rule replaces the one written in a trigger. */
const mark = (owner, key) =>
  `INSERT INTO ref_dirty SELECT '${owner}', ${key}
   WHERE NOT EXISTS (SELECT 1 FROM ref_dirty WHERE owner = '${owner}' AND key = ${key});`;

function triggersSql() {
  const on = (event, table, body) =>
    `CREATE TEMP TRIGGER refs_${table}_${event} AFTER ${event} ON main.${table} BEGIN ${body} END;`;
  const all = Object.keys(ROW_OWNERS).flatMap((table) => [
    on("INSERT", table, mark(table, "NEW.id")),
    on("UPDATE", table, mark(table, "OLD.id") + mark(table, "NEW.id")),
    on("DELETE", table, mark(table, "OLD.id")),
  ]);
  return all.join("\n");
}

const sources = (json) =>
  `json_each(CASE WHEN json_type(${json}, '$.sourceSessionIds') = 'array' THEN ${json} ELSE '[]' END, '$.sourceSessionIds') c`;
const blocks = (column) => `json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END) b`;
const isObject = "b.type = 'object'";
const isId = (value) => `${value}.type = 'text' AND ${value}.value <> ''`;
const block = "CASE WHEN b.type = 'object' THEN b.value ELSE '{}' END";
const isList = (column) => `json_type(CASE WHEN json_valid(${column}) THEN ${column} ELSE 'null' END) = 'array'`;

/** f of each owner row: role, slot, dst_type, dst_id, project_id. Each query reads that one row and no other. */
const DERIVE = {
  knowledge: `
    SELECT 'source', '', 'session', session_id, project_id FROM knowledge WHERE id = :key AND session_id <> ''
    UNION SELECT 'supersedes', '', 'knowledge', supersedes_id, project_id FROM knowledge
      WHERE id = :key AND supersedes_id <> ''
    UNION SELECT 'knowledge_confirmer', '', 'session', last_confirmed_session_id, project_id FROM knowledge
      WHERE id = :key AND last_confirmed_session_id <> ''`,
  knowledge_pages: `
    SELECT DISTINCT 'section_source', CAST(b.key AS TEXT), 'session', c.value, p.project_id
    FROM knowledge_pages p, ${blocks("p.sections_json")}, ${sources(block)}
    WHERE p.id = :key AND ${isList("p.sections_json")} AND ${isObject} AND ${isId("c")}`,
  report_summaries: [
    `SELECT DISTINCT 'summary_source', '', 'session', b.value, r.project_id
     FROM report_summaries r, ${blocks("r.source_session_ids_json")}
     WHERE r.id = :key AND ${isList("r.source_session_ids_json")} AND ${isId("b")}`,
    ...REPORT_SECTIONS.map(
      (section) => `SELECT DISTINCT 'section_source', '${section}:' || b.key, 'session', c.value, r.project_id
     FROM report_summaries r, ${blocks(`r.${section}_json`)}, ${sources(block)}
     WHERE r.id = :key AND ${isList(`r.${section}_json`)} AND ${isObject} AND ${isId("c")}`,
    ),
  ].join(" UNION ALL "),
  knowledge_candidates: `SELECT 'candidate_source', '', 'session', session_id, project_id FROM knowledge_candidates
    WHERE id = :key AND session_id <> ''`,
  knowledge_feedback: `SELECT 'feedback_evidence', '', 'session', session_id, project_id FROM knowledge_feedback
    WHERE id = :key AND session_id <> '' AND reversed_at IS NULL`,
  outstanding_items: `SELECT 'source', '', 'session', source_session_id, project_id FROM outstanding_items
    WHERE id = :key`,
  outstanding_item_events: `SELECT 'item_closer', '', 'session', actor_session_id, project_id
    FROM outstanding_item_events
    WHERE id = :key AND to_status <> 'pending' AND source = 'agent' AND actor_session_id <> ''`,
  outstanding_cleanup_proposal_evidence: `SELECT 'cleanup_evidence', '', 'session', session_id, project_id
    FROM outstanding_cleanup_proposal_evidence WHERE id = :key`,
  session_links: `
    SELECT 'link_from_' || relation, '', 'session', session_id, NULL FROM session_links
      WHERE id = :key AND removed_at IS NULL
    UNION ALL SELECT 'link_to_' || relation, '', 'session', related_session_id, NULL FROM session_links
      WHERE id = :key AND removed_at IS NULL`,
};
const TARGET_TABLE = { session: "sessions", knowledge: "knowledge" };

export class Driver {
  name = "reference";
  #db;

  constructor() {
    this.world = new World();
    this.#db = this.world.db;
    this.#db.exec(SCHEMA);
    this.#db.exec(triggersSql());
  }

  static open() {
    return new Driver();
  }

  writeFact(fact) {
    return { outcome: this.world.apply(fact) };
  }

  /** Derives up to `limit` marked owners. */
  step(limit = 10) {
    const marks = this.#db.prepare("SELECT owner, key FROM ref_dirty LIMIT ?").all(limit);
    for (const { owner, key } of marks) this.#derive(owner, key);
    return { outcome: "ok", pending: this.#pending() };
  }

  snapshot() {
    const rows = this.#db.prepare("SELECT * FROM record_refs").all();
    const edges = rows.map((row) => ({
      srcType: row.src_type,
      srcId: row.src_id,
      role: row.role,
      slot: row.slot,
      dstType: row.dst_type,
      dstId: row.dst_id,
      projectId: row.project_id,
    }));
    return { outcome: "ok", pending: this.#pending(), edges };
  }

  /**
   * One item per (role, source); the cursor is that key, which no edit of the source changes (a slot can move).
   * An issue is (projectId, `#N`), so only an issue target is filtered by project.
   */
  refsTo({ dstType, dstId, projectId, limit, cursor }) {
    const after = cursor === undefined ? ["", "", ""] : JSON.parse(cursor);
    const scope = dstType === "issue" ? " AND project_id IS ?" : "";
    const where = dstType === "issue" ? [dstType, dstId, projectId] : [dstType, dstId];
    const items = this.#db
      .prepare(
        `SELECT role, src_type, src_id, project_id, json_group_array(slot ORDER BY slot) AS slots FROM record_refs
         WHERE dst_type = ? AND dst_id = ?${scope} AND (role, src_type, src_id) > (?, ?, ?)
         GROUP BY role, src_type, src_id ORDER BY role, src_type, src_id LIMIT ?`,
      )
      .all(...where, ...after, limit + 1);
    const totals = this.#db
      .prepare(
        `SELECT COUNT(*) AS edges, COUNT(DISTINCT json_array(role, src_type, src_id)) AS refs,
           COUNT(DISTINCT json_array(src_type, src_id)) AS sources
         FROM record_refs WHERE dst_type = ? AND dst_id = ?${scope}`,
      )
      .get(...where);
    const table = TARGET_TABLE[dstType];
    const target = table && this.#db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(dstId);
    const live = target && !target.voided_at && target.status !== "archived";
    const shown = items.slice(0, limit);
    const last = shown.at(-1);
    return {
      outcome: "ok",
      target: !table ? "external" : !target ? "missing" : live ? "live" : "inactive",
      totals: { edges: totals.edges, references: totals.refs, sources: totals.sources },
      items: shown.map((row) => ({
        role: row.role,
        srcType: row.src_type,
        srcId: row.src_id,
        projectId: row.project_id,
        crossProject: Boolean(target) && row.project_id !== null && row.project_id !== target.project_id,
        slots: JSON.parse(row.slots),
      })),
      nextCursor: items.length > limit ? JSON.stringify([last.role, last.src_type, last.src_id]) : undefined,
    };
  }

  /** Rows written to record_refs since the driver opened. */
  writes() {
    return { ...this.#db.prepare("SELECT inserted, deleted FROM ref_writes").get() };
  }

  close() {
    this.world.close();
  }

  #pending() {
    return this.#db.prepare("SELECT COUNT(*) AS n FROM ref_dirty").get().n;
  }

  /** Replaces the edges of one owner row by f(that row); a row that is gone leaves none. */
  #derive(owner, key) {
    const srcType = ROW_OWNERS[owner];
    this.#db.prepare("DELETE FROM record_refs WHERE src_type = ? AND src_id = ?").run(srcType, key);
    this.#db
      .prepare(
        `INSERT INTO record_refs SELECT ?, ?, column1, column2, column3, column4, column5 FROM (
        WITH derived (column1, column2, column3, column4, column5) AS (${DERIVE[owner]}) SELECT * FROM derived)`,
      )
      .run({ key }, srcType, key);
    if (owner === "outstanding_items") this.#deriveIssues(key);
    this.#db.prepare("DELETE FROM ref_dirty WHERE owner = ? AND key = ?").run(owner, key);
  }

  #deriveIssues(id) {
    const item = this.#db.prepare("SELECT text, project_id FROM outstanding_items WHERE id = ?").get(id);
    const numbers = new Set();
    for (const [first, last] of item ? issueSpansIn(item.text) : [])
      for (let number = first; number <= last; number += 1) numbers.add(number);
    const insert = this.#db.prepare(
      "INSERT INTO record_refs VALUES ('outstanding_item', ?, 'issue', '', 'issue', ?, ?)",
    );
    for (const number of numbers) insert.run(id, `#${number}`, item.project_id);
  }
}
