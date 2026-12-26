/*
 * The text search of the Sessions list (#659), read from the `session_text` projection. For a filter F and the words T,
 * in one snapshot:
 *
 *   matches = { s in Index | s not in U, F(s), T(s) }  ∪  { s in U | F(s), T(s) by the substring predicate }
 *
 * U is what the index may hold wrongly or not at all: the Sessions queued above the projection's checkpoint and the ones
 * it passed over (`projection_skips`). So the answer is the substring predicate's whatever the state of the index; at
 * rest U holds only oversized records. Without a readable index the caller scans, as it does for a word the index cannot
 * look up (`lookUp`).
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { PLACE_SEQ_BITS, placeMinute, SESSION_TEXT, textRowid } from "./projector/session-text.js";
import { projectionStanding, unreadableReason } from "./projector/projector.js";
import { byIdList, idListJson } from "./query/single-candidate.js";

/** What the index holds as another character: NUL, the separator (with all controls), and what the tokenizer replaces. */
const UNINDEXED = /[\p{Cc}\p{Cs}\ufffd-\uffff]/u;
const LAST_CHARACTERS = "\u{10ffff}".repeat(3);
const SEQ_MASK = 2 ** PLACE_SEQ_BITS - 1;

type Parameter = string | number | null;

export interface TextMatch {
  readonly id: string;
  readonly completed_at: string;
  readonly walk_seq: number;
}

/** A condition on the display key of `s`, with the completion times it lies between so that the index can seek. */
export interface KeyBound {
  readonly sql: string;
  readonly parameters: readonly Parameter[];
  readonly from?: string;
  readonly to?: string;
}

/** What the list's own filter says, for rows of the index and for the Sessions of U. */
export interface SessionTextFilter {
  /** Without the words, on columns of `s`; `narrow` when `session_texts` has them all. */
  readonly rows: { readonly clauses: readonly string[]; readonly parameters: readonly Parameter[] };
  readonly narrow: boolean;
  /** With every word as the substring predicate. */
  readonly scanned: { readonly clauses: readonly string[]; readonly parameters: readonly Parameter[] };
  readonly completed: { readonly from?: string; readonly before?: string };
}

const NO_BOUND: KeyBound = { sql: "", parameters: [] };
const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

/**
 * How each word is looked up. Three characters or more: a phrase of trigrams. One or two: every place in the index whose
 * trigram starts with it (`short`), which costs the word's occurrences, not the Sessions. Left for the substring
 * predicate: a word with a character the index replaces, and one ASCII character, which occurs more often than there
 * are Sessions to read.
 */
function lookUp(words: readonly string[]): { long: string[]; short: string[]; left: string[] } {
  const found = { long: [] as string[], short: [] as string[], left: [] as string[] };
  for (const word of words) {
    const length = [...word].length;
    if (UNINDEXED.test(word) || (length === 1 && word < "\x80")) found.left.push(word);
    else (length >= 3 ? found.long : found.short).push(word);
  }
  return found;
}

const SHORT_WORD_SQL = "SELECT doc FROM session_text_terms WHERE term >= ? AND term <= ?";

export class SessionTextSearch {
  private readonly source: string;
  /** The rowids come from the full-text index in their order; otherwise from a short word's places, in none. */
  private readonly ordered: boolean;
  private readonly where: string;
  private readonly parameters: readonly SQLInputValue[];

  private constructor(
    private readonly db: DatabaseSync,
    private readonly filter: SessionTextFilter,
    { long, short }: { long: readonly string[]; short: readonly string[] },
    private readonly unsettled: string,
    private readonly hasUnsettled: boolean,
  ) {
    const row = filter.narrow ? "s" : "t";
    this.ordered = long.length > 0;
    // The short words that filter the rows; without a longer word the first of them gives the rows.
    const filters = this.ordered ? short : short.slice(1);
    const places = (word: string) => [word, word + LAST_CHARACTERS];
    this.source = `${this.ordered ? "session_text_fts f" : `(SELECT DISTINCT doc AS rowid FROM (${SHORT_WORD_SQL})) f`}
      CROSS JOIN ${throughIndex("idx_session_texts_place", row)}
      ON ${row}.completed_minute = f.rowid >> ${PLACE_SEQ_BITS} AND ${row}.walk_seq = f.rowid & ${SEQ_MASK}
      ${filter.narrow ? "" : `CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = t.session_id`}`;
    const { from, before } = filter.completed;
    this.where =
      [
        ...(this.ordered ? ["session_text_fts MATCH ?"] : []),
        // `+`: as a bound on the rowid, FTS5 would run the MATCH once per place of the short word.
        ...filters.map(() => `+f.rowid IN (${SHORT_WORD_SQL})`),
        ...(hasUnsettled ? [`${row}.session_id NOT IN (SELECT value FROM json_each(?))`] : []),
        ...(from === undefined ? [] : ["f.rowid >= ?"]),
        ...(before === undefined ? [] : ["f.rowid <= ?"]),
        ...filter.rows.clauses,
      ].join(" AND ") || "1";
    this.parameters = [
      ...(this.ordered ? [long.map(phrase).join(" AND ")] : places(short[0]!)),
      ...filters.flatMap(places),
      ...(hasUnsettled ? [unsettled] : []),
      ...(from === undefined ? [] : [textRowid(placeMinute(from), 0)]),
      ...(before === undefined ? [] : [textRowid(placeMinute(before), SEQ_MASK)]),
      ...filter.rows.parameters,
    ];
  }

  /**
   * The search, or undefined when the caller has to scan. `filterFor` builds the list's filter with the words it is
   * given as substring clauses.
   */
  public static open(
    db: DatabaseSync,
    words: readonly string[],
    filterFor: (left: readonly string[]) => SessionTextFilter,
  ): SessionTextSearch | undefined {
    // The index's state and its rows are of one snapshot, or the state says nothing about the rows.
    if (!db.isTransaction) return undefined;
    if (unreadableReason(projectionStanding(db, SESSION_TEXT), SESSION_TEXT)) return undefined;
    const { long, short, left } = lookUp(words);
    if (long.length + short.length === 0) return undefined;
    const unsettled = (
      db
        .prepare(
          `SELECT entity_id AS id FROM ${throughIndex("idx_record_changes_revision", "c")}
           WHERE revision > (SELECT last_revision FROM projection_state WHERE name = $name) AND entity_type = 'session'
           UNION SELECT entity_id FROM projection_skips WHERE name = $name AND entity_type = 'session'`,
        )
        .all({ $name: SESSION_TEXT.name }) as Array<{ id: string }>
    ).map(({ id }) => id);
    return new SessionTextSearch(db, filterFor(left), { long, short }, idListJson(unsettled), unsettled.length > 0);
  }

  /** The number of matches inside `bound`: one full-text row and one index seek per match, whatever the text's size. */
  public count(bound: KeyBound = NO_BOUND): number {
    const { sql, parameters } = this.bounded(bound);
    const { count } = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${this.source} WHERE ${sql}`)
      .get(...parameters) as { count: number };
    return count + this.scan(bound).length;
  }

  /**
   * The first `limit` matches inside `bound`, newest first (`desc`) or oldest first. The full-text rows come in the
   * order of their minute, so the walk ends with the minute that holds the `limit`-th match; that minute is read whole
   * and ordered by (completed_at, walk_seq). The places of a short word have no order: all of its matches are sorted.
   */
  public first(limit: number, bound: KeyBound = NO_BOUND, direction: "asc" | "desc" = "desc"): TextMatch[] {
    if (limit <= 0) return [];
    const { sql, parameters } = this.bounded(bound);
    const down = direction === "desc";
    // The place of the last of the first `limit` matches, or of the last match when there are fewer.
    const last = `(SELECT ${down ? "MIN" : "MAX"}(place) FROM (SELECT f.rowid AS place FROM ${this.source} WHERE ${sql}
      ORDER BY f.rowid ${direction} LIMIT ?))`;
    const cut = down
      ? `f.rowid >= ${last} >> ${PLACE_SEQ_BITS} << ${PLACE_SEQ_BITS}`
      : `f.rowid <= ${last} | ${SEQ_MASK}`;
    const rows = this.db
      .prepare(
        `SELECT s.${this.filter.narrow ? "session_id" : "id"} AS id, s.completed_at, s.walk_seq
         FROM ${this.source} WHERE ${sql} ${this.ordered ? `AND ${cut}` : ""}
         ORDER BY s.completed_at ${direction}, s.walk_seq ${direction} LIMIT ?`,
      )
      .all(...parameters, ...(this.ordered ? [...parameters, limit] : []), limit) as unknown as TextMatch[];
    const scanned = this.scan(bound);
    if (scanned.length === 0) return rows;
    const sign = down ? -1 : 1;
    return [...rows, ...scanned]
      .sort(
        (a, b) =>
          sign * (a.completed_at < b.completed_at ? -1 : a.completed_at > b.completed_at ? 1 : a.walk_seq - b.walk_seq),
      )
      .slice(0, limit);
  }

  private bounded({ sql, parameters, from, to }: KeyBound): { sql: string; parameters: SQLInputValue[] } {
    return {
      sql: [
        this.where,
        ...(from === undefined ? [] : ["f.rowid >= ?"]),
        ...(to === undefined ? [] : ["f.rowid <= ?"]),
        ...(sql === "" ? [] : [sql]),
      ].join(" AND "),
      parameters: [
        ...this.parameters,
        ...(from === undefined ? [] : [textRowid(placeMinute(from), 0)]),
        ...(to === undefined ? [] : [textRowid(placeMinute(to), SEQ_MASK)]),
        ...parameters,
      ],
    };
  }

  /** The matches of U, by the substring predicate. */
  private scan({ sql, parameters }: KeyBound): TextMatch[] {
    if (!this.hasUnsettled) return [];
    const { scanned } = this.filter;
    return this.db
      .prepare(
        `SELECT s.id, s.completed_at, s.walk_seq FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         WHERE ${[...scanned.clauses, ...(sql === "" ? [] : [sql])].join(" AND ")}`,
      )
      .all(this.unsettled, ...scanned.parameters, ...parameters) as unknown as TextMatch[];
  }
}
