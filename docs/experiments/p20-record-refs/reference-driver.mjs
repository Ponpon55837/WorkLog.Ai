// The designed table kept up to date owner by owner: TEMP triggers mark the owner of a changed fact row, `step` derives
// that owner again in SQL. The stored database is not changed. A formal projection adds a driver with these methods.
import { issueSpansIn } from "../../../packages/storage/dist/outstanding-item-relevance.js"; // Not exported by the root.
import { World } from "./world.mjs";

/** Owners named by their row id: src_type, and whether a role of that src_type belongs to them. */
const ROW_OWNERS = {
  knowledge: "knowledge",
  knowledge_pages: "knowledge_page",
  report_summaries: "report",
  knowledge_candidates: "candidate",
  knowledge_feedback: "feedback",
  outstanding_items: "outstanding_item",
};
const REPORT_SECTIONS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"];

const SCHEMA = `
  CREATE TEMP TABLE record_refs (
    src_type TEXT NOT NULL, src_id TEXT NOT NULL, role TEXT NOT NULL, slot TEXT NOT NULL,
    dst_type TEXT NOT NULL, dst_id TEXT NOT NULL, project_id TEXT, dst_seen_version TEXT,
    PRIMARY KEY (src_type, src_id, role, slot, dst_type, dst_id)
  ) WITHOUT ROWID;
  CREATE INDEX temp.record_refs_to ON record_refs (dst_type, dst_id, role, src_type, src_id);
  CREATE INDEX temp.record_refs_project ON record_refs (project_id, dst_type, role, dst_id);
  CREATE TEMP TABLE ref_dirty (owner TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (owner, key)) WITHOUT ROWID;`;

/** Not INSERT OR IGNORE: an outer statement's conflict rule replaces the one written in a trigger. */
const mark = (owner, key, from = "") =>
  `INSERT INTO ref_dirty SELECT '${owner}', ${key} ${from || "WHERE 1"}
   AND NOT EXISTS (SELECT 1 FROM ref_dirty WHERE owner = '${owner}' AND key = ${key});`;
/** A deleted link leaves only what the mark holds, so its mark is its two Sessions and not its id. */
const pair = (row) => `json_array(${row}.session_id, ${row}.related_session_id)`;

function triggersSql() {
  const on = (event, table, body, when = "") =>
    `CREATE TEMP TRIGGER refs_${table}_${event.split(" ")[0]} AFTER ${event} ON main.${table} ${when} BEGIN ${body} END;`;
  const all = Object.keys(ROW_OWNERS).flatMap((table) => [
    on("INSERT", table, mark(table, "NEW.id")),
    on("UPDATE", table, mark(table, "NEW.id")),
    on("DELETE", table, mark(table, "OLD.id")),
  ]);
  all.push(on("INSERT", "session_links", mark("session_links", pair("NEW"))));
  all.push(on("UPDATE", "session_links", mark("session_links", pair("OLD")) + mark("session_links", pair("NEW"))));
  all.push(on("DELETE", "session_links", mark("session_links", pair("OLD"))));
  // A link has no project of its own: the Session's project is part of its edge.
  const outgoing = mark("session_links", pair("l"), "FROM session_links l WHERE l.session_id = NEW.id");
  all.push(on("UPDATE OF project_id", "sessions", outgoing));
  return all.join("\n");
}

const sources = (json) =>
  `json_each(CASE WHEN json_type(${json}, '$.sourceSessionIds') = 'array' THEN ${json} ELSE '[]' END, '$.sourceSessionIds') c`;
const blocks = (column) => `json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END) b`;
const isObject = "b.type = 'object'";
const isId = (value) => `${value}.type = 'text' AND ${value}.value <> ''`;
const block = "CASE WHEN b.type = 'object' THEN b.value ELSE '{}' END";
const isList = (column) => `json_type(CASE WHEN json_valid(${column}) THEN ${column} ELSE 'null' END) = 'array'`;

/** Each owner's edges: role, slot, dst_type, dst_id, project_id. */
const DERIVE = {
  knowledge: `
    SELECT 'source', '', 'session', session_id, project_id FROM knowledge WHERE id = :key AND session_id <> ''
    UNION SELECT 'supersedes', '', 'knowledge', supersedes_id, project_id FROM knowledge
      WHERE id = :key AND supersedes_id <> ''`,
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
  session_links: `SELECT CASE l.relation WHEN 'continues' THEN 'link_continues' ELSE 'link_related' END, '', 'session',
      l.related_session_id, s.project_id
    FROM session_links l JOIN sessions s ON s.id = l.session_id
    WHERE l.session_id = :key ->> 0 AND l.related_session_id = :key ->> 1 AND l.removed_at IS NULL`,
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
      dstSeenVersion: row.dst_seen_version,
    }));
    return { outcome: "ok", pending: this.#pending(), edges };
  }

  /** One item per (role, source); the cursor is that key, which no edit of the source changes (a slot can move). */
  refsTo({ dstType, dstId, limit, cursor }) {
    const after = cursor === undefined ? ["", "", ""] : JSON.parse(cursor);
    const items = this.#db
      .prepare(
        `SELECT role, src_type, src_id, project_id, json_group_array(slot ORDER BY slot) AS slots FROM record_refs
         WHERE dst_type = ? AND dst_id = ? AND (role, src_type, src_id) > (?, ?, ?)
         GROUP BY role, src_type, src_id ORDER BY role, src_type, src_id LIMIT ?`,
      )
      .all(dstType, dstId, ...after, limit + 1);
    const totals = this.#db
      .prepare(
        `SELECT COUNT(*) AS edges, COUNT(DISTINCT json_array(role, src_type, src_id)) AS refs,
           COUNT(DISTINCT json_array(src_type, src_id)) AS sources
         FROM record_refs WHERE dst_type = ? AND dst_id = ?`,
      )
      .get(dstType, dstId);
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

  close() {
    this.world.close();
  }

  #pending() {
    return this.#db.prepare("SELECT COUNT(*) AS n FROM ref_dirty").get().n;
  }

  #derive(owner, key) {
    const srcType = ROW_OWNERS[owner] ?? "session";
    const isLink = owner === "session_links";
    const srcId = isLink ? JSON.parse(key)[0] : key;
    const roles = isLink ? "role IN ('link_related', 'link_continues') AND dst_id = ?" : "?";
    this.#db
      .prepare(`DELETE FROM record_refs WHERE src_type = ? AND src_id = ? AND ${roles}`)
      .run(srcType, srcId, isLink ? JSON.parse(key)[1] : 1);
    this.#db
      .prepare(
        `INSERT INTO record_refs SELECT ?, ?, column1, column2, column3, column4, column5, NULL FROM (
        WITH derived (column1, column2, column3, column4, column5) AS (${DERIVE[owner]}) SELECT * FROM derived)`,
      )
      .run({ key }, srcType, srcId);
    if (owner === "outstanding_items") this.#deriveIssues(key);
    this.#db.prepare("DELETE FROM ref_dirty WHERE owner = ? AND key = ?").run(owner, key);
  }

  #deriveIssues(id) {
    const item = this.#db.prepare("SELECT text, project_id FROM outstanding_items WHERE id = ?").get(id);
    const numbers = new Set();
    for (const [first, last] of item ? issueSpansIn(item.text) : [])
      for (let number = first; number <= last; number += 1) numbers.add(number);
    const insert = this.#db.prepare(
      "INSERT INTO record_refs VALUES ('outstanding_item', ?, 'issue', '', 'issue', ?, ?, NULL)",
    );
    for (const number of numbers) insert.run(id, `#${number}`, item.project_id);
  }
}
