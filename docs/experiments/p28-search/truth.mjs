/*
 * What the index must be, computed straight from the fact tables: no code of the projection, of the product's index or
 * of `search-text.ts`. Written from the spec and the documented rules of today's index, in another shape.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER = /[\p{L}\p{N}]/u;

/** A scan by character: a run of CJK gives its pairs, a run of other letters itself and its camel-case parts. */
export function tokens(text) {
  const chars = [...text.normalize("NFKC")];
  const out = [];
  const isWord = (c) => c !== undefined && LETTER.test(c) && !CJK.test(c);
  for (let i = 0; i < chars.length;) {
    const before = chars[i - 1];
    const open = !(isWord(before) || before === "+" || before === "#");
    const symbol = !open ? undefined
      : /^c$/i.test(chars[i]) && chars[i + 1] === "+" && chars[i + 2] === "+" ? ["cplusplus", 3]
      : /^[cf]$/i.test(chars[i]) && chars[i + 1] === "#" ? [`${chars[i].toLowerCase()}sharp`, 2]
      : undefined;
    const after = symbol && chars[i + symbol[1]];
    if (symbol && !(after === "+" || after === "#" || (isWord(after) && /\p{L}/u.test(after)))) {
      out.push(symbol[0]);
      i += symbol[1];
      continue;
    }
    if (CJK.test(chars[i])) {
      let end = i;
      while (end < chars.length && CJK.test(chars[end])) end += 1;
      if (end - i === 1) out.push(chars[i]);
      for (let k = i; k < end - 1; k += 1) out.push(chars[k] + chars[k + 1]);
      i = end;
    } else if (isWord(chars[i])) {
      let end = i;
      while (isWord(chars[end])) end += 1;
      const word = chars.slice(i, end);
      if (word.join("").toLowerCase().length >= 2) out.push(word.join("").toLowerCase());
      const upper = (c) => c !== undefined && /\p{Lu}/u.test(c);
      const lower = (c) => c !== undefined && /\p{Ll}/u.test(c);
      const parts = [[word[0]]];
      for (let k = 1; k < word.length; k += 1) {
        const cut = (upper(word[k]) && (lower(word[k - 1]) || /\p{N}/u.test(word[k - 1]))) || (upper(word[k - 1]) && upper(word[k]) && lower(word[k + 1]));
        if (cut) parts.push([]);
        parts.at(-1).push(word[k]);
      }
      if (parts.length > 1) for (const part of parts) if (part.join("").length >= 2) out.push(part.join("").toLowerCase());
      i = end;
    } else i += 1;
  }
  return out;
}

const jsonStrings = (text) => {
  try {
    const value = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
};

/** A path as the index spells it: lower case, forward slashes, no `./`, line suffix, project root or project name. */
export function pathKey(raw, { name, root_path: root }) {
  let path = raw.trim().split("\\").join("/");
  if (path.startsWith("./")) path = path.slice(2);
  const lines = path.split(/(?<=[\n\r\u2028\u2029])/u);
  const last = lines.pop() ?? "";
  path = (lines.join("") + last.replace(/#l\d.*$/isu, "")).replace(/:\d+(:\d+)?$/u, "").toLowerCase();
  const bare = root.split("\\").join("/").replace(/\/+$/u, "").toLowerCase();
  if (bare && (path === bare || path.startsWith(`${bare}/`))) path = path.slice(bare.length + 1);
  else if (name && path.startsWith(`${name.toLowerCase()}/`)) path = path.slice(name.length + 1);
  while (path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

const referencePaths = (references, project) =>
  references
    .flatMap((text) => text.split(/\s+|[(),]|@(?=[0-9a-f]{7,40}\b)/iu))
    .map((part) => part.trim())
    .filter((part) => part && !/^[0-9a-f]{7,40}$/iu.test(part) && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(part) && /[/\\.]/u.test(part))
    .map((part) => pathKey(part, project))
    .filter(Boolean);

function sections(markdown) {
  const out = [{ heading: "", lines: [] }];
  let fenced = false;
  for (const line of markdown.split("\n").map((each) => each.replace(/\r$/u, ""))) {
    if (/^\s{0,3}(```|~~~)/u.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) out.push({ heading: heading[1], lines: [] });
    out.at(-1).lines.push(line);
  }
  return out.map(({ heading, lines }) => ({ heading, content: lines.join("\n").trim() })).filter(({ content }) => content);
}

const utf8 = (text) => (text === null ? null : Buffer.from(text, "utf8").toString("utf8"));

/** The rows of both tables and the skips. `W` fixes the ids and where a document is cut. */
export function truth(db, { W }) {
  const projects = new Map(db.prepare("SELECT id, name, root_path FROM projects").all().map((row) => [row.id, row]));
  const chunks = [];
  const paths = [];
  const skips = [];
  const add = (type, row, date, texts, own, weight) => {
    const kept = texts.filter(({ content }) => tokens(content).length > 0);
    if (kept.length > 2 ** W) skips.push({ entity_type: type, entity_id: row.id, reason: "oversized", project_id: row.project_id });
    kept.slice(0, 2 ** W).forEach(({ field, heading = null, content, weight: w }, i) =>
      chunks.push({
        id: row.walk_seq * 2 ** W + i, doc_type: type, doc_id: row.id, project_id: row.project_id, field,
        heading: utf8(heading), content: utf8(content), weight: w, doc_date: date,
        content_hash: field === "raw" ? createHash("sha256").update(content.normalize("NFKC").split(/\s+/u).join(" ").trim().toLowerCase()).digest("hex") : null,
      }));
    for (const path of new Set(own.map(utf8)))
      paths.push({ doc_type: type, doc_id: row.id, path, project_id: row.project_id, basename: path.split("/").at(-1), weight, doc_date: date });
  };
  for (const row of db.prepare("SELECT * FROM sessions WHERE voided_at IS NULL").all()) {
    let summary = {};
    try {
      summary = JSON.parse(row.work_summary_json ?? "{}") ?? {};
    } catch {
      // Read as nothing, like today.
    }
    const files = jsonStrings(row.changed_files_json);
    const share = files.length > 20 ? 20 / files.length : 1;
    const events = db.prepare("SELECT summary, occurred_at, rowid AS r FROM work_events WHERE session_id = ?").all(row.id);
    const raws = db.prepare("SELECT content, captured_at AS occurred_at, rowid AS r FROM raw_snapshots WHERE session_id = ?").all(row.id);
    const byTime = (a, b) => (a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : a.r - b.r);
    add("session", row, row.completed_at, [
      { field: "title", content: row.title, weight: 3 },
      { field: "summary", content: row.summary, weight: 1.5 },
      ...Object.entries(typeof summary === "object" ? summary : {}).map(([heading, items]) => ({
        field: "workSummary", heading, weight: 1.5,
        content: Array.isArray(items) ? items.filter((item) => typeof item === "string").join("\n") : "",
      })),
      { field: "changedFiles", content: files.join("\n"), weight: share },
      { field: "branch", content: row.git_branch ?? "", weight: 1 },
      { field: "event", content: events.sort(byTime).map((event) => event.summary).join("\n"), weight: 1 },
      ...raws.sort(byTime).flatMap(({ content }) => sections(content)).map((section) => ({ field: "raw", weight: 0.3, ...section })),
    ], files.map((path) => pathKey(path, projects.get(row.project_id))).filter(Boolean), share);
  }
  for (const row of db.prepare("SELECT * FROM knowledge").all()) {
    const references = jsonStrings(row.references_json);
    add("knowledge", row, row.updated_at, [
      { field: "title", content: row.title, weight: 3 },
      { field: "body", content: row.body, weight: 1.5 },
      { field: "tags", content: jsonStrings(row.tags_json).join(" "), weight: 2 },
      { field: "references", content: references.join("\n"), weight: 1 },
    ], referencePaths(references, projects.get(row.project_id)), 1);
  }
  const key = (row) => JSON.stringify([row.doc_type ?? row.entity_type, row.doc_id ?? row.entity_id, row.path ?? ""]);
  const sort = (rows) => rows.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return { chunks: chunks.sort((a, b) => a.id - b.id), paths: sort(paths), skips: sort(skips) };
}
export const sortPaths = (rows) => rows.map((row) => ({ ...row })).sort((a, b) => (JSON.stringify([a.doc_type, a.doc_id, a.path]) < JSON.stringify([b.doc_type, b.doc_id, b.path]) ? -1 : 1));

const PROBES = ["alpha", '"src"', '"查詢" OR "搜尋"', '"err"*', '"2" OR "handoff"', '"synthetic" OR "readme"'];
/** The full-text state: the statistics record, every token instance, and bm25 of fixed queries. */
export function ftsState(db, table) {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.p28_vocab USING fts5vocab(main, ${table}, instance)`);
  const averages = db.prepare(`SELECT hex(block) AS b FROM ${table}_data WHERE id = 1`).get()?.b ?? "";
  const instances = db.prepare("SELECT term, doc, offset FROM temp.p28_vocab ORDER BY doc, offset, term").all().map((row) => `${row.doc}:${row.offset}:${row.term}`);
  const scores = PROBES.map((probe) =>
    db.prepare(`SELECT rowid AS id, bm25(${table}) AS s FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid`).all(probe).map((row) => [row.id, row.s]));
  return { averages: averages.replace(/^(00)*$/u, ""), instances, scores };
}
/** The same of an index filled at once from `chunks`. */
export function ftsTruth(chunks) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE f USING fts5(tokens, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 0'); BEGIN");
    const put = db.prepare("INSERT INTO f (rowid, tokens) VALUES (?, ?)");
    for (const { id, content } of chunks) put.all(id, tokens(content).join(" "));
    db.exec("COMMIT");
    return ftsState(db, "f");
  } finally {
    db.close();
  }
}
