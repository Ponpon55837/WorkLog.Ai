/*
 * The text search of the Sessions list (#659), read from the `session_text` projection. For a filter F and the words T,
 * in one snapshot:
 *
 *   matches = { s in Index | s not in U, F(s), T(s) }  ∪  { s in U | F(s), T(s) by the substring predicate }
 *
 * U is what the index may hold wrongly or not at all: the Sessions queued above the projection's checkpoint and those it
 * passed over (`projection_skips`). So the answer is the substring predicate's whatever the state of the index; at rest
 * U holds only what the index cannot.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { PageInfo } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { PLACE_SEQ_BITS, SESSION_TEXT, textRowid } from "./projector/session-text.js";
import { projectionStanding, queuedAbove, unreadableReason } from "./projector/projector.js";
import type { SessionKeyRow } from "./query/keyset-specs.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import {
  pageSlice,
  ScannedTextMatches,
  type KeyBound,
  type SessionPlace,
  type SessionTextMatches,
  type SessionTextQuery,
  type TextIndexState,
} from "./session-text-matches.js";
import { SESSION_TEXT_UNREADABLE_SQL, withWords, type SessionConditions } from "./session-text-predicate.js";
import { compareSqlText } from "./sql-text-order.js";

/** What the index holds as another character: NUL, the separator (with all controls), and what the tokenizer replaces. */
const UNINDEXED = /[\p{Cc}\p{Cs}\ufffd-\uffff]/u;
const LAST_CHARACTERS = "\u{10ffff}".repeat(3);
const SEQ_MASK = 2 ** PLACE_SEQ_BITS - 1;
const SHORT_WORD_SQL = "SELECT doc FROM session_text_terms WHERE term >= ? AND term <= ?";
const KEY = "s.completed_at, s.walk_seq";

type Match = { readonly id: string; readonly completed_at: string; readonly walk_seq: number };
type Direction = "asc" | "desc";

const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;
const compareKeys = (a: SessionKeyRow, b: SessionKeyRow) =>
  compareSqlText(a.completed_at, b.completed_at) || a.walk_seq - b.walk_seq;

/**
 * The most places in the index a short word is looked up for: two for each of the |S| Sessions. Measured, the first page
 * with its total costs the same by either way at about three. The next page of a word near the bound is slower by the
 * index, by milliseconds, where its first page is faster by tens.
 */
const MOST_PLACES_SQL = "SELECT 2 * COALESCE(MAX(rowid), 0) AS bound FROM sessions";

/**
 * How each word is looked up. Three characters or more: a phrase of trigrams (`long`). One or two: every place in the
 * index whose trigram starts with it (`short`), which costs the word's occurrences, so
 *   short(w) <=> occ(w) <= 2 * |S|
 * where the count stops one past the bound and |S| is read as the last rowid, which is no less. The rest is `left` for
 * the substring predicate, with the words that hold a character the index replaces.
 */
function lookUp(db: DatabaseSync, words: readonly string[]): { long: string[]; short: string[]; left: string[] } {
  const found = { long: [] as string[], short: [] as string[], left: [] as string[] };
  const { bound } = db.prepare(MOST_PLACES_SQL).get() as { bound: number };
  const places = db.prepare(`SELECT COUNT(*) AS n FROM (${SHORT_WORD_SQL} LIMIT ?)`);
  const isRare = (word: string) => (places.get(word, word + LAST_CHARACTERS, bound + 1) as { n: number }).n <= bound;
  for (const word of words) {
    if (UNINDEXED.test(word)) found.left.push(word);
    else if ([...word].length >= 3) found.long.push(word);
    else (isRare(word) ? found.short : found.left).push(word);
  }
  return found;
}

/** The first and the last rowid a Session of the week of `instant` can have. FTS5 takes a bound only as an integer. */
const weekStart = (instant: string) => BigInt(textRowid(instant, 0));
const weekEnd = (instant: string) => BigInt(textRowid(instant, SEQ_MASK));

/** U, in the caller's snapshot. */
function unsettledIds(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT entity_id AS id FROM record_changes
       WHERE ${queuedAbove(SESSION_TEXT.entityTypes, "(SELECT last_revision FROM projection_state WHERE name = ?)")}
       UNION SELECT entity_id FROM projection_skips WHERE name = ?`,
    )
    .all(SESSION_TEXT.name, ...SESSION_TEXT.entityTypes, SESSION_TEXT.name) as Array<{ id: string }>;
  return rows.map(({ id }) => id);
}

/**
 * U where the index can be read, for the reads of one list: asked when one first needs it, and once. The index's state
 * and its rows are of one snapshot, or the state says nothing about the rows.
 */
export function textIndexState(db: DatabaseSync): TextIndexState {
  let asked: { unsettled?: readonly string[] } | undefined;
  return () => {
    if (!asked) {
      const isReadable =
        db.isTransaction && !unreadableReason(projectionStanding(db, { projection: SESSION_TEXT }), SESSION_TEXT);
      asked = isReadable ? { unsettled: unsettledIds(db) } : {};
    }
    return asked.unsettled;
  };
}

/**
 * How many Sessions of the filter the words were not found in and have a searched text nobody can read. Each is in U, so
 * no other Session is read, unless the search itself has to read every one.
 */
export function unreadableTextCount(db: DatabaseSync, query: SessionTextQuery): number {
  const unsettled = query.sourceIsNarrow ? undefined : query.unsettled();
  if (unsettled?.length === 0) return 0;
  const words = withWords({ clauses: [], parameters: [] }, query.words);
  const clauses = [...query.filter.clauses, SESSION_TEXT_UNREADABLE_SQL, `NOT (${words.clauses.join(" AND ")})`];
  const source = unsettled ? `${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value` : query.source;
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${source} WHERE ${clauses.join(" AND ")}`)
    .get(...(unsettled ? [idListJson(unsettled)] : []), ...query.filter.parameters, ...words.parameters);
  return (row as { count: number }).count;
}

class IndexedTextMatches implements SessionTextMatches {
  /** The rowids come from the full-text index in their order; otherwise from a short word's places, in none. */
  private readonly ordered: boolean;
  private readonly from: string;
  private readonly parameters: readonly SQLInputValue[];
  private readonly scanned: SessionConditions;

  private constructor(
    private readonly db: DatabaseSync,
    query: SessionTextQuery,
    { long, short, left }: ReturnType<typeof lookUp>,
    private readonly unsettled: readonly string[],
  ) {
    this.ordered = long.length > 0;
    this.scanned = withWords(query.filter, query.words, query.searched);
    const rows = withWords(query.filter, left, query.searched);
    // The short words that filter the rows; without a longer word the first of them gives the rows.
    const filters = this.ordered ? short : short.slice(1);
    const places = (word: string) => [word, word + LAST_CHARACTERS];
    const { from, before } = query.completed;
    const where = [
      ...(this.ordered ? ["session_text_fts MATCH ?"] : []),
      // `+`: as a bound on the rowid, FTS5 would run the MATCH once per place of the short word.
      ...filters.map(() => `+f.rowid IN (${SHORT_WORD_SQL})`),
      ...(unsettled.length > 0 ? ["s.id NOT IN (SELECT value FROM json_each(?))"] : []),
      ...(from === undefined ? [] : ["f.rowid >= ?"]),
      ...(before === undefined ? [] : ["f.rowid <= ?"]),
      ...rows.clauses,
    ];
    // A filter on the columns of this index alone reads no `sessions` row.
    this.from = `FROM ${this.ordered ? "session_text_fts f" : `(SELECT DISTINCT doc AS rowid FROM (${SHORT_WORD_SQL})) f`}
      CROSS JOIN ${throughIndex("idx_sessions_walk_place", "s")} ON s.walk_seq = f.rowid & ${SEQ_MASK}
      WHERE ${where.join(" AND ") || "1"}`;
    this.parameters = [
      ...(this.ordered ? [long.map(phrase).join(" AND ")] : places(short[0]!)),
      ...filters.flatMap(places),
      ...(unsettled.length > 0 ? [idListJson(unsettled)] : []),
      ...(from === undefined ? [] : [weekStart(from)]),
      ...(before === undefined ? [] : [weekEnd(before)]),
      ...rows.parameters,
    ];
  }

  /**
   * The search, or undefined when the text has to be read: a source of few Sessions, no index to read in this snapshot,
   * or no word it can find.
   */
  public static open(db: DatabaseSync, query: SessionTextQuery): IndexedTextMatches | undefined {
    if (query.words.length === 0 || query.sourceIsNarrow) return undefined;
    const unsettled = query.unsettled();
    if (!unsettled) return undefined;
    const words = lookUp(db, query.words);
    if (words.long.length + words.short.length === 0) return undefined;
    return new IndexedTextMatches(db, query, words, unsettled);
  }

  public count(): number {
    return this.countIndexed() + this.scan().length;
  }

  public page(pageOf: (total: number) => PageInfo): { pageInfo: PageInfo; ids: string[] } {
    const unsettled = this.scan();
    const pageInfo = pageOf(this.countIndexed() + unsettled.length);
    const newest = this.merged(this.indexed(pageInfo.page * pageInfo.pageSize), unsettled);
    return { pageInfo, ids: pageSlice(newest, pageInfo) };
  }

  public first(limit: number, bound?: KeyBound): string[] {
    const indexed = this.indexed(limit, bound);
    const last = indexed.length === limit ? indexed.at(-1) : undefined;
    // A Session of U past the last row cannot be among the first `limit`, so its text is not read.
    const end = last && { sql: `AND (${KEY}) > (?, ?)`, parameters: [last.completed_at, last.walk_seq] };
    return this.merged(indexed, this.scan(bound, end)).slice(0, limit);
  }

  public place(session: SessionKeyRow): SessionPlace | undefined {
    const key = [session.completed_at, session.walk_seq];
    const tally = this.db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM((${KEY}) > (?, ?)), 0) AS newer,
           COALESCE(SUM(s.walk_seq = ?), 0) AS member ${this.from}`,
      )
      .get(...key, session.walk_seq, ...this.parameters) as { total: number; newer: number; member: number };
    const unsettled = this.scan();
    const newer = unsettled.filter((match) => compareKeys(match, session) > 0);
    const older = unsettled.filter((match) => compareKeys(match, session) < 0);
    if (tally.member + unsettled.length - newer.length - older.length === 0) return undefined;
    const { completed_at: at } = session;
    const before = this.indexed(1, { sql: `AND (${KEY}) > (?, ?)`, parameters: key, notBefore: at }, "asc");
    const after = this.indexed(1, { sql: `AND (${KEY}) < (?, ?)`, parameters: key, notAfter: at });
    return {
      position: tally.newer + newer.length + 1,
      total: tally.total + unsettled.length,
      previous_id: this.merged(before, newer).at(-1) ?? null,
      next_id: this.merged(after, older)[0] ?? null,
    };
  }

  /** One full-text row and one index seek per match, whatever the text's size. */
  private countIndexed(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS count ${this.from}`).get(...this.parameters) as { count: number })
      .count;
  }

  /** The ids of both kinds of match, newest first. */
  private merged(indexed: readonly Match[], unsettled: readonly Match[]): string[] {
    return [...indexed, ...unsettled].sort((a, b) => compareKeys(b, a)).map(({ id }) => id);
  }

  /**
   * The first `limit` matches of the index inside `bound`, newest first (`desc`) or oldest first. The full-text rows come
   * in the order of their week, so the walk ends with the week that holds the `limit`-th match; that week is read
   * whole and ordered by the key. The places of a short word have no order: all of its matches are sorted.
   */
  private indexed(
    limit: number,
    bound: KeyBound & { readonly notBefore?: string } = { sql: "", parameters: [] },
    direction: Direction = "desc",
  ): Match[] {
    const down = direction === "desc";
    const { notBefore, notAfter } = bound;
    const inside = `${this.from} ${bound.sql} ${notBefore === undefined ? "" : "AND f.rowid >= ?"} ${notAfter === undefined ? "" : "AND f.rowid <= ?"}`;
    const parameters = [
      ...this.parameters,
      ...bound.parameters,
      ...(notBefore === undefined ? [] : [weekStart(notBefore)]),
      ...(notAfter === undefined ? [] : [weekEnd(notAfter)]),
    ];
    // The place of the last of the first `limit` matches, or of the last match when there are fewer.
    const last = `(SELECT ${down ? "MIN" : "MAX"}(place) FROM (SELECT f.rowid AS place ${inside}
      ORDER BY f.rowid ${direction} LIMIT ?))`;
    const cut = down
      ? `AND f.rowid >= ${last} >> ${PLACE_SEQ_BITS} << ${PLACE_SEQ_BITS}`
      : `AND f.rowid <= ${last} | ${SEQ_MASK}`;
    return this.db
      .prepare(
        `SELECT s.id, ${KEY} ${inside} ${this.ordered ? cut : ""}
         ORDER BY s.completed_at ${direction}, s.walk_seq ${direction} LIMIT ?`,
      )
      .all(...parameters, ...(this.ordered ? [...parameters, limit] : []), limit) as Match[];
  }

  /** The matches of U inside the bounds, by the substring predicate. */
  private scan(...bounds: ReadonlyArray<KeyBound | undefined>): Match[] {
    if (this.unsettled.length === 0) return [];
    return this.db
      .prepare(
        `SELECT s.id, ${KEY} FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         WHERE ${this.scanned.clauses.join(" AND ")} ${bounds.map((bound) => bound?.sql ?? "").join(" ")}`,
      )
      .all(
        idListJson(this.unsettled),
        ...this.scanned.parameters,
        ...bounds.flatMap((bound) => bound?.parameters ?? []),
      ) as Match[];
  }
}

/**
 * The one place that decides whether the index answers a search. Where it does not, a read that stops early tests the
 * text of each row in display order (`testedInOrder`), and one that needs every match reads them all (below).
 */
export function indexedTextMatches(db: DatabaseSync, query: SessionTextQuery): SessionTextMatches | undefined {
  return IndexedTextMatches.open(db, query);
}

/** The matches of a search that has to find every one of them: a total, or a place among them. */
export function sessionTextMatches(db: DatabaseSync, query: SessionTextQuery): SessionTextMatches {
  return indexedTextMatches(db, query) ?? new ScannedTextMatches(db, query);
}
