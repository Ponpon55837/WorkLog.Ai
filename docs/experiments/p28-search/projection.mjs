/*
 * Prototype of the `search` projection (#659 P2-8), on the real projector and schema, in tables of its own (`p28_`).
 * Not product code. `GUESS n` marks what the spec leaves open; `fault` turns on one wrong version (`run-mutants.mjs`);
 * `as` puts back what the spec says where the prototype had to differ to work at all.
 */
import { createHash } from "node:crypto";
import { orderedRows } from "./facts.mjs";
import {
  normalizePath,
  normalizeReference,
  pathBasename,
  splitMarkdownSections,
  tokenize,
} from "../../../packages/storage/dist/search-text.js";
import { resetLastInsertRowid, runFtsWrite } from "../../../packages/storage/dist/sqlite-fts.js";

export const TABLES_SQL = `
  CREATE TABLE p28_search_chunks (
    id INTEGER PRIMARY KEY, doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, project_id TEXT NOT NULL, field TEXT NOT NULL,
    heading TEXT, content TEXT NOT NULL, weight REAL NOT NULL, doc_date TEXT NOT NULL, content_hash TEXT);
  CREATE INDEX idx_p28_search_chunks_doc ON p28_search_chunks(doc_type, doc_id);
  CREATE INDEX idx_p28_search_chunks_raw_content_hash ON p28_search_chunks(project_id, content_hash, doc_date, doc_id)
    WHERE field = 'raw' AND content_hash IS NOT NULL;
  CREATE TABLE p28_search_paths (
    doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, path TEXT NOT NULL, project_id TEXT NOT NULL, basename TEXT NOT NULL,
    weight REAL NOT NULL, doc_date TEXT NOT NULL, PRIMARY KEY (doc_type, doc_id, path)) WITHOUT ROWID;
  CREATE INDEX idx_p28_search_paths_basename ON p28_search_paths(basename, doc_type);
  CREATE VIRTUAL TABLE p28_search_fts USING fts5(
    tokens, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 0');`;
export const TABLES = ["p28_search_chunks", "p28_search_paths", "p28_search_fts"];

const WEIGHTS = { title: 3, summary: 1.5, workSummary: 1.5, body: 1.5, tags: 2, changedFiles: 1, branch: 1, event: 1, references: 1, raw: 0.3 };
const CHANGED_FILES_NORMAL = 20;
const OWNER = [{ type: "doc_type", id: "doc_id" }];

const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
/** GUESS 1: bad JSON is an empty list and no skip, as today; the spec names no reason for it. */
function parsed(value) {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
const hashRaw = (content) =>
  createHash("sha256").update(content.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase()).digest("hex");

/**
 * W: the low bits of a chunk's id. `beyond`: "truncate" keeps the first 2^W chunks, "empty" is the spec's no rows at all.
 * `walkIndex` reads the Knowledge of a project by the index of walk_seq, not by one that has to be sorted for each owner.
 */
export function createSearch({ W = 12, version = 1, fault, as = "fixed", beyond = "truncate", walkIndex = false } = {}) {
  const size = 2 ** W;
  const limit = fault === "no-chunk-limit" ? Infinity : size;
  const wellFormed = (text) => (as === "written" ? text : text.toWellFormed());

  function session(db, id) {
    const row = db
      .prepare(
        `SELECT walk_seq, project_id, title, summary, work_summary_json, completed_at, git_branch, changed_files_json
         FROM sessions WHERE id = ?${fault === "keep-voided" ? "" : " AND voided_at IS NULL"}`,
      )
      .get(id);
    if (!row) return undefined;
    const chunks = [["title", null, row.title], ["summary", null, row.summary]];
    const sections = parsed(row.work_summary_json);
    if (sections && typeof sections === "object")
      for (const [name, items] of Object.entries(sections)) {
        const kept = strings(items);
        if (kept.length > 0) chunks.push(["workSummary", name, kept.join("\n")]);
      }
    const files = strings(parsed(row.changed_files_json));
    const weight = Math.min(1, CHANGED_FILES_NORMAL / Math.max(files.length, 1));
    if (files.length > 0) chunks.push(["changedFiles", null, files.join("\n"), weight]);
    if (row.git_branch) chunks.push(["branch", null, row.git_branch]);
    const events = fault === "forget-events" ? [] : orderedRows(db, "work_events", "summary", "occurred_at", id);
    if (events.length > 0) chunks.push(["event", null, events.join("\n")]);
    for (const content of orderedRows(db, "raw_snapshots", "content", "captured_at", id))
      for (const section of splitMarkdownSections(content)) chunks.push(["raw", section.heading, section.content]);
    const contexts = contextOf(db, row.project_id);
    return { row, date: row.completed_at, chunks, weight, paths: files.map((path) => normalizePath(path, contexts)).filter(Boolean) };
  }

  function knowledge(db, id) {
    const row = db
      .prepare("SELECT walk_seq, project_id, title, body, tags_json, references_json, updated_at FROM knowledge WHERE id = ?")
      .get(id);
    if (!row) return undefined;
    const tags = strings(parsed(row.tags_json));
    const references = strings(parsed(row.references_json));
    // GUESS 2: "the order of SEARCH_FIELDS", which exists nowhere: the order today's loaders push in.
    const chunks = [["title", null, row.title], ["body", null, row.body]];
    if (tags.length > 0) chunks.push(["tags", null, tags.join(" ")]);
    if (references.length > 0) chunks.push(["references", null, references.join("\n")]);
    const contexts = contextOf(db, row.project_id);
    const paths = references
      .flatMap((reference) => normalizeReference(reference, contexts))
      .filter(({ kind }) => kind === "path")
      .map(({ value }) => value);
    return { row, date: row.updated_at, chunks, weight: 1, paths };
  }

  function contextOf(db, projectId) {
    const row = db.prepare("SELECT name, root_path FROM projects WHERE id = ?").get(projectId);
    return row ? [{ name: row.name, rootPath: row.root_path }] : [];
  }

  const none = (skips) => ({ rows: { p28_search_chunks: [], p28_search_paths: [] }, ...(skips ? { skips } : {}) });

  /** One statement, whose first owner past the position is a seek; `project` confines it. */
  function step(db, table, after, limitOwners, project) {
    return db
      .prepare(`SELECT id, walk_seq FROM ${table}${walkIndex && project && table === "knowledge" ? " INDEXED BY ux_knowledge_walk_seq" : ""} WHERE walk_seq > ? ${project ? "AND project_id = ?" : ""} ORDER BY walk_seq LIMIT ?`)
      .all(after, ...(project ? [project] : []), limitOwners);
  }
  /** Sessions, then Knowledge. GUESS 3: a part with no owner left is passed in the same call, so no batch is empty. */
  function batch(db, after, limitOwners, project) {
    let part = after?.[0] ?? "S";
    let from = after ? Number(after.slice(2)) : -1;
    for (;;) {
      const [table, type] = part === "S" ? ["sessions", "session"] : ["knowledge", "knowledge"];
      const rows = step(db, table, from, limitOwners, project);
      if (rows.length > 0) {
        const next = rows.length < limitOwners && part === "K" ? null : `${part}:${rows.at(-1).walk_seq}`;
        return { owners: rows.map(({ id }) => ({ type, id })), next };
      }
      if (part === "K") return { owners: [], next: null };
      [part, from] = ["K", -1];
    }
  }

  return {
    name: "search",
    version,
    entityTypes: ["session", "knowledge", ...(fault === "forget-project-inputs" ? [] : ["project_path_inputs"])],
    tables: ["p28_search_chunks", "p28_search_paths"],
    aggregates: ["p28_search_fts"],
    sourceKeys: { session: OWNER, knowledge: OWNER },
    derive(db, owner) {
      const found = owner.type === "session" ? session(db, owner.id) : knowledge(db, owner.id);
      if (!found) return none();
      const { row, date, weight } = found;
      if (!Number.isInteger(row.walk_seq)) throw new Error("no walk_seq");
      const kept = found.chunks.filter(([, , content]) => tokenize(content).length > 0);
      const over = kept.length > limit;
      if (row.walk_seq >= 2 ** (53 - W) || (over && beyond === "empty"))
        return none([{ reason: "oversized", projectId: row.project_id }]);
      const common = { doc_type: owner.type, doc_id: owner.id, project_id: row.project_id, doc_date: date };
      const paths = new Map(found.paths.map((path) => [wellFormed(path), 0]));
      return {
        rows: {
          p28_search_chunks: kept.slice(0, limit).map(([field, heading, content, own], i) => ({
            ...common,
            id: row.walk_seq * size + i,
            field,
            heading: heading === null ? null : wellFormed(heading),
            content: wellFormed(content),
            weight: own ?? WEIGHTS[field],
            content_hash: field === "raw" ? hashRaw(content) : null,
          })),
          p28_search_paths: (fault === "repeated-paths" ? found.paths : [...paths.keys()]).map((path) => ({
            ...common,
            path,
            basename: pathBasename(path),
            weight,
          })),
        },
        ...(over ? { skips: [{ reason: "oversized", projectId: row.project_id }] } : {}),
      };
    },
    enumerate: (db, after, limitOwners) => batch(db, after, limitOwners),
    expand: (db, group, after, limitOwners) => batch(db, after, limitOwners, group.id),
    onDifference(db, table, removed, added) {
      if (table !== "p28_search_chunks") return;
      const work = new Map();
      for (const { id } of removed) work.set(id, undefined);
      for (const { id, content } of added) work.set(id, content);
      const gone = new Set(removed.map(({ id }) => id));
      const drop = db.prepare("DELETE FROM p28_search_fts WHERE rowid = ?");
      const put = db.prepare("INSERT INTO p28_search_fts (rowid, tokens) VALUES (?, ?)");
      for (const id of [...work.keys()].sort((a, b) => a - b)) {
        if (gone.has(id) && !(fault === "miss-delete" && work.get(id) === undefined)) runFtsWrite(drop, id);
        const content = work.get(id);
        if (content !== undefined && !(fault === "miss-insert" && gone.has(id))) runFtsWrite(put, id, tokenize(content).join(" "));
      }
      if (fault !== "no-rowid-reset") resetLastInsertRowid(db);
    },
  };
}
