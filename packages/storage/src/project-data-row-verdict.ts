import {
  isFirstCode,
  parseVersionVector,
  standingOf,
  VERSION_COLUMN,
  type ProjectDataImportConflictCategory,
  type ProjectDataImportStrategy,
  type ProjectDataRow,
  type VersionedTable,
} from "@work-intelligence/core";
import { PROJECT_DATA_FIELDS } from "./project-data-fields.js";
import { versionRank } from "./version-rank.js";

/** What an import does with a row that both sides hold with another content. */
export type RowVerdict =
  { take: true } | { take: false; category?: ProjectDataImportConflictCategory; reason?: string };

export const NEWER_CONTENT_REASON = "匯入資料較新；選擇「較新者優先」即可更新本機資料。";
/** Why neither of two copies is taken where nothing proves which one was made knowing the other. */
export const UNPROVED_REASONS = {
  both_changed: "兩台電腦各自改過這筆資料，保留本機內容。",
  order_unknown: "這筆資料在升級到 1.8.0 之前就不同，或是兩台各自建立的，沒有留下先後的依據，保留本機內容。",
} as const;
const ORDER_UNKNOWN: RowVerdict = {
  take: false,
  category: "order_unknown",
  reason: UNPROVED_REASONS.order_unknown,
};
const REWRITTEN_REASON = "匯入檔的內容較新，但含有這台電腦會遮蔽的文字，保留本機內容。";

/** Categories in which both copies stay readable: nothing that belongs to the row is refused for it. */
export const NON_BLOCKING_CONFLICTS: ReadonlySet<ProjectDataImportConflictCategory> = new Set([
  "content",
  "newer_content",
  "both_changed",
  "order_unknown",
  "blocked",
]);

/** The ones a person decides between two copies of a row. */
export const DECIDED_BY_PERSON: ReadonlySet<ProjectDataImportConflictCategory> = new Set([
  "both_changed",
  "order_unknown",
  "blocked",
]);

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
 * Whether the file's copy, whose changes were never counted, may be one changed back to what it said earlier: this
 * side has seen two such versions, and the file's was dated after the row here. The code of the earlier one is then no
 * proof that this side knows the last change. A time decides nothing here, it only makes a question.
 */
function wentBack(table: VersionedTable, file: ProjectDataRow, here: ProjectDataRow): boolean {
  const [theirs, ours] = [file, here].map((row) => [...(parseVersionVector(row.vv)?.keys() ?? [])]);
  return (
    theirs!.every(isFirstCode) &&
    ours!.filter(isFirstCode).length > 1 &&
    (versionRank(table, file) ?? 0) > (versionRank(table, here) ?? 0)
  );
}

/**
 * Two copies with another content: only the one made knowing the other replaces it. `masked` is a copy the rules here
 * changed on reading, so what would be stored is no computer's version of the row.
 */
export function verdictOf(
  table: VersionedTable,
  file: ProjectDataRow,
  here: ProjectDataRow,
  { masked, strategy }: { masked: boolean; strategy: ProjectDataImportStrategy },
): RowVerdict {
  switch (standingOf(String(file.vv ?? ""), String(here.vv ?? ""))) {
    case "older":
      return wentBack(table, file, here) ? ORDER_UNKNOWN : { take: false };
    case "newer":
      if (strategy !== "newer-wins") return { take: false, category: "newer_content", reason: NEWER_CONTENT_REASON };
      return masked ? { take: false, category: "blocked", reason: REWRITTEN_REASON } : { take: true };
    case "unknown":
      return ORDER_UNKNOWN;
    default:
      return { take: false, category: "both_changed", reason: UNPROVED_REASONS.both_changed };
  }
}
