import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  type Completeness,
  type Page,
  type ThreadFold,
  type ThreadListResult,
  type ThreadMember,
  type ThreadOwedPageResult,
  type ThreadOwedThing,
  type ThreadResult,
  type ThreadRow,
  type ThreadSegmentPageResult,
  type ThreadSummary,
  type ThreadWorkspace,
} from "@work-intelligence/core";
import type { CursorValue } from "./query/cursor-codec.js";
import {
  clampLimit,
  keyBoundsSql,
  keysetScope,
  mergedInKeyOrder,
  readKeysetCursor,
  resumeCursor,
  runKeysetRows,
  type KeysetFilter,
} from "./query/keyset.js";
import {
  THREAD_OWED_BY_MEMBER,
  THREAD_SEGMENT_BY_COMPLETED,
  THREADS_BY_LATEST,
  type SessionKeyRow,
  type ThreadKeyRow,
} from "./query/keyset-specs.js";
import {
  continuationReader,
  LINK_CANDIDATE_METER,
  METER_ONLY,
  readBounded,
  type LinkCandidate,
  type ReadMeter,
} from "./query/link-candidates.js";
import {
  readThreadMemberFacts,
  readThreadSession,
  readTrackedProjectIds,
  walkThreadSessions,
  type ThreadMemberFacts,
  type ThreadSessionRow,
} from "./query/thread-reads.js";
import { windowHit } from "./query/scan-window.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** A thread of at most 2k-1 members is shown whole; a longer one shows k-2 besides its first and latest. */
const THREAD_SHOWN_K = 12;

interface Node {
  id: string;
  walkSeq: number;
  title: string;
  completedAt: string;
  voided: boolean;
  projectId: string;
  projectName: string;
}

/** A Session's live `continues` links to Sessions of tracked projects, in `walk_seq` order: the first is followed. */
interface Upstream {
  followed: Node | undefined;
  others: Node[];
}

/** What was read of one thread. `complete` false: the meter ran out, so members may be missing. */
interface Explored {
  members: Map<string, Node>;
  /** Visible Sessions that continue a member, by member. */
  continuedBy: Map<string, number>;
  complete: boolean;
}

function newer(left: Node, right: Node): boolean {
  return left.completedAt === right.completedAt ? left.walkSeq > right.walkSeq : left.completedAt > right.completedAt;
}

function byTime(left: Node, right: Node): number {
  return newer(left, right) ? 1 : -1;
}

function nodeOfRow(row: ThreadSessionRow): Node {
  return {
    id: row.id,
    walkSeq: row.walk_seq,
    title: row.title,
    completedAt: row.completed_at,
    voided: row.voided_at !== null,
    projectId: row.project_id,
    projectName: row.project_name,
  };
}

function nodeOfLink(row: LinkCandidate): Node | undefined {
  if (row.project_status !== "tracked" || row.other_id === null) return undefined;
  return {
    id: row.other_id,
    walkSeq: row.other_walk_seq!,
    title: row.title!,
    completedAt: row.completed_at!,
    voided: row.voided_at !== null,
    projectId: row.project_id!,
    projectName: row.project_name!,
  };
}

/**
 * The walk of one request over `continues` links. Every link row it reads costs one from the request's meter; a link
 * set read whole is kept, so it is read and paid for once.
 */
class ThreadWalk {
  private readonly upstreams = new Map<string, Upstream>();
  private readonly downstreams = new Map<string, Node[]>();
  private readonly read: ReturnType<typeof continuationReader>;

  constructor(
    db: DatabaseSync,
    readonly meter: ReadMeter,
  ) {
    this.read = continuationReader(db);
  }

  /** The Sessions `id` continues. `whole` false: the meter cut the read, so `others` may lack some. */
  upstream(id: string): Upstream & { whole: boolean } {
    const known = this.upstreams.get(id);
    if (known) return { ...known, whole: true };
    const read = this.links("parents", id);
    const found: Upstream = { followed: read.nodes[0], others: read.nodes.slice(1) };
    if (read.whole) this.upstreams.set(id, found);
    return { ...found, whole: read.whole };
  }

  /** The Sessions that continue `id`, through any of their links. */
  continuations(id: string): { nodes: Node[]; whole: boolean } {
    const known = this.downstreams.get(id);
    if (known) return { nodes: known, whole: true };
    const read = this.links("children", id);
    if (read.whole) this.downstreams.set(id, read.nodes);
    return read;
  }

  /**
   * Where the walk of `node`'s thread begins: follow upstream until there is none, or a Session repeats. Any Session of a
   * cycle reaches all of it going down, so where the walk stops in one does not matter. `path` is what was passed,
   * `node` first.
   */
  start(node: Node): { start: Node | undefined; path: Node[] } {
    const path = [node];
    const passed = new Set([node.id]);
    for (let current = node; ;) {
      const { followed, whole } = this.upstream(current.id);
      if (!followed) return { start: whole ? current : undefined, path };
      if (passed.has(followed.id)) return { start: current, path };
      passed.add(followed.id);
      path.push(followed);
      current = followed;
    }
  }

  /**
   * The members of the thread of `node`: the Sessions that reach its start by following upstream. `stop` ends the walk
   * early on a member that answers the caller's question.
   */
  explore(node: Node, stop?: (member: Node) => boolean): Explored & { stopped: boolean } {
    const up = this.start(node);
    const members = new Map(up.path.map((member) => [member.id, member]));
    const continuedBy = new Map<string, number>();
    const result = (complete: boolean, stopped = false) => ({ members, continuedBy, complete, stopped });
    if (stop && up.path.some(stop)) return result(false, true);
    if (!up.start) return result(false);
    let complete = true;
    const queue = [up.start];
    const queued = new Set([up.start.id]);
    for (let index = 0; index < queue.length; index += 1) {
      const member = queue[index]!;
      const down = this.continuations(member.id);
      if (!down.whole) complete = false;
      continuedBy.set(member.id, down.nodes.filter((child) => !child.voided).length);
      for (const child of down.nodes) {
        if (queued.has(child.id)) continue;
        const upstream = this.upstream(child.id);
        if (upstream.followed?.id !== member.id) {
          if (!upstream.followed && !upstream.whole) complete = false;
          continue;
        }
        queued.add(child.id);
        queue.push(child);
        members.set(child.id, child);
        if (stop?.(child)) return result(false, true);
      }
    }
    return result(complete);
  }

  /** A visible Session that follows `node` and is newer: then `node` is not its thread's latest, at the cost of one level. */
  hasNewerFollower(node: Node): boolean {
    return this.continuations(node.id).nodes.some(
      (child) => !child.voided && newer(child, node) && this.upstream(child.id).followed?.id === node.id,
    );
  }

  private links(read: "parents" | "children", id: string): { nodes: Node[]; whole: boolean } {
    const bounded = readBounded(this.read(read, id), {
      accept: nodeOfLink,
      limit: METER_ONLY,
      meter: this.meter,
    });
    return { nodes: bounded.items, whole: bounded.state === "ended" };
  }
}

function visibleMembers(explored: Explored): Node[] {
  return [...explored.members.values()].filter((member) => !member.voided).sort(byTime);
}

const OWED_VERIFICATION: ReadonlySet<string> = new Set(["failed", "not_run", "in_progress"]);

/** What a member still owes; of what was left unverified only the latest's, as a later member may have seen to it. */
function owedThings(member: Node, facts: ThreadMemberFacts, isLatest: boolean): Array<ThreadOwedThing & ThreadKeyRow> {
  const at = { sessionId: member.id, title: member.title, completedAt: member.completedAt };
  const key = { completed_at: member.completedAt, walk_seq: member.walkSeq };
  const status = facts.verification.get(member.id);
  const listed = [
    ...(status !== undefined && OWED_VERIFICATION.has(status) ? [{ kind: "verification" as const, text: status }] : []),
    ...(isLatest ? facts.latestGaps : []).map((gap) => ({ kind: "gap" as const, text: gap })),
    ...[...(facts.pendingDecisions.get(member.id) ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((decision) => ({ kind: "decision" as const, text: decision.text })),
    ...[...(facts.openItems.get(member.id) ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({ kind: "outstanding" as const, text: item.text })),
  ];
  return listed.map((thing, sub) => ({ ...at, ...thing, ...key, sub }));
}

function workspaceOf(checkout: string | undefined): ThreadWorkspace {
  if (checkout === undefined) return { kind: "unrecorded" };
  return checkout === "main" ? { kind: "main" } : { kind: "worktree", name: checkout.slice("linked:".length) };
}

/** How soon a member between a thread's two ends is shown: the lowest first. */
function layerOf(
  member: { owes: boolean } & Pick<ThreadMember, "rejectedDecisionCount" | "continuedByCount" | "knowledgeCount">,
): ThreadMember["layer"] {
  if (member.owes) return 1;
  if (member.rejectedDecisionCount > 0) return 2;
  if (member.continuedByCount >= 2) return 3;
  return member.knowledgeCount > 0 ? 4 : 9;
}

/** A visible member with its facts and layer; `isEnd`: the thread's first or latest. */
function memberOf(
  walk: ThreadWalk,
  node: Node,
  explored: Explored,
  facts: ThreadMemberFacts,
  isEnd: boolean,
  gapCount: number,
): ThreadMember {
  const status = facts.verification.get(node.id);
  const openItemCount = facts.openItems.get(node.id)?.length ?? 0;
  const pendingDecisionCount = facts.pendingDecisions.get(node.id)?.length ?? 0;
  const rejectedDecisionCount = facts.rejectedDecisions.get(node.id) ?? 0;
  const continuedByCount = explored.continuedBy.get(node.id) ?? 0;
  const knowledgeCount = facts.knowledge.get(node.id) ?? 0;
  // A member's upstream was read on the way to it; a meter that ran out leaves the list short, which `atLeast` says.
  const upstream = walk.upstream(node.id);
  // Gaps are the latest member's alone, and in the owed list they follow its verification.
  const gapsAreCut = gapCount + (OWED_VERIFICATION.has(status ?? "") ? 1 : 0) > THREAD_OWED_BY_MEMBER.defaultLimit;
  return {
    sessionId: node.id,
    title: node.title,
    completedAt: node.completedAt,
    projectId: node.projectId,
    projectName: node.projectName,
    verificationStatus: status ?? "not_supplied",
    layer: isEnd
      ? 0
      : layerOf({
          owes: OWED_VERIFICATION.has(status ?? "") || pendingDecisionCount > 0 || openItemCount > 0,
          rejectedDecisionCount,
          continuedByCount,
          knowledgeCount,
        }),
    openItemCount,
    pendingDecisionCount,
    ...(gapsAreCut ? { gapCount } : {}),
    rejectedDecisionCount,
    continuedByCount,
    knowledgeCount,
    workspace: workspaceOf(facts.checkout.get(node.id)),
    alsoContinues: upstream.others
      .filter((other) => !other.voided)
      .map((other) => ({ sessionId: other.id, title: other.title })),
  };
}

/** The shown members of a thread in time order and the folds between them; at most 2k-1 rows. */
function threadRows(members: readonly ThreadMember[]): ThreadRow[] {
  const whole = members.length <= 2 * THREAD_SHOWN_K - 1;
  const shown = new Set(members.filter((member) => whole || member.layer === 0).map((member) => member.sessionId));
  if (!whole) {
    const ranked = members
      .map((member, place) => ({ member, place }))
      .filter(({ member }) => member.layer !== 0 && member.layer !== 9)
      .sort((a, b) => a.member.layer - b.member.layer || b.place - a.place);
    for (const { member } of ranked.slice(0, THREAD_SHOWN_K - 2)) shown.add(member.sessionId);
  }
  const rows: ThreadRow[] = [];
  let folded: ThreadMember[] = [];
  let previous = "";
  for (const member of members) {
    if (!shown.has(member.sessionId)) {
      folded.push(member);
      continue;
    }
    if (folded.length === 1) rows.push({ kind: "session", ...folded[0]! });
    else if (folded.length > 1) rows.push({ kind: "fold", ...foldOf(folded, previous, member.sessionId) });
    folded = [];
    previous = member.sessionId;
    rows.push({ kind: "session", ...member });
  }
  return rows;
}

function owesSomething(member: ThreadMember): boolean {
  return (
    OWED_VERIFICATION.has(member.verificationStatus) || member.openItemCount > 0 || member.pendingDecisionCount > 0
  );
}

function foldOf(members: readonly ThreadMember[], after: string, before: string): ThreadFold {
  return {
    afterSessionId: after,
    beforeSessionId: before,
    count: members.length,
    owedCount: members.filter(owesSomething).length,
    setbackCount: members.filter((member) => member.verificationStatus === "failed" || member.rejectedDecisionCount > 0)
      .length,
    lastAt: members[members.length - 1]!.completedAt,
    allSmooth: members.every((member) => member.layer === 9),
  };
}

function summaryOf(
  explored: Explored,
  visible: readonly Node[],
  facts: ThreadMemberFacts,
  owedCount: number,
): ThreadSummary {
  const first = visible[0]!;
  const latest = visible[visible.length - 1]!;
  return {
    startSessionId: first.id,
    startTitle: first.title,
    latestSessionId: latest.id,
    latestTitle: latest.title,
    latestAt: latest.completedAt,
    latestVerificationStatus: facts.verification.get(latest.id) ?? "not_supplied",
    projectId: latest.projectId,
    projectName: latest.projectName,
    sessionCount: visible.length,
    voidedCount: explored.members.size - visible.length,
    owedCount,
    atLeast: !explored.complete,
  };
}

/** `latestId` names the member whose gaps are read, for a reader that answers what the thread owes. */
function factsOf(db: DatabaseSync, visible: readonly Node[], latestId?: string): ThreadMemberFacts {
  return readThreadMemberFacts(
    db,
    visible.map((member) => member.id),
    latestId,
  );
}

/** A walk cut short may not have read the thread's latest, and its counts are lower bounds: then no gaps are read. */
function latestOf(explored: Explored, visible: readonly Node[]): string | undefined {
  return explored.complete ? visible.at(-1)?.id : undefined;
}

/** What the thread still owes, newest member first. */
function owedOfThread(visible: readonly Node[], facts: ThreadMemberFacts): Array<ThreadOwedThing & ThreadKeyRow> {
  return [...visible].reverse().flatMap((member, place) => owedThings(member, facts, place === 0));
}

/** The members of a thread with their facts, oldest completion first. */
function membersOf(
  walk: ThreadWalk,
  explored: Explored,
  visible: readonly Node[],
  facts: ThreadMemberFacts,
): ThreadMember[] {
  const last = visible.length - 1;
  return visible.map((node, place) =>
    memberOf(walk, node, explored, facts, place === 0 || place === last, place === last ? facts.latestGaps.length : 0),
  );
}

/**
 * The thread of a Session of a tracked project, read with a fresh meter; `not_found` without one, `no_thread` for a
 * single Session. A thread longer than the meter is returned as far as it was read, with `complete` false.
 */
function openThread(
  db: DatabaseSync,
  sessionId: string,
): { walk: ThreadWalk; explored: Explored; visible: Node[] } | "not_found" | "no_thread" {
  const row = readThreadSession(db, sessionId);
  if (row?.project_status !== "tracked") return "not_found";
  const walk = new ThreadWalk(db, { remaining: LINK_CANDIDATE_METER });
  const explored = walk.explore(nodeOfRow(row));
  const visible = visibleMembers(explored);
  // One visible member of a walk cut short is not known to be alone: a thread of at least one.
  return visible.length < (explored.complete ? 2 : 1) ? "no_thread" : { walk, explored, visible };
}

/** Completeness of a list over a thread that may not have been read whole: its last page is not the end. */
function boundedByThread(completeness: Completeness, explored: Explored): Completeness {
  if (explored.complete || completeness.state !== "complete") return completeness;
  return windowHit("thread.walk", explored.members.size, LINK_CANDIDATE_METER, "work_budget");
}

function owedPage(
  db: DatabaseSync,
  sessionId: string,
  things: ReadonlyArray<ThreadOwedThing & ThreadKeyRow>,
  explored: Explored,
  request: { cursor?: string; limit?: number },
): (Page<ThreadOwedThing> & { outcome?: never }) | { outcome: "invalid_cursor"; reason: string } {
  const page = runKeysetRows(db, THREAD_OWED_BY_MEMBER, { ...request, filter: { sessionId } }, (plan) =>
    after(things, plan.from, THREAD_OWED_BY_MEMBER.columns, (row) => [row.completed_at, row.walk_seq, row.sub]),
  );
  if ("outcome" in page) return page;
  return {
    items: (page.items as Array<ThreadOwedThing & ThreadKeyRow>).map(
      ({ completed_at: _at, walk_seq: _seq, sub: _sub, ...thing }) => thing,
    ),
    completeness: boundedByThread(page.completeness, explored),
  };
}

/** The rows of an in-memory list, already in the spec's order, that lie after the cursor's key. */
function after<Row>(
  rows: readonly Row[],
  from: readonly CursorValue[] | undefined,
  columns: ReadonlyArray<{ direction: "asc" | "desc" }>,
  keyOf: (row: Row) => CursorValue[],
): Iterator<Row> {
  const later = (row: Row) => {
    const key = keyOf(row);
    for (const [index, column] of columns.entries()) {
      if (key[index] === from![index]) continue;
      return key[index]! > from![index]! === (column.direction === "asc");
    }
    return false;
  };
  return (from === undefined ? rows : rows.filter(later))[Symbol.iterator]();
}

/**
 * A thread by any member's id: its rows, its counts and the first page of what it still owes, in one read transaction.
 */
export function readThread(db: DatabaseSync, sessionId: string): ThreadResult {
  return runReadTransaction(db, () => {
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: opened, sessionId };
    const { walk, explored, visible } = opened;
    const facts = factsOf(db, visible, latestOf(explored, visible));
    const things = owedOfThread(visible, facts);
    const owed = owedPage(db, sessionId, things, explored, {});
    if (owed.outcome !== undefined) throw new Error("A first page has no cursor to refuse.");
    return {
      outcome: "thread",
      sessionId,
      thread: {
        ...summaryOf(explored, visible, facts, things.length),
        rows: threadRows(membersOf(walk, explored, visible, facts)),
      },
      owed,
    };
  });
}

/** A later page of what a thread still owes. */
export function readThreadOwed(
  db: DatabaseSync,
  request: { sessionId: string; cursor?: string; limit?: number },
): ThreadOwedPageResult {
  return runReadTransaction(db, () => {
    const { sessionId, ...paging } = request;
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: "not_found", sessionId };
    const latest = latestOf(opened.explored, opened.visible);
    const things = owedOfThread(opened.visible, factsOf(db, opened.visible, latest));
    const page = owedPage(db, sessionId, things, opened.explored, paging);
    if (page.outcome !== undefined) return page;
    return {
      outcome: "thread_owed_page",
      sessionId,
      total: things.length,
      atLeast: !opened.explored.complete,
      ...page,
    };
  });
}

/** One page of the members between two Sessions of a thread, both excluded. */
export function readThreadSegment(
  db: DatabaseSync,
  request: { sessionId: string; after: string; before: string; cursor?: string; limit?: number },
): ThreadSegmentPageResult {
  return runReadTransaction(db, () => {
    const { sessionId } = request;
    const opened = openThread(db, sessionId);
    if (typeof opened === "string") return { outcome: "not_found", sessionId };
    const { walk, explored, visible } = opened;
    const lower = visible.findIndex((member) => member.id === request.after);
    const upper = visible.findIndex((member) => member.id === request.before);
    if (lower < 0 || upper < 0) return { outcome: "not_found", sessionId };
    const members = membersOf(walk, explored, visible, factsOf(db, visible))
      .map((member, place) => ({ ...member, completed_at: member.completedAt, walk_seq: visible[place]!.walkSeq }))
      .slice(lower + 1, upper);
    const filter: KeysetFilter = { sessionId, after: request.after, before: request.before };
    const page = runKeysetRows(
      db,
      THREAD_SEGMENT_BY_COMPLETED,
      { cursor: request.cursor, limit: request.limit, filter },
      (plan) =>
        after(members, plan.from, THREAD_SEGMENT_BY_COMPLETED.columns, (row) => [row.completed_at, row.walk_seq]),
    );
    if ("outcome" in page) return page;
    return {
      outcome: "thread_segment_page",
      sessionId,
      atLeast: !explored.complete,
      items: (page.items as typeof members).map(({ completed_at: _at, walk_seq: _seq, ...member }) => member),
      completeness: boundedByThread(page.completeness, explored),
    };
  });
}

/** What one walked Session of the list turned out to be. */
type Verdict = { kind: "thread"; explored: Explored; visible: Node[] } | { kind: "none" } | { kind: "unfinished" };

/**
 * `unfinished`: the meter ran out before the Session was shown to be, or not to be, its thread's latest. `newest`
 * remembers, per member of a thread read whole, the thread's latest.
 */
function judge(walk: ThreadWalk, node: Node, newest: Map<string, string>, fresh: boolean): Verdict {
  const none: Verdict = { kind: "none" };
  const known = newest.get(node.id);
  if (known !== undefined && known !== node.id) return none;
  if (walk.hasNewerFollower(node)) return none;
  const explored = walk.explore(node, (member) => !member.voided && newer(member, node));
  if (explored.stopped) return none;
  const visible = visibleMembers(explored);
  if (explored.complete) {
    for (const id of explored.members.keys()) newest.set(id, visible[visible.length - 1]!.id);
    return visible.length >= 2 && visible[visible.length - 1]!.id === node.id
      ? { kind: "thread", explored, visible }
      : none;
  }
  // With a whole meter to itself and still unfinished, the thread is longer than a request reads: nothing read is newer.
  if (!fresh) return { kind: "unfinished" };
  return visible.length >= 2 ? { kind: "thread", explored, visible } : none;
}

/**
 * The threads, newest latest member first. Every Session of the tracked projects (or of one) is walked in that order
 * and gives its thread when it is the thread's latest. A request reads at most the meter's Sessions and links: a page
 * can be short, even empty, and carry a `work_budget` cursor. A thread longer than the meter is listed with `atLeast`
 * from each member no read Session is newer than: one for a chain, possibly several for a branched one.
 */
export function readThreads(
  db: DatabaseSync,
  request: { projectId?: string; q?: string; cursor?: string; limit?: number } = {},
): ThreadListResult {
  return runReadTransaction(db, () => {
    const scope = keysetScope(db);
    const filter: KeysetFilter = {
      ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
      ...(request.q ? { q: request.q } : {}),
    };
    let from: readonly CursorValue[] | undefined;
    if (request.cursor !== undefined) {
      const values = readKeysetCursor(THREADS_BY_LATEST, request.cursor, { filter }, scope);
      if ("outcome" in values) return values;
      from = values;
    }
    const limit = clampLimit(THREADS_BY_LATEST, request.limit);
    const bounds = keyBoundsSql(THREADS_BY_LATEST.columns, undefined, from);
    const meter: ReadMeter = { remaining: LINK_CANDIDATE_METER };
    const walk = new ThreadWalk(db, meter);
    const newest = new Map<string, string>();
    const words = request.q?.toLowerCase();
    const items: ThreadSummary[] = [];
    const sessions = mergedInKeyOrder(
      readTrackedProjectIds(db, request.projectId).map((projectId) => walkThreadSessions(db, projectId, bounds)),
      (a, b) =>
        a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1,
    );
    let last: SessionKeyRow | undefined;
    let fresh = true;
    let cut: "page_limit" | "work_budget" | undefined;
    for (const row of sessions) {
      if (items.length >= limit) {
        cut = "page_limit";
        break;
      }
      if (meter.remaining <= 0) {
        cut = "work_budget";
        break;
      }
      meter.remaining -= 1;
      const node = nodeOfRow(row);
      const verdict: Verdict = node.voided ? { kind: "none" } : judge(walk, node, newest, fresh);
      if (verdict.kind === "unfinished") {
        cut = "work_budget";
        break;
      }
      fresh = false;
      last = row;
      if (verdict.kind === "none") continue;
      const { explored, visible } = verdict;
      const titles = [visible[0]!.title, visible[visible.length - 1]!.title];
      if (words && !titles.some((title) => title.toLowerCase().includes(words))) continue;
      const facts = factsOf(db, visible, latestOf(explored, visible));
      items.push(summaryOf(explored, visible, facts, owedOfThread(visible, facts).length));
    }
    const completeness: Completeness =
      cut === undefined
        ? COMPLETE
        : {
            state: "partial",
            reason: cut,
            nextCursor: resumeCursor(THREADS_BY_LATEST, last!, from, { filter }, scope),
          };
    return { outcome: "threads_page", items, completeness };
  });
}
