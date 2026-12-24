// Prototype of the `record_refs` projection (#659, P2-5): run by the real framework, on the real schema, never in the
// product's list. `literal: true` follows the spec word for word; the default carries the fixes the README argues for.
import { Buffer } from "node:buffer";
import { issueSpansIn } from "../../../packages/storage/dist/outstanding-item-relevance.js";

export const B = 1_048_576;
export const K = 10_000;

export const DDL = `
CREATE TABLE record_refs (
  src_type TEXT NOT NULL CHECK (src_type IN ('knowledge_page', 'report', 'outstanding_item')),
  src_id   TEXT NOT NULL,
  dst_id   TEXT NOT NULL,
  PRIMARY KEY (src_type, src_id, dst_id)
) WITHOUT ROWID;
CREATE INDEX idx_record_refs_dst ON record_refs(dst_id, src_type, src_id);`;

export const issueKey = (projectId, number) => `${projectId}#${number}`;

/** Per owner type, in the order `enumerate` walks them: its table and the column the references are in. */
const SOURCES = [
  { type: "knowledge_page", table: "knowledge_pages", column: "sections_json" },
  { type: "report", table: "report_summaries", column: "source_session_ids_json" },
  { type: "outstanding_item", table: "outstanding_items", column: "text", more: ", status" },
];

/**
 * @param literal the spec as written: an id with a lone surrogate is kept, a closed item's text is measured, and K is
 *   compared only after every number was expanded.
 */
export function recordRefs({ version = 1, literal = false, k = K, b = B, change = (definition) => definition } = {}) {
  const usable = (id) => typeof id === "string" && id.length >= 1 && (literal || id.isWellFormed());

  /** Adds the usable ids of a list; false when something in it was passed over. */
  function addIds(found, list) {
    let whole = true;
    for (const id of list) {
      if (usable(id)) found.add(id);
      else whole = false;
    }
    return whole;
  }

  function listOf(json, reasons) {
    if (typeof json !== "string") return reasons.add("invalid_json") && [];
    let value;
    try {
      value = JSON.parse(json);
    } catch {
      return reasons.add("invalid_json") && [];
    }
    if (value === null) return reasons.add("json_null") && [];
    return Array.isArray(value) ? value : reasons.add("invalid_json") && [];
  }

  const targets = {
    knowledge_page(row, reasons) {
      const found = new Set();
      for (const section of listOf(row.value, reasons)) {
        const ids = section?.sourceSessionIds;
        if (!Array.isArray(ids) || !addIds(found, ids)) reasons.add("invalid_json");
      }
      return found;
    },
    report(row, reasons) {
      const found = new Set();
      if (!addIds(found, listOf(row.value, reasons))) reasons.add("invalid_json");
      return found;
    },
    outstanding_item(row, reasons) {
      const found = new Set();
      if (row.status !== "pending") return found;
      if (typeof row.value !== "string") return reasons.add("invalid_json") && found;
      for (const [first, last] of issueSpansIn(row.value))
        for (let number = first; number <= last; number += 1) {
          found.add(issueKey(row.project_id, number));
          if (!literal && found.size > k) return found;
        }
      return found;
    },
  };

  const definition = {
    name: "record_refs",
    version,
    entityTypes: SOURCES.map(({ type }) => type),
    tables: ["record_refs"],
    aggregates: [],
    sourceKeys: Object.fromEntries(SOURCES.map(({ type }) => [type, [{ type: "src_type", id: "src_id" }]])),
    derive(db, { type, id }) {
      const { table, column, more = "" } = SOURCES.find((source) => source.type === type);
      const row = db
        .prepare(
          `SELECT project_id${more}, octet_length(${column}) AS bytes,
             CASE WHEN octet_length(${column}) <= ${b} THEN ${column} END AS value FROM ${table} WHERE id = ?`,
        )
        .get(id);
      if (!row) return { rows: { record_refs: [] } };
      const result = (found, reasons) => ({
        rows: { record_refs: [...found].map((dst) => ({ src_type: type, src_id: id, dst_id: dst })) },
        skips: [...reasons].map((reason) => ({ reason, projectId: row.project_id })),
      });
      const closed = !literal && row.status !== undefined && row.status !== "pending";
      if (closed) return result([], []);
      if (row.bytes > b) return result([], ["oversized"]);
      const reasons = new Set();
      const found = targets[type](row, reasons);
      return found.size > k ? result([], ["oversized"]) : result(found, reasons);
    },
    enumerate(db, after, limit) {
      const cut = after === null ? -1 : after.indexOf(":");
      let at = after === null ? 0 : Number(after.slice(0, cut));
      // No position yet is `null`, not "": an owner whose id is the empty string comes after it.
      let last = after === null ? null : after.slice(cut + 1);
      const owners = [];
      for (; at < SOURCES.length; at += 1, last = null) {
        const { type, table } = SOURCES[at];
        const rows = db
          .prepare(`SELECT id FROM ${table} ${last === null ? "" : "WHERE id > ?"} ORDER BY id LIMIT ?`)
          .all(...(last === null ? [] : [last]), limit - owners.length);
        for (const { id } of rows) if (id !== null) owners.push({ type, id });
        if (owners.length === limit) return { owners, next: `${at}:${rows.at(-1).id}` };
      }
      return { owners, next: null };
    },
  };
  return change(definition);
}

/** The three reads. Each is one range of `idx_record_refs_dst` in `src_id` order; the owner's row is joined by key. */
export const READS = {
  candidates: `SELECT src_id FROM record_refs WHERE dst_id = ? AND src_type = ? AND src_id > ? ORDER BY src_id LIMIT ?`,
  pages: `SELECT p.id, p.slug, p.title FROM record_refs AS r
     CROSS JOIN knowledge_pages AS p ON p.id = r.src_id
     WHERE r.dst_id = ? AND r.src_type = 'knowledge_page' AND p.project_id = ? AND p.version > 0`,
};

export function complete(db, isCurrent, definition, type, projectIds) {
  if (!isCurrent(db, definition)) return false;
  return !db
    .prepare(
      `SELECT 1 FROM projection_skips WHERE name = 'record_refs' AND entity_type = ?
       AND (project_id IS NULL OR project_id IN (SELECT value FROM json_each(?))) LIMIT 1`,
    )
    .get(type, JSON.stringify(projectIds));
}

/** 7a-1: what `pagesCitingSessions` answers. */
export function pagesCiting(db, projectId, sessionIds) {
  const read = db.prepare(READS.pages);
  const pages = new Map();
  for (const id of sessionIds) for (const page of read.all(id, projectId)) pages.set(page.id, page);
  return [...pages.values()].sort((a, b) => Buffer.compare(Buffer.from(a.slug), Buffer.from(b.slug)));
}

/** Every owner of a type that refers to a target, page by page: 7a-2 (reports) and 7c (items). */
export function candidates(db, dstId, type, limit = 200) {
  const read = db.prepare(READS.candidates);
  const found = [];
  for (let after = ""; ;) {
    const rows = read.all(dstId, type, after, limit);
    found.push(...rows.map((row) => row.src_id));
    if (rows.length < limit) return found;
    after = rows.at(-1).src_id;
  }
}
