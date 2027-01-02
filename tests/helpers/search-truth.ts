// What `search_chunks`, `search_paths`, the search skips and `search_fts` should hold, from the fact tables alone (#659):
// its own word cutting, path spelling, sections and full-text filling, sharing nothing with the projection or the indexer.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { decode } from "../../packages/core/src/index.js";
import { cellOf } from "../../packages/storage/src/stored-cells.js";
import { fileKeyTruth } from "./file-key-truth.js";

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;
const LETTER = /[\p{L}\p{N}]/u;
const PER_DOCUMENT = 4096;

type Row = Record<string, string | number | null>;

/** A scan by character: a run of CJK gives its pairs, a run of other letters and their marks itself and its parts. */
export function words(text: string): string[] {
  const chars = [...text.normalize("NFKC")];
  const out: string[] = [];
  const isWord = (c: string | undefined): boolean => c !== undefined && LETTER.test(c) && !CJK.test(c);
  const upper = (c: string | undefined): boolean => c !== undefined && /\p{Lu}/u.test(c);
  const lower = (c: string | undefined): boolean => c !== undefined && /\p{Ll}/u.test(c);
  for (let i = 0; i < chars.length;) {
    const before = chars[i - 1];
    const open = !(isWord(before) || before === "+" || before === "#");
    let symbol: [string, number] | undefined;
    if (open && /^c$/i.test(chars[i]!) && chars[i + 1] === "+" && chars[i + 2] === "+") symbol = ["cplusplus", 3];
    else if (open && /^[cf]$/i.test(chars[i]!) && chars[i + 1] === "#") symbol = [`${chars[i]!.toLowerCase()}sharp`, 2];
    const after = symbol && chars[i + symbol[1]];
    if (symbol && !(after === "+" || after === "#" || (isWord(after) && /\p{L}/u.test(after!)))) {
      out.push(symbol[0]);
      i += symbol[1];
    } else if (CJK.test(chars[i]!)) {
      let end = i;
      while (end < chars.length && CJK.test(chars[end]!)) end += 1;
      if (end - i === 1) out.push(chars[i]!);
      for (let k = i; k < end - 1; k += 1) out.push(chars[k]! + chars[k + 1]!);
      i = end;
    } else if (isWord(chars[i])) {
      let end = i;
      while (isWord(chars[end]) || /^\p{M}$/u.test(chars[end] ?? "")) end += 1;
      const word = chars.slice(i, end);
      if (word.join("").toLowerCase().length >= 2) out.push(word.join("").toLowerCase());
      const parts = [[word[0]!]];
      for (let k = 1; k < word.length; k += 1) {
        const cut =
          (upper(word[k]) && (lower(word[k - 1]) || /\p{N}/u.test(word[k - 1]!))) ||
          (upper(word[k - 1]) && upper(word[k]) && lower(word[k + 1]));
        if (cut) parts.push([]);
        parts.at(-1)!.push(word[k]!);
      }
      if (parts.length > 1) {
        for (const part of parts) if (part.join("").length >= 2) out.push(part.join("").toLowerCase());
      }
      i = end;
    } else i += 1;
  }
  return out;
}

function strings(text: unknown): string[] {
  try {
    const value: unknown = JSON.parse(typeof text === "string" && text !== "" ? text : "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function referencePaths(references: string[], project: { name: string; root: string }): string[] {
  return references
    .flatMap((text) => text.split(/\s+|[(),]|@(?=[0-9a-f]{7,40}\b)/iu))
    .map((part) => part.trim())
    .filter(
      (part) =>
        part && !/^[0-9a-f]{7,40}$/iu.test(part) && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(part) && /[/\\.]/u.test(part),
    )
    .map((part) => fileKeyTruth(part, project))
    .filter(Boolean);
}

function sections(markdown: string): Array<{ heading: string; content: string }> {
  const out: Array<{ heading: string; lines: string[] }> = [{ heading: "", lines: [] }];
  let fenced = false;
  for (const line of markdown.split("\n").map((each) => each.replace(/\r$/u, ""))) {
    if (/^\s{0,3}(```|~~~)/u.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) out.push({ heading: heading[1]!, lines: [] });
    out.at(-1)!.lines.push(line);
  }
  return out
    .map(({ heading, lines }) => ({ heading, content: lines.join("\n").trim() }))
    .filter(({ content }) => content);
}

const stored = (text: string): string => Buffer.from(text, "utf8").toString("utf8");

interface Text {
  field: string;
  heading?: string;
  content: string;
  weight: number;
}

export interface SearchTruth {
  chunks: Row[];
  paths: Row[];
  skips: Row[];
}

const byKey = (left: Row, right: Row): number => {
  const key = (row: Row) =>
    JSON.stringify([row.doc_type ?? row.entity_type, row.doc_id ?? row.entity_id, row.path ?? ""]);
  return key(left) < key(right) ? -1 : 1;
};

/** The stored JSON the index takes words from: a word of one that nobody can read is not found, which the skip says. */
const INDEXED_CELLS = {
  sessions: ["work_summary_json", "verification_json", "changed_files_json"],
  knowledge: ["tags_json", "references_json"],
} as const;

export function searchTruth(db: DatabaseSync): SearchTruth {
  const all = (sql: string, ...values: string[]) =>
    db.prepare(sql).all(...values) as unknown as Array<Record<string, string> & { walk_seq: number; r: number }>;
  const projects = new Map(
    all("SELECT id, name, root_path AS root FROM projects").map((row) => [
      row.id!,
      { name: row.name!, root: row.root! },
    ]),
  );
  const truth: SearchTruth = { chunks: [], paths: [], skips: [] };
  const add = (
    type: string,
    row: Record<string, string> & { walk_seq: number },
    date: string,
    texts: Text[],
    paths: string[],
    weight: number,
  ): void => {
    const table = type === "session" ? "sessions" : "knowledge";
    if (INDEXED_CELLS[table].some((column) => decode(cellOf(table, column)!, row[column]!).kind === "unreadable"))
      truth.skips.push({ entity_type: type, entity_id: row.id!, reason: "invalid_json", project_id: row.project_id! });
    const kept = texts.filter(({ content }) => words(content).length > 0);
    const common = { doc_type: type, doc_id: row.id!, project_id: row.project_id!, doc_date: date };
    if (kept.length > PER_DOCUMENT) {
      truth.skips.push({ entity_type: type, entity_id: row.id!, reason: "oversized", project_id: row.project_id! });
    }
    kept.slice(0, PER_DOCUMENT).forEach(({ field, heading, content, weight: own }, position) =>
      truth.chunks.push({
        id: row.walk_seq * PER_DOCUMENT + position,
        ...common,
        field,
        heading: heading === undefined ? null : stored(heading),
        content: stored(content),
        weight: own,
        content_hash:
          field === "raw"
            ? createHash("sha256")
                .update(content.normalize("NFKC").split(/\s+/u).join(" ").trim().toLowerCase())
                .digest("hex")
            : null,
      }),
    );
    for (const path of new Set(paths.map(stored))) {
      truth.paths.push({ ...common, path, basename: path.split("/").at(-1)!, weight });
    }
  };
  for (const row of all("SELECT * FROM sessions WHERE voided_at IS NULL")) {
    let summary: unknown = {};
    try {
      summary = JSON.parse(row.work_summary_json ?? "{}") ?? {};
    } catch {
      // Read as nothing.
    }
    let gaps: unknown[] = [];
    try {
      // A verification nobody can read as a whole gives no text to find.
      const stored = JSON.parse(row.verification_json ?? "null") as { status?: unknown; gaps?: unknown } | null;
      const known = ["passed", "failed", "in_progress", "not_run"].includes(String(stored?.status));
      if (known && Array.isArray(stored?.gaps) && stored.gaps.every((gap) => typeof gap === "string"))
        gaps = stored.gaps;
    } catch {
      // Read as nothing.
    }
    const files = strings(row.changed_files_json);
    const share = files.length > 20 ? 20 / files.length : 1;
    const events = all("SELECT summary, occurred_at, rowid AS r FROM work_events WHERE session_id = ?", row.id!);
    const raws = all(
      "SELECT content, captured_at AS occurred_at, rowid AS r FROM raw_snapshots WHERE session_id = ?",
      row.id!,
    );
    const byTime = (a: (typeof events)[number], b: (typeof events)[number]) =>
      a.occurred_at! < b.occurred_at! ? -1 : a.occurred_at! > b.occurred_at! ? 1 : a.r - b.r;
    add(
      "session",
      row,
      row.completed_at!,
      [
        { field: "title", content: row.title!, weight: 3 },
        { field: "summary", content: row.summary!, weight: 1.5 },
        ...Object.entries(typeof summary === "object" ? (summary as object) : {}).map(([heading, items]) => ({
          field: "workSummary",
          heading,
          weight: 1.5,
          content: Array.isArray(items) ? items.filter((item) => typeof item === "string").join("\n") : "",
        })),
        { field: "verificationGaps", content: gaps.filter((gap) => typeof gap === "string").join("\n"), weight: 1 },
        { field: "changedFiles", content: files.join("\n"), weight: share },
        { field: "branch", content: row.git_branch ?? "", weight: 1 },
        {
          field: "event",
          content: events
            .sort(byTime)
            .map((event) => event.summary)
            .join("\n"),
          weight: 1,
        },
        ...raws
          .sort(byTime)
          .flatMap(({ content }) => sections(content!))
          .map((section) => ({ field: "raw", weight: 0.3, ...section })),
      ],
      files.map((path) => fileKeyTruth(path, projects.get(row.project_id!)!)).filter(Boolean),
      share,
    );
  }
  for (const row of all("SELECT * FROM knowledge")) {
    const references = strings(row.references_json);
    add(
      "knowledge",
      row,
      row.updated_at!,
      [
        { field: "title", content: row.title!, weight: 3 },
        { field: "body", content: row.body!, weight: 1.5 },
        { field: "tags", content: strings(row.tags_json).join(" "), weight: 2 },
        { field: "references", content: references.join("\n"), weight: 1 },
      ],
      referencePaths(references, projects.get(row.project_id!)!),
      1,
    );
  }
  truth.chunks.sort((a, b) => (a.id as number) - (b.id as number));
  truth.paths.sort(byKey);
  truth.skips.sort(byKey);
  return truth;
}

/** The statistics record, every token instance and the bm25 of fixed queries. */
export function ftsState(db: DatabaseSync, table: string) {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.truth_vocab USING fts5vocab(main, ${table}, instance)`);
  const averages = db.prepare(`SELECT hex(block) AS b FROM ${table}_data WHERE id = 1`).get() as
    { b: string } | undefined;
  const state = {
    // A record of zeros is a record not written.
    averages: (averages?.b ?? "").replace(/^(00)*$/u, ""),
    tokens: db.prepare("SELECT term, doc, offset FROM temp.truth_vocab ORDER BY doc, offset, term").all(),
    scores: ['"alpha"', '"查詢" OR "搜尋"', '"err"*', '"synthetic"'].map((query) =>
      db
        .prepare(`SELECT rowid AS id, bm25(${table}) AS s FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid`)
        .all(query),
    ),
  };
  db.exec("DROP TABLE temp.truth_vocab");
  return state;
}

/** A full-text table filled at once with these chunks, as a rebuild would fill one. */
export function ftsTruth(chunks: Row[]) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE VIRTUAL TABLE f USING fts5(tokens, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 0'); BEGIN",
    );
    const put = db.prepare("INSERT INTO f (rowid, tokens) VALUES (?, ?)");
    for (const { id, content } of chunks) put.all(id as number, words(content as string).join(" "));
    db.exec("COMMIT");
    return ftsState(db, "f");
  } finally {
    db.close();
  }
}
