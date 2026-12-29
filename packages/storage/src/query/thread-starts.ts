import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import { rowsOf } from "../prepared-statements.js";
import { mergedInKeyOrder, type KeysetPlan } from "./keyset.js";
import { perTrackedProject, TRACKED_PROJECT_IDS_SQL } from "./single-candidate.js";
import { THREAD_SESSION_SQL, type ThreadSessionRow } from "./thread-reads.js";
import { LIVE_LINK_SQL } from "./validity.js";

/** The starts of threads, as the links alone tell them. */
export interface ThreadStarts {
  /** The Sessions that a live link is made to and that made none. */
  count: number;
  /** A member of every thread that `count` may have counted wrong. */
  doubted: string[];
}

/** Where a visible Session with a live link stands in the list of threads. */
export interface LinkedSessionKey {
  id: string;
  completed_at: string;
  walk_seq: number;
}

/** The live links a Session made and those made to it, by the end that is the Session's own. */
const MADE = { own: "session_id", other: "related_session_id", index: "idx_session_links_from_walk" } as const;
const RECEIVED = { own: "related_session_id", other: "session_id", index: "idx_session_links_to_walk" } as const;

type Side = typeof MADE | typeof RECEIVED;

const live = (alias: string) => `${alias}.relation = 'continues' AND ${LIVE_LINK_SQL(alias)}`;

const everyLinkSql = ({ own, index }: Side) =>
  `SELECT l.${own} AS id FROM ${throughIndex(index, "l")} WHERE ${live("l")}`;

/** The FROM and WHERE of one Session's links of a side. */
const linksOf = ({ own, index }: Side, id: string, alias = "l") =>
  `FROM ${throughIndex(index, alias)} WHERE ${alias}.${own} = ${id} AND ${live(alias)}`;

const hasLinkSql = (id: string) =>
  `(EXISTS (SELECT 1 ${linksOf(MADE, id)}) OR EXISTS (SELECT 1 ${linksOf(RECEIVED, id)}))`;

/** The Session of every end of a live link, as `s`; `UNION` tells one of several links once. */
const endsSql = (union: "UNION" | "UNION ALL") =>
  `(${everyLinkSql(MADE)} ${union} ${everyLinkSql(RECEIVED)}) linked
  CROSS JOIN ${throughIndex("idx_sessions_id_project", "s")} ON s.id = linked.id`;

const ENDS_SQL = `WITH ends(place) AS MATERIALIZED (SELECT s.rowid FROM ${endsSql("UNION ALL")})`;

/** `idx_sessions_walk_place` holds every column this reads, where a Session's row is wide. */
const SESSION_PLACES = throughIndex("idx_sessions_walk_place", "s");
const LISTED_PLACE = throughIndex("idx_sessions_walk_place", "place");

/** Every Session a thread can be told by: where links are few, those that have one; else all, passed in one walk. */
const sessionsSql = (fewLinks: boolean) =>
  fewLinks
    ? `known(id, project_id, voided) AS MATERIALIZED (SELECT s.id, s.project_id, s.rowid IN (
        SELECT v.rowid FROM ${throughIndex("idx_sessions_project_voided_walk", "v")} WHERE v.voided_at IS NOT NULL)
      FROM ${endsSql("UNION")})`
    : `known(id, project_id, voided) AS NOT MATERIALIZED (
        SELECT s.id, s.project_id, s.voided_at IS NOT NULL FROM ${SESSION_PLACES})`;

/**
 * Two visible members show from the voided Session `voided.id`: two next to it, or one with another next to it, none of
 * them `strange`. The links between such Sessions are followed: each made one at most, to a tracked Session.
 */
const SHOWS_TWO_SQL = (() => {
  const next = (id: string, alias: string, condition: (other: string) => string = () => "") =>
    [MADE, RECEIVED]
      .map((side) => {
        const other = `${alias}.${side.other}`;
        return `SELECT 1 ${linksOf(side, id, alias)} AND ${other} NOT IN strange${condition(other)}`;
      })
      .join(" UNION ALL ");
  const further = (other: string) => ` AND EXISTS (${next(other, "far")})`;
  return `(voided.id NOT IN forked AND ((SELECT COUNT(*) FROM (${next("voided.id", "near")} LIMIT 2)) = 2
    OR EXISTS (${next("voided.id", "near", further)})))`;
})();

/**
 * A thread without a voided member, a cycle, a second upstream or a link out of the scope has one start, made no link
 * and received one: the count is those Sessions. `doubted` names a member of each other thread, for its walk to settle:
 *
 *   - a Session of several links, whose further links are not followed: each Session it links to;
 *   - a cycle: going round it, some Session received a link before it made its own;
 *   - a link between the scope and the rest: its end in the scope;
 *   - a voided member, unless two visible ones show right next to it.
 */
function startsSql(scoped: boolean, fewLinks: boolean): string {
  const scope = scoped
    ? `scoped(id) AS MATERIALIZED (SELECT id FROM known WHERE project_id = (${TRACKED_PROJECT_IDS_SQL} AND p.id = ?)),`
    : "";
  const ends = scoped
    ? `SELECT scoped.id, (SELECT MIN(l.walk_seq) ${linksOf(MADE, "scoped.id")}) AS followed,
        (SELECT COUNT(*) ${linksOf(MADE, "scoped.id")}) AS made FROM scoped`
    : `SELECT l.session_id AS id, MIN(l.walk_seq) AS followed, COUNT(*) AS made
        FROM ${throughIndex(MADE.index, "l")} WHERE ${live("l")} GROUP BY l.session_id`;
  const startsAmong = (list: string) => `(SELECT COUNT(*) FROM ${list}
    WHERE EXISTS (SELECT 1 ${linksOf(RECEIVED, `${list}.id`)}) AND NOT EXISTS (SELECT 1 ${linksOf(MADE, `${list}.id`)}))`;
  // Both indexes hold their Sessions in order, so the whole history is one merge of two walks.
  const starts = scoped
    ? startsAmong("scoped")
    : `(SELECT COUNT(*) FROM (${everyLinkSql(RECEIVED)} EXCEPT ${everyLinkSql(MADE)} ORDER BY 1)) - ${startsAmong("untracked")}`;
  const crossing = (side: Side) =>
    scoped
      ? `SELECT scoped.id FROM scoped CROSS JOIN ${throughIndex(side.index, "l")}
          ON l.${side.own} = scoped.id AND ${live("l")} WHERE l.${side.other} NOT IN scoped`
      : `SELECT l.${side.other} FROM untracked CROSS JOIN ${throughIndex(side.index, "l")}
          ON l.${side.own} = untracked.id AND ${live("l")}`;
  return `WITH ${sessionsSql(fewLinks)}, ${scope}
  untracked(id) AS MATERIALIZED (SELECT id FROM known
    WHERE EXISTS (SELECT 1 FROM projects WHERE status <> 'tracked') AND project_id NOT IN (${TRACKED_PROJECT_IDS_SQL})),
  hidden(id) AS MATERIALIZED (SELECT id FROM known WHERE voided),
  odd(id, forked) AS MATERIALIZED (SELECT ends.id, ends.made > 1 FROM (${ends}) ends
    WHERE ends.made > 1 OR EXISTS (SELECT 1 ${linksOf(RECEIVED, "ends.id")} AND l.walk_seq < ends.followed)),
  forked(id) AS MATERIALIZED (SELECT id FROM odd WHERE forked),
  strange(id) AS MATERIALIZED (SELECT id FROM hidden UNION ALL SELECT id FROM untracked UNION ALL SELECT id FROM forked),
  doubted(id) AS (
    SELECT id FROM odd
    UNION SELECT l.related_session_id FROM forked CROSS JOIN ${throughIndex(MADE.index, "l")} ON l.session_id = forked.id AND ${live("l")}
    UNION ${crossing(MADE)}
    UNION ${crossing(RECEIVED)}
    UNION SELECT voided.id FROM hidden voided
      WHERE ${scoped ? "voided.id IN scoped AND " : ""}${hasLinkSql("voided.id")} AND NOT ${SHOWS_TWO_SQL})
  SELECT ${starts} AS count, (SELECT json_group_array(id) FROM doubted) AS doubted`;
}

/** Of the whole history, or of the Sessions of one project. */
export function readThreadStarts(db: DatabaseSync, fewLinks: boolean, projectId?: string): ThreadStarts {
  const { count, doubted } = db
    .prepare(startsSql(projectId !== undefined, fewLinks))
    .get(...(projectId === undefined ? [] : [projectId])) as { count: number; doubted: string };
  return { count, doubted: JSON.parse(doubted) as string[] };
}

/** Up to this many live links, a read starts from the Sessions at their ends; above it, it walks the Sessions. */
const FEW_LINKS = 8_192;

export function hasFewLinks(db: DatabaseSync): boolean {
  const { links } = db
    .prepare(`SELECT COUNT(*) AS links FROM (${everyLinkSql(MADE)} LIMIT ${FEW_LINKS + 1})`)
    .get() as { links: number };
  return links <= FEW_LINKS;
}

/**
 * The visible Sessions with a live link, newest first after `plan.from`. Where links are few, a walk in order could pass
 * the whole history between two of them; where they are many it soon meets the next one.
 */
export function linkedSessionsByCompleted(
  db: DatabaseSync,
  plan: KeysetPlan,
  fewLinks: boolean,
  projectId?: string,
): Generator<LinkedSessionKey, void, undefined> {
  const given = projectId === undefined ? [] : [projectId];
  const index = "idx_sessions_project_voided_completed";
  if (fewLinks) {
    // The ids are looked up outside the sort, for the rows that are taken.
    const sql = `${ENDS_SQL} SELECT place.id, s.completed_at, s.walk_seq FROM (
        SELECT s.completed_at, s.walk_seq FROM ${perTrackedProject(index, "s", given.length > 0)}
        WHERE s.voided_at IS NULL AND s.rowid IN ends ${plan.whereSql} ${plan.orderBySql} LIMIT -1
      ) s CROSS JOIN ${LISTED_PLACE} ON place.walk_seq = s.walk_seq`;
    return rowsOf<LinkedSessionKey>(db, sql, [...given, ...plan.whereParameters]);
  }
  const projects = db.prepare(`${TRACKED_PROJECT_IDS_SQL}${given.length > 0 ? " AND p.id = ?" : ""}`).all(...given);
  const sql = `SELECT place.id, s.completed_at, s.walk_seq FROM ${throughIndex(index, "s")} CROSS JOIN ${LISTED_PLACE} ON place.walk_seq = s.walk_seq
    WHERE s.project_id = ? AND s.voided_at IS NULL ${plan.whereSql} AND ${hasLinkSql("place.id")} ${plan.orderBySql}`;
  return mergedInKeyOrder(
    (projects as Array<{ id: string }>).map(({ id }) =>
      rowsOf<LinkedSessionKey>(db, sql, [id, ...plan.whereParameters]),
    ),
    (a, b) => (a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1),
  );
}

/** Every Session with a live link, in the order of the ids. */
export function linkedSessions(db: DatabaseSync): IterableIterator<ThreadSessionRow> {
  return db
    .prepare(
      `SELECT ${THREAD_SESSION_SQL}
       FROM (${everyLinkSql(MADE)} UNION ${everyLinkSql(RECEIVED)} ORDER BY 1) linked
       CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = linked.id`,
    )
    .iterate() as IterableIterator<ThreadSessionRow>;
}
