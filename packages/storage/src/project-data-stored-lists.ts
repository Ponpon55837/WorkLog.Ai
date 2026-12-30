import {
  isCarriedProjectDataTable,
  MAX_PROJECT_DATA_ROW_BYTES,
  projectDataRowExcess,
  readStoredJsonTimes,
  readStoredTime,
  RETIRED_TIME_COLUMNS,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
  type ProjectDataExcess,
  type ProjectDataRow,
  type ProjectDataTable,
  type RedactionSummary,
  type TimeColumnEntry,
  type TimeJsonField,
} from "@work-intelligence/core";
import {
  isCommitPrefix,
  isFullOid,
  isValidBranchName,
  projectDataValueTooLongMessage,
} from "@work-intelligence/schema";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { rewrittenItems } from "./outstanding-item-membership.js";
import { redactRow } from "./project-data-export.js";
import { canonicalJsonColumns, jsonShapeIssue, withoutJsonNulls } from "./project-data-json-shapes.js";

interface StoredListIssue {
  path: (string | number)[];
  message: string;
}

/** The items of one list before and after the import masked it, place by place. */
interface RewrittenList {
  before: string[];
  after: string[];
}

/** A Session row's lists that have rows of their own, each only where masking changed it. */
interface RewrittenLists {
  nextSteps?: RewrittenList;
  decisions?: RewrittenList;
}

export type SessionLists = Map<string, RewrittenLists>;

/**
 * A Session row's list as its item rows see it: each item masked on its own, as a row's words are, beside the item as
 * the masked list holds it. Undefined when the two are the same.
 */
function rewrittenList(
  input: ProjectDataRow,
  stored: ProjectDataRow,
  section: "nextSteps" | "decisions",
): RewrittenList | undefined {
  const { work_summary_json: before } = input;
  const { work_summary_json: after } = stored;
  if (typeof before !== "string" || typeof after !== "string") return undefined;
  const items = rewrittenItems(before, after, section);
  const table = section === "nextSteps" ? "outstanding_items" : "session_decisions";
  const alone = items.before.map((text) =>
    String(redactRow(table, { id: "", text }, redactArchitectureDiagramSource).row.text),
  );
  return alone.every((text, index) => text === items.after[index]) ? undefined : { before: alone, after: items.after };
}

/** What `importedRow` gives a file's row: the row to store, or why the import refuses it. */
export type ImportedRow =
  | {
      row: ProjectDataRow;
      redactions: RedactionSummary;
      instantsRewritten: number;
      /** A Session row's lists where masking changed them (`rewrittenList`). */
      lists?: RewrittenLists;
      issue?: undefined;
    }
  | { issue: StoredListIssue };

/** Per table, its stored times (`TIME_COLUMNS`, and the retired ones an older file carries) and the stored times inside its JSON (`TIME_JSON_FIELDS`). */
const TABLE_TIMES = new Map<string, { columns: Array<[string, TimeColumnEntry]>; json: TimeJsonField[] }>(
  [...new Set([...Object.keys(TIME_COLUMNS), ...TIME_JSON_FIELDS.map((field) => field.table)])].map((table) => [
    table,
    {
      columns: Object.entries({ ...TIME_COLUMNS[table], ...RETIRED_TIME_COLUMNS[table] }),
      json: TIME_JSON_FIELDS.filter((field) => field.table === table),
    },
  ]),
);

/**
 * The row with its stored times in their stored value: the instant's one spelling, or by the column's entry NULL or the
 * kept empty text, and how many values that changed. The same function of the value alone as migration 57, so an old
 * file and the upgraded database of its source hold equal values, stored keys compare as text, newer-wins and "content
 * differs" compare instants, and importing the same old file again changes nothing. The same row when nothing changes.
 * The row checker has already refused a value with no stored value, so one it leaves stays for that refusal.
 */
function storedTimesForm(table: ProjectDataTable, row: ProjectDataRow): { row: ProjectDataRow; rewritten: number } {
  const times = TABLE_TIMES.get(table);
  if (times === undefined) return { row, rewritten: 0 };
  let stored = row;
  let rewritten = 0;
  const set = (column: string, value: ProjectDataRow[string]) => {
    if (stored === row) stored = { ...row };
    stored[column] = value;
  };
  for (const [column, entry] of times.columns) {
    const value = row[column];
    if (typeof value !== "string") continue;
    const read = readStoredTime(entry, value);
    if (read.kind !== "stored" || read.value === value) continue;
    set(column, read.value);
    rewritten += 1;
  }
  for (const field of times.json) {
    const value = row[field.column];
    if (typeof value !== "string") continue;
    const read = readStoredJsonTimes(field, value);
    if (read.rewritten === 0) continue;
    set(field.column, read.value);
    rewritten += read.rewritten;
  }
  return { row: stored, rewritten };
}

/**
 * An imported Session's Git facts as the predicates take them (`packages/schema/src/git-facts.ts`), the one rule of every
 * writer. The file is not trusted to have been written by this product: a complete commit id and a
 * prefix of at least 7 digits (which older versions stored as sent, kept as the claim it was) are stored in lower case, the
 * one spelling every filter looks for; any other `commit_sha`
 * is stored as NULL. A `git_branch` Git would not take is NULL. `checkout` is not read: where a commit was observed is
 * this machine's own knowledge (a file only says what another machine saw), so an import never writes it, and an update
 * clears it when the file replaces the commit or the branch. A value the rule drops does not refuse the file, which is
 * otherwise whole. Other tables and rows without these columns are returned as they
 * are.
 *
 * @internal test-only (the import paths call it through `importedRow`)
 */
export function importedGitFacts(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  if (table !== "sessions") return row;
  const commit = row.commit_sha;
  const commitKept =
    commit === undefined || commit === null
      ? commit
      : typeof commit === "string" && isFullOid(commit)
        ? commit.toLowerCase()
        : typeof commit === "string" && isCommitPrefix(commit)
          ? commit.toLowerCase()
          : null;
  const branch = row.git_branch;
  const branchKept =
    branch === undefined || branch === null || (typeof branch === "string" && isValidBranchName(branch))
      ? branch
      : null;
  if (commitKept === commit && branchKept === branch) return row;
  return {
    ...row,
    ...(commitKept === undefined ? {} : { commit_sha: commitKept }),
    ...(branchKept === undefined ? {} : { git_branch: branchKept }),
  };
}

/** The one wording of a row over the row limit, for both import paths. */
export function projectDataRowTooLargeMessage(table: ProjectDataTable, index: number): string {
  return `tables.${table}[${index}] 超過單筆資料 ${MAX_PROJECT_DATA_ROW_BYTES / (1024 * 1024)} MiB 的大小上限。`;
}

/**
 * A row with its JSON nulls as SQL NULL, masked once.
 * Masking is a fixed point (#675: the text with its markers read again hides nothing more) and keeps a canonical
 * document canonical, so for the row `y` it gives of a canonical one, `redactRow(y)` is `y` itself: an export, which
 * masks every row, writes `y`, and a row an import stored imports again as the same row. A row neither step changes is
 * returned as it is.
 */
function maskedForm(
  table: ProjectDataTable,
  row: ProjectDataRow,
): { row: ProjectDataRow; redactions: ReturnType<typeof redactRow>["redactions"] } {
  return redactRow(table, withoutJsonNulls(table, row), redactArchitectureDiagramSource);
}

/**
 * A row already stored as an import would store it (`canonicalJsonColumns`, then `maskedForm`), to compare it with a
 * file's row.
 */
export function importedForm(table: ProjectDataTable, input: ProjectDataRow): ReturnType<typeof maskedForm> {
  return maskedForm(table, canonicalJsonColumns(table, input));
}

/**
 * The one row pipeline of both import paths (the whole file and the stream), run on each row of the file as read, before
 * the stream sets any long value aside: JSON in its one spelling (`canonicalJsonColumns`), Git facts
 * (`importedGitFacts`), stored times (`storedTimesForm`), JSON nulls and masking (`maskedForm`), then `storedRowIssue`
 * on exactly the row that will be stored. `redactions` counts what that masking hid. The spellings come first so that
 * masking and the refusal bounds see the stored text: a respelled baseline lengthens a page's sections by seven
 * characters each. A row of a kind no import takes is passed on as read: it only counts in the file's digest.
 */
export function importedRow(table: ProjectDataTable, input: ProjectDataRow, index: number): ImportedRow {
  // The file's row as it was read, then the row that will be stored: the stream meets the first in the file's bytes.
  if (projectDataRowExcess(table, input).some(({ limit }) => limit === "bytes"))
    return { issue: { path: ["tables", table, index], message: projectDataRowTooLargeMessage(table, index) } };
  if (!isCarriedProjectDataTable(table))
    return { row: input, redactions: { total: 0, byKind: {} }, instantsRewritten: 0 };
  const timed = storedTimesForm(table, importedGitFacts(table, canonicalJsonColumns(table, input)));
  const stored = maskedForm(table, timed.row);
  const issue = storedRowIssue(table, stored.row, index);
  if (issue) return { issue };
  const lists: RewrittenLists = {};
  if (table === "sessions") {
    for (const section of ["nextSteps", "decisions"] as const) {
      const list = rewrittenList(input, stored.row, section);
      if (list) lists[section] = list;
    }
  }
  return {
    ...(Object.keys(lists).length > 0 ? { lists } : {}),
    row: stored.row,
    redactions: stored.redactions,
    instantsRewritten: timed.rewritten,
  };
}

function excessIssue(
  table: ProjectDataTable,
  index: number,
  { limit, column, max }: ProjectDataExcess,
): StoredListIssue {
  const path = ["tables", table, index, ...(column === undefined ? [] : [column])];
  const message = {
    length: () => projectDataValueTooLongMessage(path),
    depth: () => `tables.${table}[${index}].${column} 的巢狀層數不可超過 ${max} 層。`,
    bytes: () => projectDataRowTooLargeMessage(table, index),
  }[limit]();
  return { path, message };
}

/**
 * Why an import refuses the row it would store (`maskedForm`'s row), or undefined. Two checks, both on the stored
 * value and not on the file's, because redaction lengthens a value: it passes no limit of one value or one row
 * (`projectDataRowExcess`, the measure writes and exports use too), and each JSON column has the shape its readers need
 * (`jsonShapeIssue`; appliesTo is at most 100 strings of at most 4,096 characters). A row that fails would fail the
 * same check when its export is imported, so this
 * refuses nothing that could be exported and imported again. Within the appliesTo bound a compact list is below
 * MAX_STORED_APPLIES_TO_JSON_BYTES (every character at most a six-byte escape), so the reads load every list an import
 * stores. Together: every row an import stores exports and imports again as the same row.
 *
 * @internal test-only (the import paths call it through `importedRow`)
 */
export function storedRowIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  index: number,
): StoredListIssue | undefined {
  const [excess] = projectDataRowExcess(table, row);
  if (excess) return excessIssue(table, index, excess);
  const shape = jsonShapeIssue(table, row);
  if (shape === undefined) return undefined;
  return {
    path: ["tables", table, index, shape.column],
    message: `tables.${table}[${index}].${shape.column} ${shape.expected}`,
  };
}
