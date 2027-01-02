/*
 * What a text search of Sessions answers, whichever way they are found, and the way that reads each Session's text. The
 * other way, and the choice between the two, is `session-text-search.ts`. Both answer the same Sessions in display order:
 * (completed_at, walk_seq), newest first.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { PageInfo } from "@work-intelligence/core";
import type { SessionKeyRow } from "./query/keyset-specs.js";
import { withWords, type SearchedText, type SessionConditions } from "./session-text-predicate.js";

/** A place in the list as `keyBoundsSql` writes it, and the completion time no match inside it is newer than. */
export interface KeyBound {
  readonly sql: string;
  readonly parameters: readonly SQLInputValue[];
  readonly notAfter?: string;
}

export interface SessionPlace {
  readonly position: number;
  readonly total: number;
  readonly previous_id: string | null;
  readonly next_id: string | null;
}

export interface SessionTextMatches {
  /** How many Sessions match. */
  count(): number;
  /** The ids of one page; `pageOf` says which, from the number of matches. */
  page(pageOf: (total: number) => PageInfo): { readonly pageInfo: PageInfo; readonly ids: string[] };
  /** The ids of the newest `limit` matches inside `bound`. */
  first(limit: number, bound?: KeyBound): string[];
  /** Where the Session of this key stands among the matches, or undefined when it is none of them. */
  place(session: SessionKeyRow): SessionPlace | undefined;
}

/** The Sessions the text index may hold wrongly or not at all, or undefined where the index cannot be read. */
export type TextIndexState = () => readonly string[] | undefined;

/** A list with words to search, said once for both ways of finding them. */
export interface SessionTextQuery {
  readonly words: readonly string[];
  /** A source of every Session the filter may keep (alias `s`), in any order. */
  readonly source: string;
  /** The source already names a few Sessions, so their text is read rather than looked up. */
  readonly sourceIsNarrow: boolean;
  readonly completed: { readonly from?: string; readonly before?: string };
  readonly searched: SearchedText;
  /** The list's filter besides the words. */
  readonly filter: SessionConditions;
  readonly unsettled: TextIndexState;
}

export const pageSlice = (ids: readonly string[], { page, pageSize }: PageInfo): string[] =>
  ids.slice((page - 1) * pageSize, page * pageSize);

/** Every Session of the source is tested, and with words the text of those the filter leaves is compared. */
export class ScannedTextMatches implements SessionTextMatches {
  private readonly from: string;
  private readonly parameters: SessionConditions["parameters"];

  public constructor(
    private readonly db: DatabaseSync,
    query: SessionTextQuery,
  ) {
    const { clauses, parameters } = withWords(query.filter, query.words, query.searched);
    this.from = `FROM ${query.source} WHERE ${clauses.join(" AND ") || "1"}`;
    this.parameters = parameters;
  }

  public count(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS count ${this.from}`).get(...this.parameters) as { count: number })
      .count;
  }

  public page(pageOf: (total: number) => PageInfo): { pageInfo: PageInfo; ids: string[] } {
    // Only ids are listed, so a match costs its id and nothing more, and the text is read once for the total and page.
    const ids = this.ids("", []);
    const pageInfo = pageOf(ids.length);
    return { pageInfo, ids: pageSlice(ids, pageInfo) };
  }

  public first(limit: number, bound?: KeyBound): string[] {
    return this.ids(bound?.sql ?? "", [...(bound?.parameters ?? []), limit], "LIMIT ?");
  }

  public place({ walk_seq }: SessionKeyRow): SessionPlace | undefined {
    return this.db
      .prepare(
        `SELECT position, total, previous_id, next_id
         FROM (SELECT s.walk_seq AS walk_seq, row_number() OVER ordered AS position, count(*) OVER () AS total,
                      lag(s.id) OVER ordered AS previous_id, lead(s.id) OVER ordered AS next_id
               ${this.from}
               WINDOW ordered AS (ORDER BY s.completed_at DESC, s.walk_seq DESC))
         WHERE walk_seq = ?`,
      )
      .get(...this.parameters, walk_seq) as SessionPlace | undefined;
  }

  private ids(bound: string, parameters: readonly SQLInputValue[], limit = ""): string[] {
    const rows = this.db
      .prepare(`SELECT s.id ${this.from} ${bound} ORDER BY s.completed_at DESC, s.walk_seq DESC ${limit}`)
      .all(...this.parameters, ...parameters) as Array<{ id: string }>;
    return rows.map(({ id }) => id);
  }
}
