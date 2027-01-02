/*
 * What a text search of Sessions reads, as SQL over a `sessions` row `s`: title, summary, the values of the work summary
 * (not its section names, or a word like "decisions" would match every Session), changed files and event summaries.
 */
import { rebound } from "./prepared-statements.js";
import { throughIndex } from "./database-schema.js";
import {
  listSearchMoreGuard,
  listSearchRowCap,
  listSearchRowGuard,
  SESSION_SEARCH_ROW_BYTES,
} from "./list-search-scan.js";
import { foldedSql, holdsWordSql } from "./search-fold.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql, storedEntriesSql } from "./stored-cell-sql.js";

const COLUMN_BYTES_SQL = `COALESCE(octet_length(s.title), 0) + COALESCE(octet_length(s.summary), 0)
  + COALESCE(octet_length(s.work_summary_json), 0) + COALESCE(octet_length(s.changed_files_json), 0)`;
/** The event bytes are summed only when a word was not found in the columns, at most once per row. */
const EVENT_BYTES_SQL = `(SELECT COALESCE(SUM(octet_length(charged_events.summary)), 0) FROM ${throughIndex("idx_events_session_occurred", "charged_events")}
     WHERE charged_events.session_id = s.id)`;
const SUMMARY_SQL = storedCaseSql("s.work_summary_json", CELLS.sessions.work_summary_json, {
  value: "s.work_summary_json",
  absent: "'{}'",
  unreadable: "'{}'",
});
const SUMMARY_LINES_SQL = `json_each(${SUMMARY_SQL}) section,
              json_each(CASE WHEN section.type = 'array' THEN section.value ELSE '[]' END) line`;
const CHANGED_FILES_SQL = `json_each(${storedEntriesSql("s.changed_files_json", CELLS.sessions.changed_files_json)}) file`;

const unreadableSql = (column: "work_summary_json" | "changed_files_json") =>
  storedCaseSql(`s.${column}`, CELLS.sessions[column], { value: "0", absent: "0", unreadable: "1" });
/** 1 for a Session `s` of which nobody can read a text that is searched, so that a word of it cannot be found. */
export const SESSION_TEXT_UNREADABLE_SQL = `(${unreadableSql("work_summary_json")} OR ${unreadableSql("changed_files_json")})`;

/** Conditions on a `sessions` row `s`, joined with AND. */
export interface SessionConditions {
  readonly clauses: readonly string[];
  readonly parameters: ReadonlyArray<string | number | null>;
}

/** The bytes of everything a search may read of `s`, which the row cap is held against. */
export const SESSION_TEXT_BYTES_SQL = `${COLUMN_BYTES_SQL} + ${EVENT_BYTES_SQL}`;

const SESSION_ID = rebound("$id");

/** Each value `sessionTextClause` compares of the Session `$id`, folded as it folds it, one per row. */
export const SESSION_TEXT_VALUES_SQL = `SELECT ${foldedSql("s.title")} AS value FROM sessions s WHERE s.id = ${SESSION_ID}
  UNION ALL SELECT ${foldedSql("s.summary")} FROM sessions s WHERE s.id = ${SESSION_ID}
  UNION ALL SELECT ${foldedSql("line.value")} FROM sessions s, ${SUMMARY_LINES_SQL} WHERE s.id = ${SESSION_ID}
  UNION ALL SELECT ${foldedSql("file.value")} FROM sessions s, ${CHANGED_FILES_SQL} WHERE s.id = ${SESSION_ID}
  UNION ALL SELECT ${foldedSql("e.summary")} FROM ${throughIndex("idx_events_session_occurred", "e")} WHERE e.session_id = ${SESSION_ID}`;

/** Whether a search leaves out a Session larger than the row cap (`runListSearchScan` counts it), or reads every one. */
export type SearchedText = "capped" | "every";

/**
 * True for a Session that holds every word, compared by `holdsWordSql`. The check sits in a CASE WHEN
 * condition, which SQLite evaluates left to right and short-circuits; in a THEN branch every field was searched for
 * every word. No SQL comment: a ledger keys the statement by its text with whitespace runs made one space, which would
 * join a `--` comment with what follows it.
 */
function sessionTextClause(words: readonly string[], text: SearchedText): { sql: string; parameters: string[] } {
  const cap = listSearchRowCap(SESSION_SEARCH_ROW_BYTES);
  const row = (index: number) =>
    text === "every" ? "" : `${listSearchRowGuard("s.rowid", COLUMN_BYTES_SQL, index, cap)} AND`;
  const events = text === "every" ? "" : `${listSearchMoreGuard("s.rowid", EVENT_BYTES_SQL)} AND`;
  const perWord = words.map(
    (_, index) =>
      `CASE WHEN ${row(index)} (${holdsWordSql("s.title")} OR ${holdsWordSql("s.summary")}
          OR EXISTS (
            SELECT 1
            FROM ${SUMMARY_LINES_SQL}
            WHERE ${holdsWordSql("line.value")}
          )
          OR EXISTS (
            SELECT 1
            FROM ${CHANGED_FILES_SQL}
            WHERE ${holdsWordSql("file.value")}
          )
          OR ${events} EXISTS (
            SELECT 1 FROM ${throughIndex("idx_events_session_occurred", "search_events")}
            WHERE search_events.session_id = s.id AND ${holdsWordSql("search_events.summary")}
          )) THEN 1 ELSE 0 END`,
  );
  return { sql: `(${perWord.join(" AND ")})`, parameters: words.flatMap((word) => [word, word, word, word, word]) };
}

/** `filter` for the Sessions whose text holds every word: last, so that a row the rest rejects is not read. */
export function withWords(
  filter: SessionConditions,
  words: readonly string[],
  searched: SearchedText = "every",
): SessionConditions {
  if (words.length === 0) return filter;
  const text = sessionTextClause(words, searched);
  return { clauses: [...filter.clauses, text.sql], parameters: [...filter.parameters, ...text.parameters] };
}
