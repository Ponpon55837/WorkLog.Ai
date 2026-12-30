import { LanguageError } from "@work-intelligence/shared/language-error";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

export type DatabaseUnavailableReason = "busy" | "read_only" | "disk_full";

type SqliteError = {
  code?: unknown;
  errcode?: unknown;
  errstr?: unknown;
  message?: unknown;
  cause?: unknown;
};

type ErrorClassifier = {
  primaryCodes: readonly number[];
  codes: readonly string[];
  text: RegExp;
};

/** `long_write` is a busy database whose holder said what it is doing. */
const UNAVAILABLE_TEXT: Record<DatabaseUnavailableReason | "long_write", Record<DisplayLanguage, string>> = {
  busy: {
    "zh-TW": "資料庫暫時忙碌，請稍後再試",
    "en-US": "The database is busy. Try again later.",
  },
  long_write: {
    "zh-TW":
      "另一個 Work Intelligence 程序正在升級、刪除或整理這個資料庫，還沒有完成；資料越多，需要的時間越長。這次沒有保存任何內容。請等它完成後再試；用同一個鍵（idempotencyKey）重送只會保存一筆。",
    "en-US":
      "Another Work Intelligence process is still upgrading, deleting from or tidying this database; the more data, the longer it takes. Nothing was saved. Wait for it to finish, then try again; sending again with the same key (idempotencyKey) saves only one record.",
  },
  read_only: {
    "zh-TW":
      "資料庫目前是唯讀狀態，這次寫入沒有保存；讀取仍可使用。請確認資料庫檔案與所在資料夾可以寫入（未設為唯讀、不在唯讀磁碟上）後再試。",
    "en-US":
      "The database is read-only right now, so this write was not saved; reading still works. Make sure the database file and its folder can be written (not set to read-only, not on a read-only disk), then try again.",
  },
  disk_full: {
    "zh-TW": "磁碟空間不足，這次寫入沒有保存；已保存的資料沒有變更。請釋放資料庫所在磁碟的空間後再試。",
    "en-US":
      "The disk is full, so this write was not saved; data already saved is unchanged. Free up space on the disk that holds the database, then try again.",
  },
};
export const DATABASE_BUSY_MESSAGE = UNAVAILABLE_TEXT.busy["zh-TW"];
export const DATABASE_READ_ONLY_MESSAGE = UNAVAILABLE_TEXT.read_only["zh-TW"];
export const DATABASE_DISK_FULL_MESSAGE = UNAVAILABLE_TEXT.disk_full["zh-TW"];

const LONG_WRITE_CODE = "DATABASE_LONG_WRITE";
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;
const SQLITE_FULL = 13;
const SQLITE_CANTOPEN = 14;
const CLASSIFIERS: ReadonlyArray<readonly [DatabaseUnavailableReason, ErrorClassifier]> = [
  [
    "busy",
    {
      primaryCodes: [SQLITE_BUSY, SQLITE_LOCKED],
      codes: ["SQLITE_BUSY", "SQLITE_LOCKED", "DATABASE_BUSY", LONG_WRITE_CODE],
      text: /\b(?:SQLITE_BUSY|SQLITE_LOCKED|database (?:table |schema )?is (?:locked|busy))\b/i,
    },
  ],
  [
    "read_only",
    {
      primaryCodes: [SQLITE_READONLY],
      // EROFS comes from the file system (for example a backup staging file on a read-only volume), not SQLite.
      codes: ["SQLITE_READONLY", "DATABASE_READ_ONLY", "EROFS"],
      text: /\b(?:SQLITE_READONLY\w*|attempt to write a readonly database)\b/i,
    },
  ],
  [
    "disk_full",
    {
      primaryCodes: [SQLITE_FULL],
      // SQLite reports a write that ran out of space as SQLITE_FULL; file-system writes carry ENOSPC, or EDQUOT where a quota ends.
      codes: ["SQLITE_FULL", "DATABASE_DISK_FULL", "ENOSPC", "EDQUOT"],
      text: /\b(?:SQLITE_FULL|database or disk is full|ENOSPC|no space left on device)\b/i,
    },
  ],
];
// Not a reason a write is unavailable: an upgrade that hits it tells the user to look at the disk (B32 round 9, N-1).
const DISK_IO: ErrorClassifier = {
  primaryCodes: [SQLITE_IOERR, SQLITE_CANTOPEN],
  codes: ["EIO"],
  text: /\b(?:disk I\/O error|unable to open database file)\b/i,
};

/** Another process announced a long write, and it did not end while the caller could wait. */
export class LongWriteInProgressError extends LanguageError {
  public readonly code = LONG_WRITE_CODE;

  public constructor(options?: ErrorOptions) {
    super(UNAVAILABLE_TEXT.long_write, options);
    this.name = "LongWriteInProgressError";
  }
}

function matches(candidate: SqliteError, classifier: ErrorClassifier): boolean {
  if (typeof candidate.errcode === "number" && classifier.primaryCodes.includes(candidate.errcode & 0xff)) {
    return true;
  }
  if (typeof candidate.code === "string" && classifier.codes.includes(candidate.code)) {
    return true;
  }
  return [candidate.errstr, candidate.message].some(
    (value) => typeof value === "string" && classifier.text.test(value),
  );
}

/** The error and its causes, each once: a chain may be cyclic. */
function errorChain(error: unknown): SqliteError[] {
  const chain = new Set<SqliteError>();
  for (let next = error; next && typeof next === "object" && !chain.has(next); next = (next as SqliteError).cause) {
    chain.add(next);
  }
  return [...chain];
}

function someInErrorChain(error: unknown, classifier: ErrorClassifier): boolean {
  return errorChain(error).some((candidate) => matches(candidate, classifier));
}

/** The disk failed a read or write (SQLITE_IOERR, SQLITE_CANTOPEN): a newer Work Intelligence would not get past it. */
export function isDiskIoError(error: unknown): boolean {
  return someInErrorChain(error, DISK_IO);
}

/** SQLite result codes first, messages only as a fallback; busy wins because waiting alone recovers from it. */
export function databaseUnavailableReason(error: unknown): DatabaseUnavailableReason | undefined {
  return CLASSIFIERS.find(([, classifier]) => someInErrorChain(error, classifier))?.[0];
}

export function isDatabaseBusyError(error: unknown): boolean {
  return databaseUnavailableReason(error) === "busy";
}

/**
 * Some error of the cause chain came from SQLite: it has a result code.
 */
export function hasSqliteResultCode(error: unknown): boolean {
  return errorChain(error).some(({ errcode }) => typeof errcode === "number");
}

/**
 * busy by the result code alone: some error of the cause chain has a SQLite code of BUSY or LOCKED. No message is read,
 * for where an error can quote stored text (a JSON parse error does), that text decides nothing.
 */
export function hasSqliteBusyCode(error: unknown): boolean {
  return errorChain(error).some(
    ({ errcode }) => typeof errcode === "number" && [SQLITE_BUSY, SQLITE_LOCKED].includes(errcode & 0xff),
  );
}

const NOT_DATABASE: ErrorClassifier = {
  // SQLITE_CORRUPT (11) and SQLITE_NOTADB (26): the file opened, but its contents are not a usable SQLite database.
  primaryCodes: [11, 26],
  codes: ["SQLITE_CORRUPT", "SQLITE_NOTADB"],
  text: /\b(?:file is not a database|database disk image is malformed)\b/i,
};

/** The file is not a SQLite database or is damaged; permissions and locks are other causes and other answers. */
export function isNotDatabaseError(error: unknown): boolean {
  return someInErrorChain(error, NOT_DATABASE);
}

/** SQLITE_ERROR, SQLITE_TOOBIG, SQLITE_CONSTRAINT, SQLITE_MISMATCH: what a statement can fail with because of its row. */
const ROW_CODES: ReadonlySet<number> = new Set([1, 18, 19, 20]);

/**
 * environment(e) <=> some error of the cause chain has a SQLite result code outside `ROW_CODES`: the next row would
 * meet it too, so a batch ends there. Only the code decides. An item's message can quote the caller's path, and a
 * path can hold any of the words the classifiers above fall back to.
 */
export function isDatabaseEnvironmentError(error: unknown): boolean {
  return errorChain(error).some(({ errcode }) => typeof errcode === "number" && !ROW_CODES.has(errcode & 0xff));
}

/** By code, since an error that came from the background worker is a copy (`serializeError`). */
function isLongWriteInProgress(error: unknown): boolean {
  return errorChain(error).some(({ code }) => code === LONG_WRITE_CODE);
}

/** What the user is told; `error`, when given, tells a wait for a long write from any other busy database. */
export function databaseUnavailableMessage(
  reason: DatabaseUnavailableReason,
  error?: unknown,
  language: DisplayLanguage = "zh-TW",
): string {
  const cause = reason === "busy" && isLongWriteInProgress(error) ? "long_write" : reason;
  return UNAVAILABLE_TEXT[cause][language];
}
