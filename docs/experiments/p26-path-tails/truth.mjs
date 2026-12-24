// The answers, by a method that shares nothing with tails.mjs: paths are arrays of segments, every row is compared with
// every query, and the table is what splitting each stored path gives. No SQL string function, no prefix range, no
// product path function.
import { TextEncoder } from "node:util";
const encoder = new TextEncoder();

/** 1 the same segments; 0.8 one ends with the other; 0.6 the query's segments run somewhere before the stored end. */
export function strengthBySegments(stored, queried) {
  return segmentStrength(stored.split("/"), queried.split("/"));
}

function segmentStrength(long, short) {
  const runsAt = (whole, part, at) => part.every((segment, index) => whole[at + index] === segment);
  if (long.length === short.length) return runsAt(long, short, 0) ? 1 : 0;
  if (long.length < short.length) return runsAt(short, long, short.length - long.length) ? 0.8 : 0;
  if (runsAt(long, short, long.length - short.length)) return 0.8;
  for (let at = 0; at + short.length < long.length; at += 1) if (runsAt(long, short, at)) return 0.6;
  return 0;
}

export const withinBytes = (path) => encoder.encode(path).length <= 4096;

export function isIndexable(path) {
  const bytes = encoder.encode(path);
  return withinBytes(path) && !bytes.includes(0) && path.split("/").length <= 64;
}

/** Every (project, tail, head) the table must hold, as JSON keys, from the rows of search_paths. */
export function tableFromRows(rows) {
  const expected = new Set();
  const seen = new Set();
  for (const { project_id: projectId, path } of rows) {
    const key = `${projectId}\n${path}`;
    if (seen.has(key) || !isIndexable(path)) continue;
    seen.add(key);
    const segments = path.split("/");
    for (let from = 0; from < segments.length; from += 1) {
      const head = segments.slice(0, from).map((segment) => `${segment}/`);
      expected.add(JSON.stringify([projectId, segments.slice(from).join("/"), head.join("")]));
    }
  }
  return expected;
}

/** Everything a path ranking may read, loaded once. */
export function loadFacts(db) {
  const tracked = new Set(
    db
      .prepare("SELECT id, status FROM projects")
      .all()
      .filter((row) => row.status === "tracked")
      .map((row) => row.id),
  );
  const knowledge = new Map(
    db
      .prepare("SELECT id, status, kind FROM knowledge")
      .all()
      .map((row) => [row.id, row]),
  );
  const rows = db.prepare("SELECT rowid AS row, * FROM search_paths ORDER BY rowid").all();
  const byPath = new Map();
  for (const row of rows) {
    const same = byPath.get(row.path);
    if (same) same.push(row);
    else byPath.set(row.path, [row]);
  }
  const segments = [...byPath.keys()].map((path) => path.split("/"));
  return { tracked, knowledge, rows, byPath, segments };
}

function inScope(facts, options) {
  const { projectId, types, range, kind } = options;
  const statuses = options.knowledgeStatuses ?? ["active"];
  return (row) => {
    if (!facts.tracked.has(row.project_id) || (projectId !== undefined && row.project_id !== projectId)) return false;
    if (types?.length > 0 && !types.includes(row.doc_type)) return false;
    if (range?.start !== undefined && row.doc_date < range.start) return false;
    if (range?.end !== undefined && row.doc_date >= range.end) return false;
    if (row.doc_type !== "knowledge") return true;
    const item = facts.knowledge.get(row.doc_id);
    return item !== undefined && statuses.includes(item.status) && (kind === undefined || item.kind === kind);
  };
}

/**
 * Per document: the strongest row of each queried path (the first written of equals), summed over the queried paths.
 * `readable` leaves out the stored paths an incomplete answer may not have read.
 */
export function pathMatches(facts, queriedPaths, options, readable = () => true) {
  const wanted = inScope(facts, options);
  const documents = new Map();
  for (const queried of queriedPaths) {
    const best = new Map();
    const wantedSegments = queried.split("/");
    let at = 0;
    for (const rows of facts.byPath.values()) {
      const strength = segmentStrength(facts.segments[at++], wantedSegments);
      if (strength === 0 || !readable(rows[0].path)) continue;
      for (const row of rows) {
        if (!wanted(row)) continue;
        const key = `${row.doc_type}:${row.doc_id}`;
        const value = strength * row.weight;
        const known = best.get(key);
        if (!known || value > known.value || (value === known.value && row.row < known.row.row))
          best.set(key, { value, row });
      }
    }
    for (const [key, { value, row }] of best) {
      const document = documents.get(key) ?? { score: 0, paths: new Set() };
      document.score += value * 4;
      document.paths.add(row.path);
      documents.set(key, document);
    }
  }
  return documents;
}
