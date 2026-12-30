import {
  standingOf,
  VERSION_COLUMN,
  type ImportDifferenceOrigin,
  type ProjectDataImportConflictCategory,
  type ProjectDataImportStrategy,
  type ProjectDataRow,
  type ProjectDataTable,
  type VersionedTable,
} from "@work-intelligence/core";
import { projectDataExportTableColumns } from "@work-intelligence/schema";
import { PROJECT_DATA_FIELDS } from "./project-data-fields.js";

/** What an import does with a row that both sides hold with another content. */
export type RowVerdict =
  | { take: true }
  | { take: false; category?: ProjectDataImportConflictCategory; reason?: string }
  /** Nothing proves which copy was made knowing the other: a person decides. */
  | { ask: ImportDifferenceOrigin };

export const NEWER_CONTENT_REASON = "匯入資料較新；選擇「較新者優先」即可更新本機資料。";
const REWRITTEN_REASON = "匯入檔的內容較新，但含有這台電腦會遮蔽的文字，保留本機內容。";

const NON_BLOCKING_CONFLICTS: ReadonlySet<ProjectDataImportConflictCategory> = new Set([
  "content",
  "newer_content",
  "blocked",
]);

/** Whether an import leaves a row as it is here with both copies readable: nothing that belongs to it is refused for it. */
export function staysReadable(entry: { disposition: string; category?: ProjectDataImportConflictCategory }): boolean {
  if (entry.disposition === "undecided") return true;
  return entry.category !== undefined && NON_BLOCKING_CONFLICTS.has(entry.category);
}

/** Whether two copies hold the same value in every column a file carries. */
export function isSameRow(table: ProjectDataTable, local: ProjectDataRow, file: ProjectDataRow): boolean {
  return projectDataExportTableColumns[table].every((column) => (local[column] ?? null) === (file[column] ?? null));
}

/** What a write counts (`versionChangedSql`) and what never changes: a difference elsewhere is nobody's edit. */
const COMPARED_KINDS: ReadonlySet<string> = new Set(["project", "parent", "content"]);

const kindOf = (table: VersionedTable, column: string): string => {
  const field = (PROJECT_DATA_FIELDS[table] as Readonly<Record<string, string | { kind: string }>>)[column]!;
  return typeof field === "string" ? field : field.kind;
};
const columnsOf = (table: VersionedTable, kinds: ReadonlySet<string>) =>
  Object.keys(PROJECT_DATA_FIELDS[table]).filter((column) => kinds.has(kindOf(table, column)));

const CHOICE: ReadonlySet<string> = new Set(["choice"]);

const uncompared = new Map<VersionedTable, readonly string[]>();

/** The columns that make no other content of a row: its times, what it refers to, its place in a list, what is derived. */
export function uncomparedColumns(table: VersionedTable): readonly string[] {
  let columns = uncompared.get(table);
  if (!columns) {
    columns = Object.keys(PROJECT_DATA_FIELDS[table]).filter((column) => !COMPARED_KINDS.has(kindOf(table, column)));
    uncompared.set(table, columns);
  }
  return columns;
}

/** The columns that make another content of a row; a link's ends are told by its title. */
export const comparedColumns = (table: VersionedTable): readonly string[] =>
  columnsOf(table, new Set(["content", "choice"]));

/** Whether both copies are, or neither is, in each state that is kept as a time. */
export function sameStates(table: VersionedTable, here: ProjectDataRow, file: ProjectDataRow): boolean {
  return columnsOf(table, new Set(["state"])).every((column) => Boolean(here[column]) === Boolean(file[column]));
}

/** Whether no choice of the two copies names another target; a copy without one lost it, or its status says more. */
export function sameChoices(table: VersionedTable, here: ProjectDataRow, file: ProjectDataRow): boolean {
  return columnsOf(table, CHOICE).every((column) => !here[column] || !file[column] || here[column] === file[column]);
}

const later = (left: unknown, right: unknown): boolean =>
  typeof right === "string" && (typeof left !== "string" || Date.parse(right) > Date.parse(left));

/**
 * The row here with the later of each time and the choices of both, where the two copies say the same: both computers
 * end with one row, whichever takes the other's file first.
 */
export function joinedAlike(table: VersionedTable, here: ProjectDataRow, file: ProjectDataRow): ProjectDataRow {
  const joined: ProjectDataRow = { ...here, [VERSION_COLUMN]: file[VERSION_COLUMN]! };
  for (const column of columnsOf(table, new Set(["time", "state"]))) {
    // Every link and receipt of a Session moves it, on the computer they are written on.
    if (table === "sessions" && column === "updated_at") continue;
    if (later(here[column], file[column])) joined[column] = file[column]!;
  }
  // Only one that is empty can differ here: the copy made knowing the other says it, else the one that has it.
  const standing = standingOf(String(file[VERSION_COLUMN]), String(here[VERSION_COLUMN]));
  for (const column of columnsOf(table, CHOICE)) {
    if (standing === "newer" || (standing !== "older" && !here[column])) joined[column] = file[column] ?? null;
  }
  return joined;
}

/**
 * Two copies with another content: only the one made knowing the other replaces it. `masked` is a copy the rules here
 * changed on reading, so what would be stored is no computer's version of the row.
 */
export function verdictOf(
  file: ProjectDataRow,
  here: ProjectDataRow,
  { masked, strategy }: { masked: boolean; strategy: ProjectDataImportStrategy },
): RowVerdict {
  switch (standingOf(String(file.vv ?? ""), String(here.vv ?? ""))) {
    case "older":
      return { take: false };
    case "newer":
      if (strategy !== "newer-wins") return { take: false, category: "newer_content", reason: NEWER_CONTENT_REASON };
      return masked ? { take: false, category: "blocked", reason: REWRITTEN_REASON } : { take: true };
    case "unknown":
      return { ask: "order_unknown" };
    default:
      return { ask: "both_changed" };
  }
}
