import {
  boundedText,
  MAX_PROJECT_DATA_ROW_BYTES,
  MAX_PROJECT_DATA_VALUE_LENGTH,
  PROJECT_DATA_EXPORT_COLUMNS,
  projectDataRowExcess,
  type ProjectDataExcess,
  type ProjectDataTable,
} from "@work-intelligence/core";
import type { DatabaseSync } from "node:sqlite";
import { RefusalError } from "./refusal-error.js";

type MessageLanguage = "zh-TW" | "en-US";
/** What a copy that does not fit keeps: ids and short values whole, the start of a longer text, a list's first items. */
const KEPT_TEXT_UNITS = 200;
const KEPT_ITEMS = 100;
/** What the caller can do about a refused write. */
export type OversizeRemedy = "session" | "resend" | "copy" | "report_request" | "report_summary";

const SESSION_FIELDS: Readonly<Record<string, string>> = {
  summary: "summary",
  work_summary_json: "workSummary",
  changed_files_json: "changedFiles",
  changed_files_provenance_json: "changedFilesProvenance",
  changed_file_changes_json: "changedFileChanges",
  verification_json: "verification",
};
/** A refused value as its message names it, each part already worded. */
interface SaidExcess {
  readonly field: string;
  readonly size: string;
  readonly unit: string;
  readonly max: string;
  /** What the field holds now, when that is known. */
  readonly held?: string;
}

const TEXT: Record<
  MessageLanguage,
  {
    wholeRow: string;
    named: (field: string) => string;
    units: Record<ProjectDataExcess["limit"], string>;
    say: (excess: SaidExcess) => string;
    remedy: Record<OversizeRemedy, string>;
  }
> = {
  "en-US": {
    wholeRow: "The whole Session",
    named: (field: string) => field,
    units: { length: "characters", depth: "levels of nesting", bytes: "bytes" },
    say: ({ field, size, unit, max, held }) =>
      `${field} would be ${size} ${unit}; the limit is ${max}${held === undefined ? "" : ` and it now holds ${held}`}. Nothing was stored. `,
    remedy: {
      session:
        "Send a shorter value to replace it (mode `replace`; for file lists changedFilesMode `replace`, with changedFiles sent in the same call), or record the rest in another Session linked to this one.",
      resend:
        "Shorten it (keep the conclusion, not the whole output) and send the call again with the same idempotencyKey.",
      copy: "Another record of this Session holds many copies of the passage to hide. Take the passage out of the text you save, instead of hiding it, and send it again. The copies in that record stay; to remove them, void this Session and delete it permanently.",
      report_request: "Ask for a shorter range, or for one project.",
      report_summary: "Shorten the blocks and publish again.",
    },
  },
  "zh-TW": {
    wholeRow: "這筆工作記錄整筆",
    named: (field: string) => `${field} `,
    units: { length: "字元", depth: "層巢狀", bytes: "位元組" },
    say: ({ field, size, unit, max, held }) =>
      `${field}會變成 ${size} ${unit}，上限是 ${max}${held === undefined ? "" : `，目前是 ${held}`}。這次沒有寫入任何資料。`,
    remedy: {
      session:
        "請用取代的方式寫入較短的內容（摘要用 mode `replace`，檔案清單用 changedFilesMode `replace`，並在同一次呼叫連同 changedFiles 一起送），或另開一筆接續這筆的工作記下其餘部分。",
      resend: "請縮短內容（留下結論，不必貼整段輸出），用同一個 idempotencyKey 重送。",
      copy: "這筆工作的另一筆記錄裡有很多份要隱藏的同一段文字。請從要保存的內容刪掉那一段（不要用隱藏），再送一次。那筆記錄裡的幾份會留著；要移除，請把這筆工作作廢後永久刪除。",
      report_request: "請改用較短的期間，或只選一個專案。",
      report_summary: "請縮短各段落後再發布。",
    },
  },
};

const TEXT_COLUMNS: readonly string[] = PROJECT_DATA_EXPORT_COLUMNS.sessions;
const OCTETS = TEXT_COLUMNS.map((column) => `coalesce(octet_length(${column}), 0)`);
// octet_length reads the record's header alone, and is at least the UTF-16 length; a unit is at most six JSON bytes.
const MAY_EXCEED = `SELECT max(${OCTETS.join(", ")}) > ${MAX_PROJECT_DATA_VALUE_LENGTH}
    OR (${OCTETS.join(" + ")}) * 6 + ${TEXT_COLUMNS.length * 64} > ${MAX_PROJECT_DATA_ROW_BYTES} AS over
  FROM sessions WHERE id = ?`;

/**
 * A write that would store what no import takes (`projectDataRowExcess`). It is thrown inside the write's transaction,
 * so nothing of the write is stored, and the same call can be sent again under its idempotency key.
 */
export class StoredValueTooLargeError extends RefusalError {
  public constructor(
    /** The field of the request, or undefined for the Session's row as a whole. */
    public readonly field: string | undefined,
    public readonly excess: ProjectDataExcess,
    public readonly remedy: OversizeRemedy,
    /** What the field holds now, in the unit of `excess.size`. */
    public readonly held?: number,
  ) {
    super("stored_value_too_large");
    this.name = "StoredValueTooLargeError";
    this.message = this.describe("en-US");
  }

  public override describe(language: MessageLanguage): string {
    const text = TEXT[language];
    const number = (value: number) => value.toLocaleString("en-US");
    const said = text.say({
      field: this.field === undefined ? text.wholeRow : text.named(this.field),
      size: number(this.excess.size),
      unit: text.units[this.excess.limit],
      max: number(this.excess.max),
      ...(this.held === undefined ? {} : { held: number(this.held) }),
    });
    return `${said}${text.remedy[this.remedy]}`;
  }
}

/**
 * What a write left over a limit it was not already as far over, so a row an older version stored over a limit can still
 * be read, edited and made smaller:
 *
 *   refuse(w) ⟺ ∃ x ∈ over(row'): size(x, row') > size(x, row)
 */
function grown(
  before: readonly ProjectDataExcess[],
  after: readonly ProjectDataExcess[],
): ProjectDataExcess | undefined {
  const held = (one: ProjectDataExcess) =>
    before.find((other) => other.column === one.column && other.limit === one.limit)?.size ?? 0;
  return after.find((excess) => excess.size > held(excess));
}

/** The limit `after` is over by more than `before`, the same row until now. */
export function grownExcess(
  table: ProjectDataTable,
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): ProjectDataExcess | undefined {
  return grown(projectDataRowExcess(table, before), projectDataRowExcess(table, after));
}

function sessionRow(db: DatabaseSync, sessionId: string): Record<string, unknown> | undefined {
  return db.prepare(`SELECT ${TEXT_COLUMNS.join(", ")} FROM sessions WHERE id = ?`).get(sessionId) as
    Record<string, unknown> | undefined;
}

function shortened(value: unknown): unknown {
  if (typeof value === "string") return value.length > KEPT_TEXT_UNITS ? boundedText(value) : value;
  if (Array.isArray(value)) return value.slice(0, KEPT_ITEMS).map(shortened);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, shortened(one)]));
}

/**
 * `copy`, the masked JSON value in which a write keeps what it replaced: whole when it fits in one stored value, else
 * shortened. The old value may be one an import took at the limit, and keeping it must not refuse the edit.
 */
export function keptCopy<T extends object>(copy: T): T {
  return JSON.stringify(copy).length <= MAX_PROJECT_DATA_VALUE_LENGTH ? copy : (shortened(copy) as T);
}

/** Refuses a new row a write is about to store. */
export function refuseOversizedRow(
  table: ProjectDataTable,
  row: Readonly<Record<string, unknown>>,
  field: (column: string | undefined) => string,
  remedy: OversizeRemedy,
): void {
  const [excess] = projectDataRowExcess(table, row);
  if (excess) throw new StoredValueTooLargeError(field(excess.column), excess, remedy);
}

/** over(row) of the stored Session; the row is read only when its sizes say it may be over a limit. */
function sessionExcess(db: DatabaseSync, sessionId: string): ProjectDataExcess[] {
  const may = db.prepare(MAY_EXCEED).get(sessionId) as { over: number } | undefined;
  return may?.over ? projectDataRowExcess("sessions", sessionRow(db, sessionId)!) : [];
}

/**
 * Whether a Session written with `values` could be over a limit, without a read. With T the units of all its texts,
 * T ≤ V ⟹ every |v| ≤ V, and M ≤ 6T + the short columns < R.
 */
export function mayExceedLimits(values: Readonly<Record<string, unknown>>): boolean {
  const units = Object.values(values).reduce<number>(
    (sum, value) => sum + (typeof value === "string" ? value.length : 0),
    0,
  );
  return units > MAX_PROJECT_DATA_VALUE_LENGTH;
}

/** Refuses a write that made the Session `grown`. */
function refuseGrownSession(
  db: DatabaseSync,
  sessionId: string,
  before: readonly ProjectDataExcess[],
  remedy: OversizeRemedy = "session",
): void {
  const excess = grown(before, sessionExcess(db, sessionId));
  if (!excess) return;
  const field = excess.column === undefined ? undefined : (SESSION_FIELDS[excess.column] ?? excess.column);
  throw new StoredValueTooLargeError(field, excess, remedy);
}

/**
 * Begins the check of a finalize that writes `values`, over the Session `rewritten` when it rewrites one. The answer
 * ends it once everything is written: it refuses the Session when it grew over a limit. Only a Session this long can,
 * or one in which markers replaced text (`hidden`), so only then is it read.
 */
export function beginFinalizeCheck(
  db: DatabaseSync,
  rewritten: string | undefined,
  values: Readonly<Record<string, unknown>>,
): (sessionId: string, hidden: boolean) => void {
  const mayExceed = mayExceedLimits(values);
  const before = mayExceed && rewritten !== undefined ? sessionExcess(db, rewritten) : [];
  return (sessionId, hidden) => {
    if (hidden || mayExceed) refuseGrownSession(db, sessionId, before, "resend");
  };
}

/** Makes a write, run inside its transaction, one that `refuseGrownSession` checks. */
type CheckedWrite = <Found, Written>(write: (found: Found) => Written) => (found: Found) => Written;

/**
 * One write of a Session. `run` opens the transaction and gives the part of it that writes to `checked`; an answer made
 * without that part (a refusal, a repeated call) reads nothing for the check.
 */
export function runSessionWrite<T>(db: DatabaseSync, sessionId: string, run: (checked: CheckedWrite) => T): T {
  try {
    return run((write) => (found) => {
      const before = sessionExcess(db, sessionId);
      const result = write(found);
      refuseGrownSession(db, sessionId, before);
      return result;
    });
  } catch (error) {
    if (!(error instanceof StoredValueTooLargeError) || error.excess.limit !== "length") throw error;
    // The write is rolled back, so the row again holds what the caller can replace: its size is part of the answer.
    const column = Object.keys(SESSION_FIELDS).find((name) => SESSION_FIELDS[name] === error.field);
    const held = column === undefined ? undefined : sessionRow(db, sessionId)?.[column];
    if (typeof held !== "string") throw error;
    throw new StoredValueTooLargeError(error.field, error.excess, error.remedy, held.length);
  }
}
