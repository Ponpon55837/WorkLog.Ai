/*
 * The pending items related to a piece of work (#659), ranked over every pending item in scope from the `pending_text`
 * projection. With the lists of one read,
 *
 *   score(item) = 3 |terms in its text| + 0.5 |terms in its Session's title| + 0.25 |terms in its summary's start|
 *                 + the source weight of its Session + 10 |query paths its Session changed|          (each part >= 0)
 *   ranked = { score > 0 },  D = { shares an identifier with the work },  N = { names an issue a next step names }
 *   order  = (the first MAX_LEADING of N in display order, then D, then the rest), each by (score desc, display order)
 *   total  = | ranked u D u leading N |
 *
 * Counting merge of posting lists, then a selection of the first `limit`: an item whose text no list holds scores what
 * its Session scores, so it is counted by its Session's number of items and read only when it is among the first. Cost:
 * the postings of the words, paths and identifiers, one row per Session found, and the items walked in at most `limit` +
 * MAX_LEADING Sessions.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import {
  compareBinary,
  relatedPendingScore,
  sharesIdentifier,
  sourceWeights,
  type IssueSpan,
  type RelatedPendingFocus,
} from "./outstanding-item-relevance.js";
import {
  identifierText,
  NAMES_IDENTIFIER,
  PART,
  pathText,
  reversedPath,
  SESSION_SEQ_SHIFT,
} from "./projector/pending-text.js";
import { byIdList, idListJson } from "./query/single-candidate.js";

const MAX_LEADING = 3;
const LAST_CHARACTER = "\u{10ffff}";
const PART_MASK = 2 ** SESSION_SEQ_SHIFT - 1;
/** Phrases of one MATCH: FTS5 compares every phrase of an OR for each row it returns. */
const PHRASES_PER_MATCH = 64;
/** Above this many identifiers, the items that name any are read instead of one phrase per identifier. */
const IDENTIFIER_LOOKUPS = 1_000;

export interface RelatedPendingQuery extends RelatedPendingFocus {
  /** Undefined: every tracked project. */
  readonly projectIds: ReadonlySet<string>;
  readonly excludeSourceSessionId: string | undefined;
  readonly excludedIds: readonly string[];
  readonly identifiers: ReadonlySet<string>;
  readonly nextStepSpans: ReadonlyArray<readonly IssueSpan[]>;
  readonly limit: number;
}

export interface RelatedPendingAnswer {
  readonly items: ReadonlyArray<{ readonly id: string; readonly possiblyDone: boolean }>;
  readonly total: number;
}

interface SessionHits {
  title: number;
  summary: number;
  paths: number;
  source: number;
}

interface SessionRow {
  session_id: string;
  completed_at: string;
  items: number;
}

interface ItemHits {
  readonly session: number;
  terms: number;
  done: boolean;
  names: boolean;
}

const phrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** The rowids of one list, each once, as (Session, part). One row of two arrays: a row per posting costs ten times more. */
class Postings {
  private readonly matched;
  private readonly started;

  public constructor(private readonly db: DatabaseSync) {
    const pairs = `SELECT json_group_array(rowid >> ${SESSION_SEQ_SHIFT}) AS sessions,
      json_group_array(rowid & ${PART_MASK}) AS parts`;
    this.matched = db.prepare(`${pairs} FROM pending_text_fts WHERE pending_text_fts MATCH ?`);
    this.started = db.prepare(
      `${pairs} FROM (SELECT DISTINCT doc AS rowid FROM pending_text_terms WHERE term >= ? AND term <= ?)`,
    );
  }

  private static *pairs(row: unknown): Generator<readonly [number, number]> {
    const { sessions, parts } = row as { sessions: string; parts: string };
    const at = JSON.parse(parts) as number[];
    const seqs = JSON.parse(sessions) as number[];
    for (let index = 0; index < at.length; index += 1) yield [seqs[index]!, at[index]!];
  }

  /** Where `text` stands: a phrase, or below three characters every trigram that starts with it. */
  public of(text: string): Iterable<readonly [number, number]> {
    return [...text].length >= 3
      ? Postings.pairs(this.matched.get(phrase(text)))
      : Postings.pairs(this.started.get(text, text + LAST_CHARACTER.repeat(2)));
  }

  /** Where any of `texts` (three characters or more each) stands, once per batch of phrases. */
  public *any(texts: readonly string[]): Generator<readonly [number, number]> {
    for (let from = 0; from < texts.length; from += PHRASES_PER_MATCH) {
      const batch = texts.slice(from, from + PHRASES_PER_MATCH);
      yield* Postings.pairs(this.matched.get(batch.map(phrase).join(" OR ")));
    }
  }
}

/**
 * The Sessions that changed a file `query` names: one stored path p with p = q, p starting with `q/`, p ending with
 * `/q`, or q ending with `/p`, i.e. p one of q's proper tails. "0" is the character after "/", so each start is a range.
 */
const PATH_SESSIONS_SQL = `SELECT DISTINCT s.session_seq AS seq FROM (
    SELECT p.path_id FROM json_each(?) tails
      CROSS JOIN ${throughIndex("sqlite_autoindex_pending_paths_1", "p")} ON p.path = tails.value
    UNION ALL
    SELECT p.path_id FROM ${throughIndex("sqlite_autoindex_pending_paths_1", "p")} WHERE p.path >= ? AND p.path < ?
    UNION ALL
    SELECT p.path_id FROM ${throughIndex("sqlite_autoindex_pending_paths_2", "p")} WHERE p.reversed >= ? AND p.reversed < ?
  ) named CROSS JOIN pending_path_sessions s ON s.path_id = named.path_id`;

function sessionsWithPath(db: DatabaseSync, query: string): number[] {
  const path = pathText(query);
  const reversed = reversedPath(path);
  const tails = [path];
  for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1))
    tails.push(path.slice(slash + 1));
  const rows = db
    .prepare(PATH_SESSIONS_SQL)
    .all(JSON.stringify(tails), `${path}/`, `${path}0`, `${reversed}/`, `${reversed}0`) as Array<{ seq: number }>;
  return rows.map(({ seq }) => seq);
}

/** The issue numbers spans name, or undefined past what is looked up one by one. */
function issuesOf(spans: readonly IssueSpan[]): Set<string> {
  const issues = new Set<string>();
  for (const [first, last] of spans) for (let issue = first; issue <= last; issue += 1) issues.add(`#${issue}`);
  return issues;
}

/** Items of one Session with one place in the order but for their position: at least one each. */
interface Group {
  readonly session: number;
  readonly rank: number;
  readonly score: number;
  has(item: number): boolean;
}

function* groupsOf(
  items: ReadonlyArray<readonly [number, ItemHits]>,
  place: (hits: ItemHits) => { rank: number; score: number },
): Generator<Group> {
  const groups = new Map<string, Group & { members: Set<number> }>();
  for (const [seq, hits] of items) {
    const { rank, score } = place(hits);
    const key = `${hits.session}:${rank}:${score}`;
    const group = groups.get(key);
    if (group) group.members.add(seq);
    else {
      const members = new Set([seq]);
      groups.set(key, { session: hits.session, rank, score, members, has: (item) => members.has(item) });
    }
  }
  yield* groups.values();
}

class GroupReader {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly sessions: ReadonlyMap<number, SessionRow>,
  ) {}

  /** The first `limit` items: they lie in the first `limit` groups, each read by position up to what is missing. */
  public first(limit: number, groups: readonly Group[]): Array<{ id: string; seq: number }> {
    const found: Array<{ id: string; seq: number }> = [];
    const walk = this.db.prepare(
      `SELECT i.id, i.walk_seq AS seq FROM ${throughIndex("idx_outstanding_items_session", "i")}
       WHERE i.source_session_id = ? AND i.status = 'pending' ORDER BY i.position, i.id`,
    );
    for (const group of this.leading(limit, groups)) {
      const rows = walk.iterate(this.sessions.get(group.session)!.session_id) as Iterable<{ id: string; seq: number }>;
      for (const row of rows) {
        if (!group.has(row.seq)) continue;
        found.push(row);
        if (found.length === limit) return found;
      }
    }
    return found;
  }

  /** The first `limit` groups in order, kept in a list of that length: O(groups * limit). */
  private leading(limit: number, groups: readonly Group[]): Group[] {
    const best: Group[] = [];
    for (const group of groups) {
      if (best.length === limit && this.compare(group, best[limit - 1]!) >= 0) continue;
      let at = best.length;
      while (at > 0 && this.compare(group, best[at - 1]!) < 0) at -= 1;
      best.splice(at, 0, group);
      if (best.length > limit) best.pop();
    }
    return best;
  }

  private compare(a: Group, b: Group): number {
    const left = this.sessions.get(a.session)!;
    const right = this.sessions.get(b.session)!;
    return (
      a.rank - b.rank ||
      b.score - a.score ||
      compareBinary(right.completed_at, left.completed_at) ||
      compareBinary(right.session_id, left.session_id)
    );
  }
}

/** Those of `found` in scope. One row of columns as arrays, as in `Postings`: common words find most Sessions. */
function sessionsInScope(
  db: DatabaseSync,
  found: ReadonlySet<number>,
  { projectIds, excludeSourceSessionId }: RelatedPendingQuery,
): Map<number, SessionRow> {
  const row = db
    .prepare(
      `SELECT json_group_array(p.session_seq) AS seqs, json_group_array(p.session_id) AS ids,
         json_group_array(p.completed_at) AS times, json_group_array(p.items) AS items
       FROM json_each(?) found CROSS JOIN pending_sessions p ON p.session_seq = found.value
       WHERE p.project_id IN (SELECT value FROM json_each(?)) AND p.session_id <> ?`,
    )
    .get(JSON.stringify([...found]), JSON.stringify([...projectIds]), excludeSourceSessionId ?? "") as {
    [column in "seqs" | "ids" | "times" | "items"]: string;
  };
  const ids = JSON.parse(row.ids) as string[];
  const times = JSON.parse(row.times) as string[];
  const items = JSON.parse(row.items) as number[];
  return new Map(
    (JSON.parse(row.seqs) as number[]).map((seq, at) => [
      seq,
      { session_id: ids[at]!, completed_at: times[at]!, items: items[at]! },
    ]),
  );
}

export function relatedPendingItems(db: DatabaseSync, query: RelatedPendingQuery): RelatedPendingAnswer {
  const postings = new Postings(db);
  const sessions = new Map<number, SessionHits>();
  const items = new Map<number, ItemHits>();
  const sessionHits = (seq: number): SessionHits => {
    let hits = sessions.get(seq);
    if (!hits) sessions.set(seq, (hits = { title: 0, summary: 0, paths: 0, source: 0 }));
    return hits;
  };
  const itemHits = (seq: number, session: number): ItemHits => {
    let hits = items.get(seq);
    if (!hits) items.set(seq, (hits = { session, terms: 0, done: false, names: false }));
    return hits;
  };

  for (const term of query.terms) {
    for (const [session, part] of postings.of(term)) {
      if (part >= PART.item) itemHits(part - PART.item, session).terms += 1;
      else if (part === PART.title) sessionHits(session).title += 1;
      else if (part === PART.summary) sessionHits(session).summary += 1;
    }
  }
  for (const path of query.paths) for (const session of sessionsWithPath(db, path)) sessionHits(session).paths += 1;

  const naming = (identifiers: ReadonlySet<string>, mark: (hits: ItemHits) => void): void => {
    if (identifiers.size === 0) return;
    if (identifiers.size <= IDENTIFIER_LOOKUPS) {
      for (const [session, part] of postings.any([...identifiers].map(identifierText)))
        mark(itemHits(part - PART.item, session));
      return;
    }
    const all = new Map([...postings.of(NAMES_IDENTIFIER)].map(([session, part]) => [part - PART.item, session]));
    const texts = db
      .prepare(
        `SELECT i.walk_seq AS seq, i.text FROM json_each(?) ids
         CROSS JOIN ${throughIndex("ux_outstanding_items_walk_seq", "i")} ON i.walk_seq = ids.value`,
      )
      .iterate(JSON.stringify([...all.keys()])) as Iterable<{ seq: number; text: string }>;
    for (const { seq, text } of texts) if (sharesIdentifier(text, identifiers)) mark(itemHits(seq, all.get(seq)!));
  };
  naming(query.identifiers, (hits) => (hits.done = true));
  naming(issuesOf(query.nextStepSpans.flat()), (hits) => (hits.names = true));

  if (query.sources.length > 0) {
    const weights = sourceWeights(query.sources);
    const rows = db
      .prepare(
        `SELECT s.id, s.walk_seq AS seq FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .all(idListJson(query.sources)) as Array<{ id: string; seq: number }>;
    for (const { id, seq } of rows) sessionHits(seq).source = weights.get(id)!;
  }

  // What is out of scope leaves before anything is counted or chosen.
  const found = new Set(sessions.keys());
  for (const { session } of items.values()) found.add(session);
  const inScope = sessionsInScope(db, found, query);
  const excluded = new Set<number>();
  if (query.excludedIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT p.item_seq, p.session_seq FROM json_each(?) ids CROSS JOIN pending_items p ON p.item_id = ids.value`,
      )
      .all(idListJson(query.excludedIds)) as Array<{ item_seq: number; session_seq: number }>;
    for (const { item_seq, session_seq } of rows) {
      excluded.add(item_seq);
      const session = inScope.get(session_seq);
      if (session) session.items -= 1;
    }
  }
  for (const [seq, { session }] of items) if (excluded.has(seq) || !inScope.has(session)) items.delete(seq);

  const scoreOf = (session: number, terms: number) => relatedPendingScore(terms, sessions.get(session));
  const reader = new GroupReader(db, inScope);
  const isLeading = new Set<number>();
  const chosen = reader.first(MAX_LEADING, [
    ...groupsOf(
      [...items].filter(([, hits]) => hits.names),
      () => ({ rank: 0, score: 0 }),
    ),
  ]);
  for (const { seq } of chosen) isLeading.add(seq);

  // Every item a list holds is known by itself; the others of a Session that scores are one group.
  let total = 0;
  const alone = new Map<number, number>();
  const known: Array<[number, ItemHits]> = [];
  for (const [seq, hits] of items) {
    const { session, terms, done } = hits;
    if (!isLeading.has(seq) && !done && terms === 0) continue;
    alone.set(session, (alone.get(session) ?? 0) + 1);
    total += 1;
    if (!isLeading.has(seq)) known.push([seq, hits]);
  }
  const groups = [
    ...groupsOf(known, ({ session, terms, done }) => ({ rank: done ? 0 : 1, score: scoreOf(session, terms) })),
  ];
  for (const seq of sessions.keys()) {
    const others = (inScope.get(seq)?.items ?? 0) - (alone.get(seq) ?? 0);
    if (others <= 0) continue;
    total += others;
    const isKnown = (item: number) => {
      const hits = items.get(item);
      return hits !== undefined && (hits.done || hits.terms > 0 || isLeading.has(item));
    };
    groups.push({
      session: seq,
      rank: 1,
      score: scoreOf(seq, 0),
      has: (item) => !isKnown(item) && !excluded.has(item),
    });
  }
  if (chosen.length < query.limit) chosen.push(...reader.first(query.limit - chosen.length, groups));
  return {
    items: chosen.slice(0, query.limit).map(({ id, seq }) => ({ id, possiblyDone: items.get(seq)?.done === true })),
    total,
  };
}
