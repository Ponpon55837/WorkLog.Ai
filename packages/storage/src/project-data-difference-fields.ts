import { isDeepStrictEqual } from "node:util";
import {
  decode,
  type Cell,
  type ImportDifferenceField,
  type ImportDifferenceRow,
  type ImportSide,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import { comparedColumns } from "./project-data-row-verdict.js";
import { CELLS, cellOf } from "./stored-cells.js";
import { readSections, readVerification, withoutWord } from "./stored-json.js";

/** What a difference of a kind of record is shown as: the columns a field stands for, and how they read as text. */
interface FieldReader {
  field: ImportDifferenceField;
  columns: readonly string[];
  read: (row: ProjectDataRow) => string | null;
}

const IMPORT_SIDES = ["local", "file"] as const satisfies readonly ImportSide[];

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const linesOf = (lines: ReadonlyArray<string | null | undefined>): string | null =>
  textOf(lines.filter((line) => line).join("\n"));

const text = (field: ImportDifferenceField, column: string): FieldReader => ({
  field,
  columns: [column],
  read: (row) => (row[column] === null || row[column] === undefined ? null : textOf(String(row[column]))),
});

/** One line per entry, whatever an older version stored in it. */
const list = (field: ImportDifferenceField, column: string, cell: Cell<unknown[]>): FieldReader => ({
  field,
  columns: [column],
  read: (row) =>
    linesOf(
      (withoutWord(decode(cell, textOf(row[column])), "beside") ?? []).map((entry) =>
        typeof entry === "string" ? entry : JSON.stringify(entry),
      ),
    ),
});

/** A code the page has words for on the first line, then what was written with it. */
const coded = (field: ImportDifferenceField, code: string, ...written: string[]): FieldReader => ({
  field,
  columns: [code, ...written],
  read: (row) => linesOf([code, ...written].map((column) => textOf(row[column]))),
});

const state = (column: string, says: string, ...written: string[]): FieldReader => ({
  field: "void_state",
  columns: [column, ...written],
  read: (row) => (row[column] ? linesOf([says, ...written.map((reason) => textOf(row[reason]))]) : null),
});

/** `marked` holds the same lines with what differs behind them, where a Session says more than its words. */
const summaryPart = (
  field: ImportDifferenceField,
  part: "outcomes" | "decisions" | "nextSteps",
  marked = "",
): FieldReader => ({
  field,
  columns: ["work_summary_json"],
  read: (row) =>
    textOf(row[marked]) ?? linesOf(withoutWord(readSections(textOf(row.work_summary_json)), "beside")?.[part] ?? []),
});

const VERIFICATION: FieldReader = {
  field: "verification",
  columns: ["verification_json", "work_summary_json"],
  read: (row) => {
    const stored = withoutWord(readVerification(textOf(row.verification_json)), "beside");
    const said = withoutWord(readSections(textOf(row.work_summary_json)), "beside")?.verification ?? [];
    return linesOf([stored?.status, stored?.summary, ...(stored?.gaps ?? []), ...said]);
  },
};

const SCOPE: FieldReader = {
  field: "other",
  columns: ["work_summary_json"],
  read: (row) => linesOf(withoutWord(readSections(textOf(row.work_summary_json)), "beside")?.scope ?? []),
};

const KNOWLEDGE_TEXT: readonly FieldReader[] = [
  text("title", "title"),
  text("body", "body"),
  text("kind", "kind"),
  text("status", "status"),
  list("tags", "tags_json", CELLS.knowledge.tags_json),
  list("applies_to", "applies_to_json", CELLS.knowledge.applies_to_json),
  list("references", "references_json", CELLS.knowledge.references_json),
];

const READERS: Readonly<Record<VersionedTable, readonly FieldReader[]>> = {
  sessions: [
    text("title", "title"),
    text("summary", "summary"),
    summaryPart("outcomes", "outcomes"),
    // `makers`, `drawings` and `items` are what a Session says beside its columns (`ImportDifference.beside`).
    summaryPart("decisions", "decisions", "makers"),
    text("diagrams", "drawings"),
    summaryPart("open_items", "nextSteps", "items"),
    text("status", "execution_status"),
    VERIFICATION,
    list("changed_files", "changed_files_json", CELLS.sessions.changed_files_json),
    text("branch", "git_branch"),
    text("commit", "commit_sha"),
    text("started_at", "started_at"),
    text("completed_at", "completed_at"),
    state("voided_at", "voided", "void_reason"),
    SCOPE,
    text("other", "agent_client"),
    text("other", "agent_model"),
  ],
  evidence: [
    text("kind", "kind"),
    text("references", "reference"),
    text("summary", "summary"),
    state("voided_at", "voided", "void_reason"),
  ],
  session_links: [
    // Which Session the link starts from; the row's `link` says both ends in words.
    { field: "direction", columns: ["session_id", "related_session_id"], read: (row) => String(row.session_id) },
    text("kind", "relation"),
    state("removed_at", "removed"),
  ],
  knowledge: KNOWLEDGE_TEXT,
  session_decisions: [
    coded("review", "review_status", "reviewed_by", "review_reason"),
    text("kind", "origin"),
    // `left` names the items a decision left (`ImportDifference.beside`).
    { field: "open_items", columns: ["left_json"], read: (row) => textOf(row.left) },
  ],
  knowledge_pages: [text("title", "title"), text("question", "question")],
  session_diagrams: [
    text("title", "title"),
    text("kind", "kind"),
    text("body", "source"),
    state("voided_at", "voided", "void_reason"),
  ],
  knowledge_candidates: [
    ...KNOWLEDGE_TEXT,
    text("summary", "rationale"),
    coded("review", "reviewed_by", "review_reason"),
  ],
  outstanding_items: [text("status", "status")],
};

const others = new Map<VersionedTable, readonly FieldReader[]>();

/** The compared columns no reader above stands for (keys, how the files were found out), each as it is stored. */
function otherColumns(table: VersionedTable): readonly FieldReader[] {
  let readers = others.get(table);
  if (!readers) {
    const read = new Set(READERS[table].flatMap(({ columns }) => columns));
    readers = comparedColumns(table)
      .filter((column) => !read.has(column))
      .map((column) => text("other", column));
    others.set(table, readers);
  }
  return readers;
}

/** The stored texts of `columns` nobody can read, by column. A diagram's source is JSON in one of its kinds only. */
function unreadableColumns(
  table: VersionedTable,
  columns: readonly string[],
  row: ProjectDataRow,
): Map<string, string> {
  return new Map(
    columns.flatMap((column) => {
      const cell = column === "source" && row.kind !== "architecture" ? undefined : cellOf(table, column);
      const stored = cell && decode(cell, textOf(row[column]));
      return stored?.kind === "unreadable" ? [[column, stored.text] as const] : [];
    }),
  );
}

/** The fields the two copies differ in, each once. A text nobody can read is shown as it is stored, with one field. */
function fieldsReadBy(
  table: VersionedTable,
  readers: readonly FieldReader[],
  local: ProjectDataRow,
  file: ProjectDataRow,
): ImportDifferenceRow["fields"] {
  const fields = new Map<ImportDifferenceField, ImportDifferenceRow["fields"][number]>();
  const shown = new Set<string>();
  for (const { field, columns, read } of readers) {
    const copies = { local: read(local), file: read(file) };
    const unread = { local: unreadableColumns(table, columns, local), file: unreadableColumns(table, columns, file) };
    if (copies.local === copies.file && isDeepStrictEqual(unread.local, unread.file)) continue;
    const before = fields.get(field);
    const textFor = (side: ImportSide) => {
      const stored = [...unread[side]].flatMap(([column, text]) => (shown.has(column) ? [] : [text]));
      return linesOf([before?.[side], copies[side], ...stored]);
    };
    const unreadable = IMPORT_SIDES.filter((side) => unread[side].size > 0 || before?.unreadable?.includes(side));
    fields.set(field, {
      field,
      local: textFor("local"),
      file: textFor("file"),
      ...(unreadable.length > 0 ? { unreadable } : {}),
    });
    for (const column of [...unread.local.keys(), ...unread.file.keys()]) shown.add(column);
  }
  return [...fields.values()];
}

/** What a person is shown of a difference; the columns with no words of their own only where nothing else differs. */
export function differingFields(
  table: VersionedTable,
  local: ProjectDataRow,
  file: ProjectDataRow,
): ImportDifferenceRow["fields"] {
  const named = fieldsReadBy(table, READERS[table], local, file);
  return named.length > 0 ? named : fieldsReadBy(table, otherColumns(table), local, file);
}

const NAME_COLUMNS: Readonly<Record<VersionedTable, string>> = {
  sessions: "title",
  evidence: "reference",
  session_links: "id",
  knowledge: "title",
  session_decisions: "text",
  knowledge_pages: "title",
  session_diagrams: "title",
  knowledge_candidates: "title",
  outstanding_items: "text",
};

export const differenceName = (table: VersionedTable, row: ProjectDataRow): string =>
  textOf(row[NAME_COLUMNS[table]]) ?? String(row.id);
