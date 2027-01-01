import {
  isCarriedProjectDataTable,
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
  projectDataValueTooDeep,
  projectDataValueTooLong,
  type ProjectDataIssueWords,
} from "@work-intelligence/schema";
import { inEachLanguage } from "@work-intelligence/shared/language-error";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { TRANSFER_REFUSAL_OF } from "./import-refusal-text.js";
import { importedGitFacts } from "./imported-git-facts.js";
import { rewrittenItems } from "./outstanding-item-membership.js";
import { redactRow } from "./project-data-export.js";
import { issueWords, projectDataRowTooLarge } from "./project-data-file-issue.js";
import { canonicalJsonColumns, unreadableColumns, withoutJsonNulls } from "./project-data-json-shapes.js";

interface StoredListIssue extends ProjectDataIssueWords {
  path: (string | number)[];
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
      /** The columns nobody can read, where there are any. */
      unread?: readonly string[];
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
 * A row as an import stores it: JSON in its one spelling (`canonicalJsonColumns`), Git facts (`importedGitFacts`),
 * stored times (`storedTimesForm`), JSON nulls and masking (`maskedForm`). A file's row goes through it when it is read,
 * and a row stored here before it is compared with one, so a value that only reading changes is no difference. The
 * spellings come first so that masking and the refusal bounds see the stored text: a respelled baseline lengthens a
 * page's sections by seven characters each.
 */
export function importedForm(table: ProjectDataTable, input: ProjectDataRow) {
  const timed = storedTimesForm(table, importedGitFacts(table, canonicalJsonColumns(table, input)));
  return { ...maskedForm(table, timed.row), instantsRewritten: timed.rewritten };
}

/**
 * The one row pipeline of both import paths (the whole file and the stream), run on each row of the file as read, before
 * the stream sets any long value aside: `importedForm`, then `storedRowIssue` on exactly the row that will be stored.
 * `redactions` counts what that masking hid. A row of a kind no import takes is passed on as read: it only counts in the
 * file's digest.
 */
export function importedRow(table: ProjectDataTable, input: ProjectDataRow, index: number): ImportedRow {
  // The file's row as it was read, then the row that will be stored: the stream meets the first in the file's bytes.
  if (projectDataRowExcess(table, input).some(({ limit }) => limit === "bytes"))
    return { issue: { path: ["tables", table, index], ...issueWords(projectDataRowTooLarge(table, index)) } };
  if (!isCarriedProjectDataTable(table))
    return { row: input, redactions: { total: 0, byKind: {} }, instantsRewritten: 0 };
  const stored = importedForm(table, input);
  const issue = storedRowIssue(table, stored.row, index);
  if (issue) return { issue };
  const lists: RewrittenLists = {};
  if (table === "sessions") {
    for (const section of ["nextSteps", "decisions"] as const) {
      const list = rewrittenList(input, stored.row, section);
      if (list) lists[section] = list;
    }
  }
  const unread = unreadableColumns(table, stored.row).flatMap(({ column, derived }) => (derived ? [] : [column]));
  // Masking lengthens a text, and past a limit of its cell a value of the file would become one nobody can read.
  const inFile = unread.length > 0 ? unreadableColumns(table, input).map(({ column }) => column) : [];
  const lost = unread.find((column) => !inFile.includes(column));
  if (lost !== undefined) {
    const place = `tables.${table}[${index}].${lost}`;
    const words = inEachLanguage((language) => TRANSFER_REFUSAL_OF.maskedTooLong[language](place));
    return { issue: { path: ["tables", table, index, lost], ...issueWords(words) } };
  }
  return {
    ...stored,
    ...(Object.keys(lists).length > 0 ? { lists } : {}),
    ...(unread.length > 0 ? { unread } : {}),
  };
}

function excessIssue(
  table: ProjectDataTable,
  index: number,
  { limit, column, max }: ProjectDataExcess,
): StoredListIssue {
  const path = ["tables", table, index, ...(column === undefined ? [] : [column])];
  const words = {
    length: () => projectDataValueTooLong(path),
    depth: () => projectDataValueTooDeep(table, index, String(column), max),
    bytes: () => issueWords(projectDataRowTooLarge(table, index)),
  }[limit]();
  return { path, ...words };
}

/**
 * Why an import refuses the row it would store (`maskedForm`'s row), or undefined: a value or the row passes a limit
 * (`projectDataRowExcess`, the measure writes and exports use too). The stored value is checked and not the file's,
 * because redaction lengthens a value. A cell nobody can read is taken as it is and every reader says so, so whatever an
 * export writes imports again.
 *
 * @internal test-only (the import paths call it through `importedRow`)
 */
export function storedRowIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  index: number,
): StoredListIssue | undefined {
  const [excess] = projectDataRowExcess(table, row);
  return excess && excessIssue(table, index, excess);
}
