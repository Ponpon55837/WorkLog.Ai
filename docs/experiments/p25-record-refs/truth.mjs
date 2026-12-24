// The rows and skips `record_refs` must hold, from the fact rows alone. Written apart from the projection: no code of
// projection.mjs or of the product is used, and issue numbers are read by a character scanner instead of the patterns.
import { Buffer } from "node:buffer";

const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 10_000;

const digit = (char) => char >= "0" && char <= "9";
const word = (char) => char !== undefined && /^[A-Za-z0-9_]$/.test(char);
const space = (char) => char !== undefined && /^\s$/.test(char);

function digitsAt(text, at) {
  let end = at;
  while (end < text.length && digit(text[end])) end += 1;
  return end > at && end - at <= 7 && !word(text[end]) ? { value: Number(text.slice(at, end)), end } : null;
}
const decimalFollows = (text, end) => text[end] === "." && text[end + 1] !== undefined && digit(text[end + 1]);
const hashAt = (text, at) => text[at] === "#" && !word(text[at - 1]) && text[at - 1] !== "&";

export function issuesOf(text) {
  const numbers = new Set();
  let rangeFrom = 0; // A range starts at or after the end of the one before.
  for (let at = 0; at < text.length; at += 1) {
    for (const path of ["/issues/", "/pull/"])
      if (text.startsWith(path, at)) {
        const found = digitsAt(text, at + path.length);
        if (found) numbers.add(found.value);
      }
    if (!hashAt(text, at)) continue;
    const first = digitsAt(text, at + 1);
    if (!first) continue;
    if (!decimalFollows(text, first.end)) numbers.add(first.value);
    if (at < rangeFrom) continue;
    let next = first.end;
    while (space(text[next])) next += 1;
    if (!["-", "–", "—", "~", "～"].includes(text[next])) continue;
    next += 1;
    while (space(text[next])) next += 1;
    if (text[next] !== "#") continue;
    const last = digitsAt(text, next + 1);
    if (!last || decimalFollows(text, last.end)) continue;
    rangeFrom = last.end;
    if (last.value - first.value <= 50) for (let n = first.value; n <= last.value; n += 1) numbers.add(n);
  }
  return numbers;
}

function truthOf(type, row, value) {
  const none = (...reasons) => ({ found: new Set(), reasons: new Set(reasons) });
  if (type === "outstanding_item" && row.status !== "pending") return none();
  if ((typeof value === "string" ? Buffer.byteLength(value) : value.byteLength) > MAX_BYTES) return none("oversized");
  if (typeof value !== "string") return none("invalid_json");
  const result = none();
  if (type === "outstanding_item") {
    for (const number of issuesOf(value)) result.found.add(row.project_id + "#" + number);
  } else {
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      return none("invalid_json");
    }
    if (parsed === null) return none("json_null");
    if (!Array.isArray(parsed)) return none("invalid_json");
    const lists = type === "report" ? [parsed] : parsed.map((section) => section?.sourceSessionIds);
    for (const list of lists) {
      if (!Array.isArray(list)) {
        result.reasons.add("invalid_json");
        continue;
      }
      for (const id of list) {
        // A string with half a surrogate pair is no text SQLite can hold, so no stored id equals it.
        if (typeof id === "string" && id !== "" && Buffer.from(id).toString() === id) result.found.add(id);
        else result.reasons.add("invalid_json");
      }
    }
  }
  return result.found.size > MAX_ROWS ? none("oversized") : result;
}

const OWNERS = [
  ["knowledge_page", "knowledge_pages", "sections_json"],
  ["report", "report_summaries", "source_session_ids_json"],
  ["outstanding_item", "outstanding_items", "text"],
];

const line = (...parts) => JSON.stringify(parts);

/** `{ rows, skips }`, each a sorted list of lines, comparable with `stored`. */
export function truth(db) {
  const rows = [];
  const skips = [];
  for (const [type, table, column] of OWNERS)
    for (const row of db.prepare(`SELECT * FROM ${table}`).all()) {
      const { found, reasons } = truthOf(type, row, row[column]);
      for (const dst of found) rows.push(line(type, row.id, dst));
      for (const reason of reasons) skips.push(line(type, row.id, reason, row.project_id));
    }
  return { rows: rows.sort(), skips: skips.sort() };
}

export function stored(db) {
  return {
    rows: db
      .prepare("SELECT src_type AS a, src_id AS b, dst_id AS c FROM record_refs")
      .all()
      .map((row) => line(row.a, row.b, row.c))
      .sort(),
    skips: db
      .prepare(
        "SELECT entity_type AS a, entity_id AS b, reason AS c, project_id AS d FROM projection_skips WHERE name = 'record_refs'",
      )
      .all()
      .map((row) => line(row.a, row.b, row.c, row.d))
      .sort(),
  };
}

/** Undefined when equal, or the first few lines only one side has. */
export function difference(db) {
  const want = truth(db);
  const have = stored(db);
  for (const part of ["rows", "skips"]) {
    const wanted = new Set(want[part]);
    const held = new Set(have[part]);
    const missing = want[part].filter((each) => !held.has(each)).slice(0, 3);
    const extra = have[part].filter((each) => !wanted.has(each)).slice(0, 3);
    if (missing.length + extra.length > 0) return { part, missing, extra };
  }
  return undefined;
}
