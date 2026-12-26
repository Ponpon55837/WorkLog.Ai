import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  MAX_PROJECT_DATA_ROW_BYTES,
  projectDataRowExcess,
  readStoredJsonTimes,
  readStoredTime,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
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
  reportPresentationStateSchema,
} from "@work-intelligence/schema";
import { redactArchitectureDiagramSource } from "./diagram-source-redaction.js";
import { rewrittenItems } from "./outstanding-item-membership.js";
import { redactRow } from "./project-data-export.js";

interface StoredListIssue {
  path: (string | number)[];
  message: string;
}

/**
 * A stored time the file spelled another way, kept as the file's spelling of that column's time only, never the
 * column's text. A JSON column's respelled times are not kept: no hash an import carries reads them (#659 red team
 * mfix L-b, pinned by a test in import-respelled-times).
 */
interface RespelledTime {
  readonly column: string;
  readonly entry: TimeColumnEntry;
  readonly spelling: string;
}

/** Per table and row id (`respelledKey`), the times `importedRow` respelled in that row. */
export type RespelledTimes = Map<string, readonly RespelledTime[]>;

export function respelledKey(table: ProjectDataTable, row: ProjectDataRow): string {
  return JSON.stringify([table, String(row.id)]);
}

/**
 * The file's spelling of a respelled time, or undefined when `stored` no longer holds its stored value. Time spellings
 * pass `readInstant`'s pattern only, so nothing the masker would change is ever spelled back.
 */
export function spelledBack(time: RespelledTime, stored: unknown): string | undefined {
  const read = readStoredTime(time.entry, time.spelling);
  return read.kind === "stored" && read.value === stored ? time.spelling : undefined;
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
      /** Each column it respelled to a text, for the import to carry the hashes over (`carryTimeHashesOverRespelling`). */
      respelled: RespelledTime[];
      /** A Session row's lists where masking changed them (`rewrittenList`). */
      lists?: RewrittenLists;
      issue?: undefined;
    }
  | { issue: StoredListIssue };

/**
 * Stored lists an import writes in one spelling. The reads' byte bounds are derived from the compact form, so an
 * import stores a list of strings as `JSON.stringify` of its parsed array: whitespace a file added is gone, each string
 * keeps its value, order and repeats, and what every write stores is unchanged. A list with any other entry is kept as
 * the file has it, since re-serializing could change a number or an object's keys.
 *
 * An import may refuse a stored value only by a bound at or above the largest value any write path of any version
 * stores; otherwise it would refuse a file the product wrote. `sessions.changed_files_json` has no such bound (a
 * metadata merge adds to it with no total), so it is compacted and has no bound of its own here, only the 2,000,000
 * characters every stored value has (`storedRowIssue`); a read that meets a list above its load bound says so instead.
 */
const STORED_LISTS: Partial<Record<ProjectDataTable, string>> = {
  knowledge: "applies_to_json",
  knowledge_candidates: "applies_to_json",
  sessions: "changed_files_json",
};

/** Per table, its stored times (`TIME_COLUMNS`) and the stored times inside its JSON (`TIME_JSON_FIELDS`). */
const TABLE_TIMES = new Map<string, { columns: Array<[string, TimeColumnEntry]>; json: TimeJsonField[] }>(
  [...new Set([...Object.keys(TIME_COLUMNS), ...TIME_JSON_FIELDS.map((field) => field.table)])].map((table) => [
    table,
    {
      columns: Object.entries(TIME_COLUMNS[table] ?? {}),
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
function storedTimesForm(
  table: ProjectDataTable,
  row: ProjectDataRow,
): { row: ProjectDataRow; rewritten: number; respelled: RespelledTime[] } {
  const times = TABLE_TIMES.get(table);
  if (times === undefined) return { row, rewritten: 0, respelled: [] };
  let stored = row;
  let rewritten = 0;
  const respelled: RespelledTime[] = [];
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
    if (typeof read.value === "string") respelled.push({ column, entry, spelling: value });
  }
  for (const field of times.json) {
    const value = row[field.column];
    if (typeof value !== "string") continue;
    const read = readStoredJsonTimes(field, value);
    if (read.rewritten === 0) continue;
    set(field.column, read.value);
    rewritten += read.rewritten;
  }
  return { row: stored, rewritten, respelled };
}

function parsedList(value: ProjectDataRow[string] | undefined): unknown[] | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function validPresentationState(value: ProjectDataRow[string] | undefined): boolean {
  if (typeof value !== "string") return false;
  try {
    return reportPresentationStateSchema.safeParse(JSON.parse(value)).success;
  } catch {
    return false;
  }
}

/** The row with its stored list in its one spelling; the same row when nothing changes. */
function compactStoredLists(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  const column = STORED_LISTS[table];
  if (column === undefined) return row;
  const value = row[column];
  const list = parsedList(value);
  if (list === undefined || !list.every((entry) => typeof entry === "string")) return row;
  const compact = JSON.stringify(list);
  return compact === value ? row : { ...row, [column]: compact };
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
 * The row an import stores, and what masking it hid: the file's row with its list in its one spelling, masked once.
 * Masking is a fixed point (#675: the text with its markers read again hides nothing more) and never changes what
 * stands between a list's entries, so the result `y` is compact and `redactRow(y)` is `y` itself: an export, which
 * masks every row, writes `y`, and a row an import stored imports again as the same row. Masking reads a
 * document by its value, not by how it is spelled, so compacting before or after it stores the same row
 * (`tests/storage/adv675-p10-written-form.test.ts`). A row neither step changes is returned as it is.
 */
export function importedForm(
  table: ProjectDataTable,
  input: ProjectDataRow,
): { row: ProjectDataRow; redactions: ReturnType<typeof redactRow>["redactions"] } {
  return redactRow(table, compactStoredLists(table, input), redactArchitectureDiagramSource);
}

/**
 * The one row pipeline of both import paths (the whole file and the stream), run on each row of the file as read, before
 * the stream sets any long value aside: stored times in their stored value (`storedTimesForm`), then the list in its
 * one spelling and masking (`importedForm`), then `storedRowIssue` on exactly the row that will be stored. `redactions`
 * counts what that masking hid. The respelling runs first so that the refusal bounds see the
 * stored text: a respelled baseline lengthens a page's sections by seven characters each. `respelled` keeps the file's
 * spelling of each time respelled to a text (`spelledBack`).
 */
export function importedRow(table: ProjectDataTable, input: ProjectDataRow, index: number): ImportedRow {
  // The file's row as it was read, then the row that will be stored: the stream meets the first in the file's bytes.
  if (projectDataRowExcess(table, input).some(({ limit }) => limit === "bytes"))
    return { issue: { path: ["tables", table, index], message: projectDataRowTooLargeMessage(table, index) } };
  const timed = storedTimesForm(table, importedGitFacts(table, input));
  const stored = importedForm(table, timed.row);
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
    respelled: timed.respelled,
  };
}

/**
 * Why an import refuses the row it would store (`importedForm`'s row), or undefined. Three checks, all on the stored
 * value and none on the file's: no limit of one value or one row is passed (`projectDataRowExcess`, the measure writes
 * and exports use too; redaction lengthens a value, so the file's own check does not bound what is stored), a report
 * presentation's state is valid, and appliesTo is at most 100 strings of at most 4,096 characters. A row that fails
 * would fail the same check when its export is imported, so this refuses nothing that could be exported and imported
 * again. Within the appliesTo bound a compact list is below MAX_STORED_APPLIES_TO_JSON_BYTES (every character at most a
 * six-byte escape), so the reads load every list an import stores. Together: every row an import stores exports and
 * imports again as the same row.
 *
 * Open (tests/redesign/open): write-side appliesTo (V2).
 *
 * @internal test-only (the import paths call it through `importedRow`)
 */
export function storedRowIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  index: number,
): StoredListIssue | undefined {
  const [excess] = projectDataRowExcess(table, row);
  if (excess) {
    const path = ["tables", table, index, ...(excess.column === undefined ? [] : [excess.column])];
    return {
      path,
      message:
        excess.limit === "bytes"
          ? projectDataRowTooLargeMessage(table, index)
          : excess.limit === "depth"
            ? `tables.${table}[${index}].${excess.column} 的巢狀層數不可超過 ${excess.max} 層。`
            : projectDataValueTooLongMessage(path),
    };
  }
  if (table === "report_presentations" && !validPresentationState(row.state_json))
    return {
      path: ["tables", table, index, "state_json"],
      message: `tables.${table}[${index}].state_json 遮蔽憑證之後不是有效的報告排版設定。`,
    };
  if (table !== "knowledge" && table !== "knowledge_candidates") return undefined;
  const value = row.applies_to_json;
  if (value === undefined || value === null) return undefined;
  const list = parsedList(value);
  if (
    list !== undefined &&
    list.length <= MAX_STORED_APPLIES_TO_ENTRIES &&
    list.every((entry) => typeof entry === "string" && entry.length <= MAX_STORED_APPLIES_TO_ENTRY_LENGTH)
  )
    return undefined;
  return {
    path: ["tables", table, index, "applies_to_json"],
    message: `tables.${table}[${index}].applies_to_json 必須是最多 ${MAX_STORED_APPLIES_TO_ENTRIES} 筆、每筆最多 ${MAX_STORED_APPLIES_TO_ENTRY_LENGTH.toLocaleString("en-US")} 字元的文字清單（遮蔽憑證之後計算）。`,
  };
}
