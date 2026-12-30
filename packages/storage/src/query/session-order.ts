import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { throughIndex, type NamedReadIndex } from "../database-schema.js";
import { prepared, rowsOf } from "../prepared-statements.js";
import { keyBoundsSql, type KeyRange } from "./keyset.js";
import { SESSIONS_BY_COMPLETED } from "./keyset-specs.js";
import { OPEN_ITEMS_KEY_SQL } from "./open-items.js";
import { leadingProjects } from "./single-candidate.js";

/** What names the rows of a Sessions list by equality: the leading columns of an index, never a test on a row. */
export interface SessionKeys {
  /** One project (null names none, so the list is empty), or the tracked projects, or every project. */
  readonly projects: { readonly id: string | null } | "tracked" | "all";
  readonly voided: "exclude" | "only" | "include";
  /** The stored spellings of one Agent client. */
  readonly agentClients?: readonly string[];
  /** Only those with an open next step: `open_sessions` holds them, live ones only, and does not know the Agent. */
  readonly openItems?: "only";
}

export interface SessionOrderRequest {
  readonly direction?: "asc" | "desc";
  readonly completed?: KeyRange;
  /** The key `(completed_at, walk_seq)` the rows come after, in the read's direction. */
  readonly after?: readonly [string, number];
  /** How many keys the order hands over at most. */
  readonly limit?: number;
  readonly offset?: number;
}

/** Whether a Session is live, as `idx_sessions_agent_client_project` stores it: 1 or 0, an equality either way. */
export const SESSION_LIVE_KEY_SQL = "(s.voided_at IS NULL)";

interface Partition {
  readonly index: NamedReadIndex;
  /** What splits a project besides its id, when the filter names an Agent: each stored name, live or voided. */
  readonly list?: ReadonlyArray<readonly [string, number]>;
  /** The seek of one partition: `project` and `part` are the SQL of its values. */
  seek(project: string, agent: string, live: string): string;
}

function partitionOf(keys: SessionKeys): Partition {
  if (keys.openItems)
    return {
      index: "idx_open_sessions_order",
      seek: (project) => `${OPEN_ITEMS_KEY_SQL("s")} AND s.project_id = ${project}`,
    };
  if (keys.agentClients) {
    const lives = keys.voided === "include" ? [1, 0] : [keys.voided === "exclude" ? 1 : 0];
    return {
      index: "idx_sessions_agent_client_project",
      list: [...new Set(keys.agentClients)].flatMap((name) => lives.map((live) => [name, live] as const)),
      seek: (project, agent, live) =>
        `s.agent_client = ${agent} AND s.project_id = ${project} AND ${SESSION_LIVE_KEY_SQL} = ${live}`,
    };
  }
  switch (keys.voided) {
    case "exclude":
      return {
        index: "idx_sessions_project_voided_completed",
        seek: (project) => `s.project_id = ${project} AND s.voided_at IS NULL`,
      };
    case "only":
      return {
        index: "idx_sessions_project_voided_only",
        seek: (project) => `s.project_id = ${project} AND s.voided_at IS NOT NULL`,
      };
    case "include":
      return { index: "idx_sessions_project_completed_walk", seek: (project) => `s.project_id = ${project}` };
  }
}

/**
 * The Sessions `keys` names, in display order `(completed_at, walk_seq)`, as a FROM clause (alias `s`) that yields them
 * one at a time: a statement adds the tests its other filters need, and no ORDER BY.
 *
 * Each partition (a project, and with an Agent also a stored name and live or voided) is one range of one index, in
 * that order. One project's list without an Agent is one partition: the range itself. Otherwise the partitions are
 * merged with a priority queue (k-way merge): a recursive table whose ORDER BY makes SQLite's queue yield the smallest
 * key next, each key it yields putting back the next of its partition by one seek. For P partitions, S keys handed over
 * and an offset d: O(P + S + d) seeks, in one statement; a row of a project out of scope, a voided row, another Agent's
 * row and a row past the last one taken are never read.
 *
 * The step takes only the range's far end: the key before it is the near bound, and a second condition on that side
 * would let SQLite bound the seek by either. It seeks in two parts, the rows at that key's time and the rows beyond it,
 * because SQLite bounds a seek by the first column alone of a row value taken from another table: a step would pass over
 * every row sharing its time.
 */
export function sessionsInOrder(
  keys: SessionKeys,
  request: SessionOrderRequest = {},
): { from: string; parameters: SQLInputValue[] } {
  const direction = request.direction ?? "desc";
  const [completedAt, walkSeq] = SESSIONS_BY_COMPLETED.columns;
  const columns = [
    { ...completedAt!, direction },
    { ...walkSeq!, direction },
  ] as const;
  const near = keyBoundsSql([columns[0], columns[1]], request.completed, request.after);
  const { from, before } = request.completed ?? {};
  const far = keyBoundsSql([columns[0], columns[1]], direction === "desc" ? { from } : { before }, undefined);
  const order = direction.toUpperCase();
  const cut = [request.limit ?? -1, request.offset ?? 0];
  const partition = partitionOf(keys);
  const rows = throughIndex(partition.index, "s");
  const joined = `CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = walk.walk_seq`;

  if (typeof keys.projects === "object" && partition.list === undefined) {
    return {
      from: `(SELECT s.walk_seq FROM ${rows} WHERE ${partition.seek("?", "", "")} ${near.sql}
        ORDER BY s.completed_at ${order}, s.walk_seq ${order} LIMIT ? OFFSET ?) walk ${joined}`,
      parameters: [keys.projects.id, ...near.parameters, ...cut],
    };
  }

  const next = (seek: string, bounds: string) => `(SELECT s.walk_seq FROM ${rows} WHERE ${seek} ${bounds}
    ORDER BY s.completed_at ${order}, s.walk_seq ${order} LIMIT 1)`;
  const beyond = direction === "desc" ? "<" : ">";
  const head = throughIndex("ux_sessions_walk_seq", "head");
  const given = typeof keys.projects === "object";
  const projects = given
    ? "json_each(json_array(?)) tracked"
    : leadingProjects(keys.projects as "tracked" | "all", false);
  // The partition's next key after the one before: at the same time first, then beyond it.
  const step = partition.seek("merged.project_id", "merged.agent_client", "merged.live");
  const following = `COALESCE(
    ${next(step, `${far.sql} AND s.completed_at = merged.completed_at AND s.walk_seq ${beyond} merged.walk_seq`)},
    ${next(step, `${far.sql} AND s.completed_at ${beyond} merged.completed_at`)})`;
  const part = partition.list === undefined ? "" : "CROSS JOIN json_each(?) part";
  return {
    from: `(WITH RECURSIVE merged(project_id, agent_client, live, completed_at, walk_seq) AS (
        SELECT head.project_id, head.agent_client, head.voided_at IS NULL, head.completed_at, head.walk_seq
        FROM ${projects} ${part}
        CROSS JOIN ${head}
          ON head.walk_seq = ${next(partition.seek("tracked.value", "part.value ->> 0", "part.value ->> 1"), near.sql)}
        UNION ALL
        SELECT head.project_id, head.agent_client, head.voided_at IS NULL, head.completed_at, head.walk_seq
        FROM merged
        CROSS JOIN ${head} ON head.walk_seq = ${following}
        ORDER BY 4 ${order}, 5 ${order} LIMIT ? OFFSET ?)
      SELECT walk_seq FROM merged) walk ${joined}`,
    parameters: [
      ...(given ? [(keys.projects as { id: string | null }).id] : []),
      ...(partition.list === undefined ? [] : [JSON.stringify(partition.list)]),
      ...near.parameters,
      ...far.parameters,
      ...far.parameters,
      ...cut,
    ],
  };
}

/** A row's place in display order. */
export interface SessionKey {
  readonly completed_at: string;
  readonly walk_seq: number;
}

/** Newest first: `completed_at` as SQLite compares it (the stored texts are ASCII), then `walk_seq`. */
export function newerFirst(left: SessionKey, right: SessionKey): number {
  if (left.completed_at !== right.completed_at) return left.completed_at < right.completed_at ? 1 : -1;
  return right.walk_seq - left.walk_seq;
}

/** The keys of one seek's JSON text, newest first (the aggregate keeps no order of its own). */
function keysOf(text: string): SessionKey[] {
  return (JSON.parse(text) as Array<[string, number]>)
    .map(([completed_at, walk_seq]) => ({ completed_at, walk_seq }))
    .sort(newerFirst);
}

/** The most keys one read of a partition asks for, so a read through a long history holds no more than these at once. */
const LARGEST_BATCH = 1_024;

/** Above every stored time: the start of a partition that nothing bounds. */
const AFTER_EVERY_TIME = "\u{10ffff}";

/** A partition of a tested read: what names it, the key it is read up to, and the keys read and not yet placed. */
interface Cursor {
  readonly values: ReadonlyArray<string | number>;
  last: SessionKey;
  more: boolean;
  /** How many keys its last read asked for; 0 before the first. */
  batch: number;
  held: SessionKey[];
}

export interface TestedRequest {
  readonly completed?: KeyRange;
  /** The key `(completed_at, walk_seq)` the rows come after. */
  readonly after?: readonly [string, number];
  /** The columns of a row (alias `s`), which include its key. */
  readonly columns: string;
  /** The conditions on a row (alias `s`), and their parameters. */
  readonly tests: { readonly sql: string; readonly parameters: readonly SQLInputValue[] };
  /** How many keys the first read of a lone partition asks for: what the page needs when every row passes. */
  readonly first: number;
  /** How many rows are examined at most (S). */
  readonly examine: number;
  /** The projects of `keys` (`projectIdsOf`), read in the same snapshot. */
  readonly projects: readonly string[];
}

/** The projects the rows `keys` names may be of. */
export function projectIdsOf(db: DatabaseSync, { projects }: SessionKeys): string[] {
  if (typeof projects === "object") return projects.id === null ? [] : [projects.id];
  const found = db.prepare(`SELECT tracked.value AS id FROM ${leadingProjects(projects, false)}`).all() as Array<{
    id: string;
  }>;
  return found.map((row) => row.id);
}

/**
 * The rows that pass `tests` among the first `examine` Sessions `keys` names, newest first. The partitions are merged in
 * batches (k-way block merge): every key not older than the oldest one read of any unfinished partition (the frontier)
 * has its final place, and one statement tests those rows in that order, only as far as the caller reads. A partition is
 * read again when at most half of its last batch is left, and then for twice as many (doubling). The first round takes
 * two keys of each of several partitions, so an empty one costs the same whatever their number, and the keys of a round
 * are read in one statement for each batch size. O(P + S) keys are read; where one partition holds them all, or they
 * spread evenly, that is O(log S) rounds. One partition is a plain range read.
 *
 * A merge key by key (`sessionsInOrder`) costs about 70 VM steps a key before its row is read, more than a batch: it
 * suits a caller that stops after the rows it returns, which a test of each row does not let it do.
 */
export function testedInOrder<Row extends SessionKey>(
  db: DatabaseSync,
  keys: SessionKeys,
  { completed, after, columns, tests, first, examine, projects }: TestedRequest,
): { rows: Generator<Row, void, undefined>; goesOnAfter(): SessionKey | undefined } {
  const partition = partitionOf(keys);
  const [completedAt, walkSeq] = SESSIONS_BY_COMPLETED.columns;
  const far = keyBoundsSql([completedAt!, walkSeq!], { from: completed?.from }, undefined);
  // The nearer of the cursor and the range's end, which excludes every row at that time.
  const before = completed?.before === undefined ? undefined : String(completed.before);
  const start: SessionKey =
    after && (before === undefined || after[0] < before)
      ? { completed_at: after[0], walk_seq: after[1] }
      : { completed_at: before ?? AFTER_EVERY_TIME, walk_seq: before === undefined ? 0 : -1 };
  // As in `sessionsInOrder`, the keys at the partition's last time and the older ones are two seeks. Each partition's
  // keys come as one JSON text, so they are read from the index alone: a row is read only when it is tested.
  const seek = (bound: string) => `(SELECT json_group_array(json_array(completed_at, walk_seq)) FROM (
    SELECT s.completed_at, s.walk_seq FROM ${throughIndex(partition.index, "s")}
    WHERE ${partition.seek("part.value ->> 0", "part.value ->> 1", "part.value ->> 2")} ${far.sql} AND ${bound}
    ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?))`;
  const keysSql = `SELECT part.key AS part, ${seek("s.completed_at = part.value ->> 3 AND s.walk_seq < part.value ->> 4")} AS level,
      ${seek("s.completed_at < part.value ->> 3")} AS older
    FROM json_each(?) part`;
  const rowsSql = `SELECT ${columns} FROM json_each(?) part
    CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = part.value WHERE ${tests.sql}`;
  let rest: SessionKey | undefined;

  /** The next batch of each of `from`, held in order: one statement for each batch size. */
  function read(from: readonly Cursor[]): void {
    for (const count of new Set(from.map((each) => each.batch))) {
      const group = from.filter((each) => each.batch === count);
      const asked = group.map((each) => [...each.values, each.last.completed_at, each.last.walk_seq]);
      const bound = [...far.parameters, count];
      const found = prepared(db, keysSql).all(...bound, ...bound, JSON.stringify(asked)) as unknown as Array<{
        part: number;
        level: string;
        older: string;
      }>;
      for (const { part, level, older } of found) {
        const each = group[part]!;
        // Each seek hands over up to `count`, and every key at the time comes before every older one.
        const batch = [...keysOf(level), ...keysOf(older)].slice(0, count);
        each.more = batch.length === count;
        each.last = batch.at(-1) ?? each.last;
        each.held.push(...batch);
      }
    }
  }

  function* rows(): Generator<Row, void, undefined> {
    const partitions: Cursor[] = projects
      .flatMap((id) => partition.list?.map((part) => [id, ...part]) ?? [[id, "", ""]])
      .map((values) => ({ values, last: start, more: true, batch: 0, held: [] }));
    const opening = partitions.length > 1 ? 2 : first;
    let left = examine;
    while (left > 0) {
      const low = partitions.filter((each) => each.more && each.held.length * 2 <= each.batch);
      for (const each of low) each.batch = each.batch === 0 ? opening : Math.min(each.batch * 2, LARGEST_BATCH);
      read(low);
      const frontier = partitions
        .filter((each) => each.more)
        .map((each) => each.last)
        .sort(newerFirst)[0];
      const final: SessionKey[] = [];
      for (const each of partitions) {
        const older = frontier ? each.held.findIndex((key) => newerFirst(key, frontier) > 0) : -1;
        final.push(...each.held.splice(0, older < 0 ? each.held.length : older));
      }
      if (final.length === 0) return;
      const round = final.sort(newerFirst).slice(0, left);
      left -= round.length;
      yield* rowsOf<Row>(db, rowsSql, [JSON.stringify(round.map((key) => key.walk_seq)), ...tests.parameters]);
      if (left > 0) continue;
      let goesOn = final.length > round.length || partitions.some((each) => each.held.length > 0);
      // A partition that filled its last batch may hold no more: one key of each tells.
      const unread = goesOn ? [] : partitions.filter((each) => each.more);
      if (unread.length > 0) {
        for (const each of unread) each.batch = 1;
        read(unread);
        goesOn = unread.some((each) => each.held.length > 0);
      }
      if (goesOn) rest = round.at(-1);
    }
  }

  return { rows: rows(), goesOnAfter: () => rest };
}

/**
 * The newest `limit` rows that pass `tests`, however far back they are: `testedInOrder` with no bound on the rows
 * examined, stopping at the last row taken. For a list that tests each row and has no cursor to continue with.
 */
export function newestTested<Row extends SessionKey>(
  db: DatabaseSync,
  keys: SessionKeys,
  { limit, ...request }: Omit<TestedRequest, "after" | "first" | "examine" | "projects"> & { readonly limit: number },
): Row[] {
  const found: Row[] = [];
  const all = { ...request, first: limit, examine: Infinity, projects: projectIdsOf(db, keys) };
  for (const row of testedInOrder<Row>(db, keys, all).rows) {
    found.push(row);
    if (found.length === limit) break;
  }
  return found;
}
